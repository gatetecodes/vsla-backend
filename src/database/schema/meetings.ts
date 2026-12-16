import type { Posting } from '@vsla/rules';
import { bigserial, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { amount, createdAt, id, tenantId } from './columns.js';

export const meetings = pgTable(
	'meetings',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		cycleId: uuid('cycle_id').notNull(),
		number: integer('number').notNull(),
		heldOn: date('held_on').notNull(),
		status: text('status').notNull().default('open'),
		recordedByUserId: uuid('recorded_by_user_id'),
		deviceId: uuid('device_id'),
		expectedCash: amount('expected_cash'),
		countedCash: amount('counted_cash'),
		/** The group confirmed every member's figures at close. */
		summaryConfirmed: text('summary_confirmed'),
		closedAt: timestamp('closed_at', { withTimezone: true }),
		createdAt: createdAt(),
	},
	// Two devices recording the same group on the same date are both kept; the second is flagged (see SyncService).
	(t) => [index('meetings_group_date_idx').on(t.groupId, t.heldOn)],
);

export const attendance = pgTable(
	'attendance',
	{
		id: id(),
		tenantId: tenantId(),
		meetingId: uuid('meeting_id').notNull(),
		memberId: uuid('member_id').notNull(),
		status: text('status').notNull(),
	},
	(t) => [uniqueIndex('attendance_meeting_member_uq').on(t.meetingId, t.memberId)],
);

/**
 * Append-only. Never updated or deleted (migration 0001 revokes UPDATE and DELETE).
 * A correction is a reversal (reverses_id) plus a new entry.
 */
export const ledgerEntries = pgTable(
	'ledger_entries',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		meetingId: uuid('meeting_id'),
		memberId: uuid('member_id'),
		type: text('type').notNull(),
		amount: amount('amount').notNull(),
		postings: jsonb('postings').$type<Posting[]>().notNull(),
		reversesId: uuid('reverses_id'),
		reason: text('reason'),
		authorUserId: uuid('author_user_id'),
		deviceId: uuid('device_id'),
		deviceTime: timestamp('device_time', { withTimezone: true }),
		receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
		serverSeq: bigserial('server_seq', { mode: 'number' }).notNull(),
		rulesVersion: text('rules_version'),
		prevHash: text('prev_hash'),
		hash: text('hash').notNull(),
		flags: text('flags').array().notNull().default([]),
	},
	(t) => [index('ledger_group_seq_idx').on(t.groupId, t.serverSeq), index('ledger_member_idx').on(t.memberId)],
);

export const loans = pgTable('loans', {
	id: id(),
	tenantId: tenantId(),
	groupId: uuid('group_id').notNull(),
	memberId: uuid('member_id').notNull(),
	cycleId: uuid('cycle_id').notNull(),
	constitutionVersion: integer('constitution_version').notNull(),
	principal: amount('principal').notNull(),
	rateBps: integer('rate_bps').notNull(),
	rateUnit: text('rate_unit').notNull(),
	method: text('method').notNull(),
	termMonths: integer('term_months').notNull(),
	purpose: text('purpose'),
	/** The group's vote, recorded as it happened in the meeting. */
	decision: text('decision').notNull(),
	disbursedOn: date('disbursed_on'),
	status: text('status').notNull().default('active'),
	disbursementEntryId: uuid('disbursement_entry_id'),
	createdAt: createdAt(),
});

export const installments = pgTable(
	'installments',
	{
		id: id(),
		tenantId: tenantId(),
		loanId: uuid('loan_id').notNull(),
		number: integer('number').notNull(),
		dueOn: date('due_on'),
		principalDue: amount('principal_due').notNull(),
		interestDue: amount('interest_due').notNull(),
		paid: amount('paid').notNull().default(0),
	},
	(t) => [uniqueIndex('installments_loan_number_uq').on(t.loanId, t.number)],
);

export const shareOuts = pgTable('share_outs', {
	id: id(),
	tenantId: tenantId(),
	cycleId: uuid('cycle_id').notNull(),
	memberId: uuid('member_id').notNull(),
	savings: amount('savings').notNull(),
	earningsShare: amount('earnings_share').notNull(),
	loanDeduction: amount('loan_deduction').notNull(),
	payout: amount('payout').notNull(),
	createdAt: createdAt(),
});

export type LedgerEntry = typeof ledgerEntries.$inferSelect;
