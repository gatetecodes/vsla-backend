import { Injectable, Logger } from '@nestjs/common';
import {
	ACCOUNTS,
	balances,
	buildSchedule,
	canonicalPostings,
	isBalanced,
	loanEligibility,
	type Posting,
	postingsFor,
	RULES_VERSION,
} from '@vsla/rules';
import { and, eq, gt, inArray, lt, ne } from 'drizzle-orm';
import type { z } from 'zod';
import type { Principal } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { canonicalJson } from '../../common/hash.js';
import { newId } from '../../common/ids.js';
import { TenantDb, type Tx } from '../../database/database.module.js';
import {
	attendance,
	changes,
	devices,
	flags,
	installments,
	ledgerEntries,
	loans,
	meetings,
	members,
	syncReceipts,
} from '../../database/schema/index.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import {
	type PushRequest,
	type PushResponse,
	type RecordKind,
	type RecordResult,
	recordPayloads,
	type SyncRecord,
} from './sync.schemas.js';

type Outcome = { status: 'accepted' | 'flagged'; flags: string[]; groupId: string; after?: () => Promise<void> };

class Rejected extends Error {}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Push: each record is handled on its own, idempotently by id, and answered individually:
 * accepted, duplicate (already stored, counts as success), flagged (stored, breaks a rule) or rejected (stays on the device).
 * Money that already moved in a meeting is never refused for breaking a rule: it is stored and flagged for a person.
 */
@Injectable()
export class SyncService {
	private readonly logger = new Logger(SyncService.name);

	constructor(
		private readonly db: TenantDb,
		private readonly scope: ScopeService,
		private readonly ledger: LedgerService,
		private readonly notifications: NotificationsService,
	) {}

	async push(p: Principal, req: PushRequest): Promise<PushResponse> {
		const results: RecordResult[] = [];
		for (const record of req.records) {
			results.push(await this.pushOne(p, req, record));
		}
		await this.db.run(p.tenantId, (tx) =>
			tx
				.update(devices)
				.set({
					lastSyncAt: new Date(),
					appVersion: req.appVersion,
					rulesVersion: req.rulesVersion,
					pendingRecords: req.device?.pendingRecords,
					freeStorageMb: req.device?.freeStorageMb,
				})
				.where(eq(devices.id, req.deviceId)),
		);
		return {
			results,
			serverTime: new Date().toISOString(),
			rulesVersion: RULES_VERSION,
			rulesVersionMismatch: req.rulesVersion !== RULES_VERSION,
		};
	}

	private async pushOne(p: Principal, req: PushRequest, record: SyncRecord): Promise<RecordResult> {
		let after: (() => Promise<void>) | undefined;
		try {
			const result = await this.db.run(p.tenantId, async (tx) => {
				const [seen] = await tx.select({ id: syncReceipts.recordId }).from(syncReceipts).where(eq(syncReceipts.recordId, record.id));
				if (seen) return { id: record.id, status: 'duplicate' as const };

				const outcome = await this.apply(tx, p, req, record);
				const clock = this.clockFlag(record.deviceTime);
				if (clock) outcome.flags.push(clock);
				const status = outcome.flags.length ? 'flagged' : outcome.status;
				for (const kind of outcome.flags) {
					await tx
						.insert(flags)
						.values({ id: newId(), tenantId: p.tenantId, groupId: outcome.groupId, kind, entity: record.kind, entityId: record.id });
				}
				await tx.insert(syncReceipts).values({
					recordId: record.id,
					tenantId: p.tenantId,
					deviceId: req.deviceId,
					kind: record.kind,
					status,
					reason: outcome.flags.join(',') || null,
				});
				after = outcome.after;
				return { id: record.id, status, ...(outcome.flags.length ? { flags: outcome.flags } : {}) };
			});
			await after?.();
			return result;
		} catch (err) {
			if (err instanceof Rejected) return { id: record.id, status: 'rejected', reason: err.message };
			this.logger.error(`record ${record.id} failed`, err instanceof Error ? err.stack : String(err));
			return { id: record.id, status: 'rejected', reason: 'server_error' };
		}
	}

