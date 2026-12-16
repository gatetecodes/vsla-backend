import { Injectable } from '@nestjs/common';
import { type Balances, balances, type Posting, sum } from '@vsla/rules';
import { and, desc, eq, sql } from 'drizzle-orm';
import { chainHash } from '../../common/hash.js';
import type { Tx } from '../../database/database.module.js';
import { changes, ledgerEntries } from '../../database/schema/index.js';

export interface NewLedgerEntry {
	id: string;
	tenantId: string;
	groupId: string;
	meetingId?: string | undefined;
	memberId?: string | undefined;
	type: string;
	postings: Posting[];
	reversesId?: string | undefined;
	reason?: string | undefined;
	authorUserId?: string | undefined;
	deviceId?: string | undefined;
	deviceTime?: Date | undefined;
	rulesVersion?: string | undefined;
	flags?: string[];
}

/**
 * The only writer of ledger_entries. Entries are appended, hash-chained per group, and mirrored into the change log
 * so other devices pull them. The database role cannot UPDATE or DELETE this table.
 */
@Injectable()
export class LedgerService {
	async append(tx: Tx, e: NewLedgerEntry): Promise<{ hash: string; serverSeq: number }> {
		await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ledger:${e.groupId}`}))`);
		const [last] = await tx
			.select({ hash: ledgerEntries.hash })
			.from(ledgerEntries)
			.where(eq(ledgerEntries.groupId, e.groupId))
			.orderBy(desc(ledgerEntries.serverSeq))
			.limit(1);
		const amount = sum(e.postings.map((p) => p.debit));
		const prevHash = last?.hash ?? null;
		const hash = chainHash(prevHash, {
			id: e.id,
			groupId: e.groupId,
			memberId: e.memberId,
			type: e.type,
			amount,
			postings: e.postings,
			reversesId: e.reversesId,
		});
		const [row] = await tx
			.insert(ledgerEntries)
			.values({
				id: e.id,
				tenantId: e.tenantId,
				groupId: e.groupId,
				meetingId: e.meetingId,
				memberId: e.memberId,
				type: e.type,
				amount,
				postings: e.postings,
				reversesId: e.reversesId,
				reason: e.reason,
				authorUserId: e.authorUserId,
				deviceId: e.deviceId,
				deviceTime: e.deviceTime,
				rulesVersion: e.rulesVersion,
				prevHash,
				hash,
				flags: e.flags ?? [],
			})
			.returning({ serverSeq: ledgerEntries.serverSeq });
		await tx.insert(changes).values({
			tenantId: e.tenantId,
			groupId: e.groupId,
			entity: 'ledger_entry',
			entityId: e.id,
			op: 'insert',
			payload: { type: e.type, memberId: e.memberId, meetingId: e.meetingId, amount, postings: e.postings, reversesId: e.reversesId, hash },
		});
		return { hash, serverSeq: row?.serverSeq ?? 0 };
	}

	/** Group balances, read straight from the ledger. */
	async groupBalances(tx: Tx, groupId: string): Promise<Balances> {
		const rows = await tx.select({ postings: ledgerEntries.postings }).from(ledgerEntries).where(eq(ledgerEntries.groupId, groupId));
		return balances(rows.flatMap((r) => r.postings));
	}

	/** One member's lines, for eligibility and statements. */
	async memberPostings(tx: Tx, groupId: string, memberId: string): Promise<Posting[]> {
		const rows = await tx
			.select({ postings: ledgerEntries.postings })
			.from(ledgerEntries)
			.where(and(eq(ledgerEntries.groupId, groupId), eq(ledgerEntries.memberId, memberId)));
		return rows.flatMap((r) => r.postings).filter((p) => p.memberId === memberId);
	}
}
