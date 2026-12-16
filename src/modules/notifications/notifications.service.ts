import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { ACCOUNTS, balances } from '@vsla/rules';
import type { Queue } from 'bullmq';
import { and, eq, isNull, or } from 'drizzle-orm';
import { newId } from '../../common/ids.js';
import type { Tx } from '../../database/database.module.js';
import { featureFlags, groups, ledgerEntries, meetings, members, notifications, tenants } from '../../database/schema/index.js';
import { DEFAULT_TEMPLATES, formatRwf, render } from './templates.js';

export const NOTIFICATIONS_QUEUE = 'notifications';

/** Event triggers → outbox rows → a worker job. Whether anything is actually sent is decided by the flag and the adapter. */
@Injectable()
export class NotificationsService {
	constructor(@InjectQueue(NOTIFICATIONS_QUEUE) private readonly queue: Queue) {}

	/** The `sms` flag: a group-level row overrides the tenant-level row; no row means off. */
	async smsEnabled(tx: Tx, groupId: string): Promise<boolean> {
		const rows = await tx
			.select({ groupId: featureFlags.groupId, enabled: featureFlags.enabled })
			.from(featureFlags)
			.where(and(eq(featureFlags.key, 'sms'), or(eq(featureFlags.groupId, groupId), isNull(featureFlags.groupId))));
		const groupRow = rows.find((r) => r.groupId === groupId);
		return (groupRow ?? rows.find((r) => r.groupId === null))?.enabled ?? false;
	}

	/** Builds one receipt per opted-in member after a meeting syncs. Returns the new row ids. */
	async onMeetingClosed(tx: Tx, tenantId: string, meetingId: string): Promise<string[]> {
		const [meeting] = await tx.select().from(meetings).where(eq(meetings.id, meetingId));
		if (!meeting) return [];
		const [group] = await tx.select().from(groups).where(eq(groups.id, meeting.groupId));
		const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
		const locale = tenant?.locales[0] ?? 'rw';
		const optedIn = await tx
			.select()
			.from(members)
			.where(and(eq(members.groupId, meeting.groupId), eq(members.consentStatus, 'granted')));
		const entries = await tx
			.select({ postings: ledgerEntries.postings })
			.from(ledgerEntries)
			.where(eq(ledgerEntries.groupId, meeting.groupId));
		const lines = entries.flatMap((e) => e.postings);

		const ids: string[] = [];
		for (const m of optedIn.filter((x) => x.smsOptIn !== 'none')) {
			const b = balances(lines.filter((l) => l.memberId === m.id));
			const template = DEFAULT_TEMPLATES.meeting_receipt?.[locale] ?? '';
			const id = newId();
			const inserted = await tx
				.insert(notifications)
				.values({
					id,
					tenantId,
					groupId: meeting.groupId,
					memberId: m.id,
					channel: 'sms',
					template: 'meeting_receipt',
					locale,
					body: render(template, {
						group: group?.code ?? '',
						meeting: meeting.number,
						savings: formatRwf(b[ACCOUNTS.memberSavings] ?? 0),
						loan: formatRwf(b[ACCOUNTS.loansReceivable] ?? 0),
					}),
					dedupeKey: `${meetingId}:${m.id}:meeting_receipt`,
				})
				.onConflictDoNothing()
				.returning({ id: notifications.id });
			if (inserted.length) ids.push(id);
		}
		return ids;
	}

	/** Called after the transaction commits, so the worker never sees rows that were rolled back. */
	async dispatch(tenantId: string, ids: string[]): Promise<void> {
		if (!ids.length) return;
		await this.queue.add(
			'dispatch',
			{ tenantId, ids },
			{ attempts: 5, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 1000 },
		);
	}
}