	private async apply(tx: Tx, p: Principal, req: PushRequest, record: SyncRecord): Promise<Outcome> {
		const parse = <K extends RecordKind>(kind: K): z.infer<(typeof recordPayloads)[K]> => {
			const r = (recordPayloads[kind] as z.ZodType).safeParse(record.payload);
			if (!r.success) throw new Rejected(`invalid: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
			return r.data as z.infer<(typeof recordPayloads)[K]>;
		};
		const inScope = async (groupId: string) => {
			if (!(await this.scope.canAccessGroup(tx, p, groupId))) throw new Rejected('out_of_scope');
		};
		const change = (groupId: string, entity: string, entityId: string, op: string, payload: unknown) =>
			tx.insert(changes).values({ tenantId: p.tenantId, groupId, entity, entityId, op, payload });

		switch (record.kind) {
			case 'member': {
				const m = parse('member');
				await inScope(m.groupId);
				const values = {
					displayName: m.displayName,
					sex: m.sex,
					ageBracket: m.ageBracket,
					consentStatus: m.consentStatus,
					updatedAt: new Date(m.updatedAt),
				};
				// Non-financial fields: last writer (by the device's updatedAt) wins; the change log keeps every version.
				await tx
					.insert(members)
					.values({ id: m.memberId, tenantId: p.tenantId, groupId: m.groupId, number: m.number, ...values })
					.onConflictDoUpdate({ target: members.id, set: values, setWhere: lt(members.updatedAt, new Date(m.updatedAt)) });
				await change(m.groupId, 'member', m.memberId, 'upsert', m);
				return { status: 'accepted', flags: [], groupId: m.groupId };
			}

			case 'meeting_open': {
				const m = parse('meeting_open');
				await inScope(m.groupId);
				const outcomeFlags: string[] = [];
				// Two devices recording the same group on the same date: both kept, the second flagged for the field officer.
				const [sameDay] = await tx
					.select({ id: meetings.id })
					.from(meetings)
					.where(and(eq(meetings.groupId, m.groupId), eq(meetings.heldOn, m.heldOn), ne(meetings.id, m.meetingId)));
				if (sameDay) outcomeFlags.push('duplicate_meeting');
				await tx
					.insert(meetings)
					.values({
						id: m.meetingId,
						tenantId: p.tenantId,
						groupId: m.groupId,
						cycleId: m.cycleId,
						number: m.number,
						heldOn: m.heldOn,
						recordedByUserId: p.userId,
						deviceId: req.deviceId,
					})
					.onConflictDoNothing();
				await change(m.groupId, 'meeting', m.meetingId, 'open', m);
				return { status: 'accepted', flags: outcomeFlags, groupId: m.groupId };
			}

			case 'meeting_close': {
				const m = parse('meeting_close');
				const [meeting] = await tx.select({ groupId: meetings.groupId }).from(meetings).where(eq(meetings.id, m.meetingId));
				if (!meeting) throw new Rejected('unknown_meeting');
				await inScope(meeting.groupId);
				const outcomeFlags = m.countedCash !== m.expectedCash ? ['cash_difference'] : [];
				await tx
					.update(meetings)
					.set({
						status: 'closed',
						expectedCash: m.expectedCash,
						countedCash: m.countedCash,
						summaryConfirmed: String(m.summaryConfirmed),
						closedAt: new Date(record.deviceTime),
					})
					.where(eq(meetings.id, m.meetingId));
				await change(meeting.groupId, 'meeting', m.meetingId, 'close', m);
				const receiptIds = await this.notifications.onMeetingClosed(tx, p.tenantId, m.meetingId);
				return {
					status: 'accepted',
					flags: outcomeFlags,
					groupId: meeting.groupId,
					after: () => this.notifications.dispatch(p.tenantId, receiptIds),
				};
			}

			case 'attendance': {
				const a = parse('attendance');
				const [meeting] = await tx.select({ groupId: meetings.groupId }).from(meetings).where(eq(meetings.id, a.meetingId));
				if (!meeting) throw new Rejected('unknown_meeting');
				await inScope(meeting.groupId);
				await tx
					.insert(attendance)
					.values({ id: record.id, tenantId: p.tenantId, meetingId: a.meetingId, memberId: a.memberId, status: a.status })
					.onConflictDoUpdate({ target: [attendance.meetingId, attendance.memberId], set: { status: a.status } });
				await change(meeting.groupId, 'attendance', record.id, 'upsert', a);
				return { status: 'accepted', flags: [], groupId: meeting.groupId };
			}

			case 'ledger_entry': {
				const e = parse('ledger_entry');
				await inScope(e.groupId);
				const outcomeFlags: string[] = [];
				const serverPostings: Posting[] = e.reversesId ? await this.reversalOf(tx, e.reversesId) : postingsFor(e.event);
				if (!isBalanced(serverPostings)) throw new Rejected('unbalanced');
				// The server re-runs the shared rules; if the device's figures differ, the group is flagged.
				if (e.postings && canonicalJson(canonicalPostings(e.postings as Posting[])) !== canonicalJson(canonicalPostings(serverPostings))) {
					outcomeFlags.push('rules_mismatch');
				}
				const memberId = 'memberId' in e.event ? e.event.memberId : undefined;

				if (e.event.type === 'loan_disbursement' && e.loan && memberId) {
					const mine = await this.ledger.memberPostings(tx, e.groupId, memberId);
					const b = balances(mine);
					const eligibility = loanEligibility({
						savings: b[ACCOUNTS.memberSavings] ?? 0,
						multiple: e.loan.loanMultiple,
						outstanding: b[ACCOUNTS.loansReceivable] ?? 0,
						requested: e.event.amount,
					});
					// Stored anyway: the cash has already moved. A person reviews it.
					if (!eligibility.withinLimit) outcomeFlags.push('over_limit');
					const schedule = buildSchedule({
						principal: e.event.amount,
						rateBps: e.loan.rateBps,
						unit: e.loan.unit,
						method: e.loan.method,
						termMonths: e.loan.termMonths,
					});
					await tx.insert(loans).values({
						id: e.loan.loanId,
						tenantId: p.tenantId,
						groupId: e.groupId,
						memberId,
						cycleId: e.loan.cycleId,
						constitutionVersion: e.loan.constitutionVersion,
						principal: e.event.amount,
						rateBps: e.loan.rateBps,
						rateUnit: e.loan.unit,
						method: e.loan.method,
						termMonths: e.loan.termMonths,
						purpose: e.loan.purpose,
						decision: e.loan.decision,
						disbursedOn: e.loan.disbursedOn,
						disbursementEntryId: record.id,
					});
					await tx.insert(installments).values(
						schedule.installments.map((i) => ({
							id: newId(),
							tenantId: p.tenantId,
							loanId: e.loan?.loanId ?? '',
							number: i.number,
							dueOn: addMonths(e.loan?.disbursedOn ?? '', i.number),
							principalDue: i.principalDue,
							interestDue: i.interestDue,
						})),
					);
				}

				await this.ledger.append(tx, {
					id: record.id,
					tenantId: p.tenantId,
					groupId: e.groupId,
					meetingId: e.meetingId,
					memberId,
					type: e.reversesId ? 'reversal' : e.event.type,
					postings: serverPostings,
					reversesId: e.reversesId,
					reason: e.reason,
					authorUserId: p.userId,
					deviceId: req.deviceId,
					deviceTime: new Date(record.deviceTime),
					rulesVersion: req.rulesVersion,
					flags: outcomeFlags,
				});
				return { status: 'accepted', flags: outcomeFlags, groupId: e.groupId };
			}
		}
	}

	private async reversalOf(tx: Tx, entryId: string): Promise<Posting[]> {
		const [orig] = await tx.select({ postings: ledgerEntries.postings }).from(ledgerEntries).where(eq(ledgerEntries.id, entryId));
		if (!orig) throw new Rejected('unknown_entry');
		return orig.postings.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
	}

	/** Device clocks drift; server receive time is stored too, and implausible dates are flagged. */
	private clockFlag(deviceTime: string): string | null {
		const skew = new Date(deviceTime).getTime() - Date.now();
		return skew > DAY || skew < -60 * DAY ? 'clock_skew' : null;
	}

	/** Everything in the caller's groups since their cursor, in server order. */
	async pull(p: Principal, cursor: number, limit: number) {
		return this.db.run(p.tenantId, async (tx) => {
			const groupIds = await this.scope.groupIds(tx, p);
			if (!groupIds.length) return { changes: [], nextCursor: cursor, hasMore: false };
			const rows = await tx
				.select()
				.from(changes)
				.where(and(inArray(changes.groupId, groupIds), gt(changes.seq, cursor)))
				.orderBy(changes.seq)
				.limit(limit + 1);
			const page = rows.slice(0, limit);
			return {
				changes: page.map((r) => ({
					seq: r.seq,
					groupId: r.groupId,
					entity: r.entity,
					entityId: r.entityId,
					op: r.op,
					payload: r.payload,
					at: r.at.toISOString(),
				})),
				nextCursor: page.at(-1)?.seq ?? cursor,
				hasMore: rows.length > limit,
			};
		});
	}
}

function addMonths(isoDate: string, months: number): string {
	const d = new Date(`${isoDate}T00:00:00Z`);
	d.setUTCMonth(d.getUTCMonth() + months);
	return d.toISOString().slice(0, 10);
}

/** Minimal semver compare for MIN_APP_VERSION (major.minor.patch). */
export function versionBelow(version: string, minimum: string): boolean {
	const a = version.split('.').map((n) => Number.parseInt(n, 10) || 0);
	const b = minimum.split('.').map((n) => Number.parseInt(n, 10) || 0);
	for (let i = 0; i < 3; i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
	}
	return false;
}
