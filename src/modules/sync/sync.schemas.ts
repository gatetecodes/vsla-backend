import { z } from 'zod';

const amount = z.number().int().nonnegative();
const uuid = z.uuid();
const day = z.iso.date();

/** Mirrors LedgerEvent in @vsla/rules; the server re-derives the postings from it. */
export const ledgerEventSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('share_purchase'), memberId: uuid, shares: z.number().int().positive(), shareValue: amount }),
	z.object({ type: z.literal('social_fund_contribution'), memberId: uuid, amount }),
	z.object({ type: z.literal('fine'), memberId: uuid, amount, routing: z.enum(['fine_income', 'social_fund']) }),
	z.object({ type: z.literal('loan_disbursement'), memberId: uuid, amount }),
	z.object({
		type: z.literal('loan_repayment'),
		memberId: uuid,
		amount,
		outstanding: z.object({ interest: amount, principal: amount }),
		order: z.enum(['interest_first', 'principal_first']),
	}),
	z.object({ type: z.literal('welfare_payout'), memberId: uuid, amount }),
	z.object({ type: z.literal('group_expense'), amount }),
	z.object({ type: z.literal('cash_count_difference'), expected: amount, counted: amount }),
	z.object({ type: z.literal('share_out_payout'), memberId: uuid, savings: amount, earnings: z.number().int() }),
]);

export const loanTermsSchema = z.object({
	loanId: uuid,
	cycleId: uuid,
	constitutionVersion: z.number().int().positive(),
	rateBps: z.number().int().nonnegative(),
	unit: z.enum(['per_loan', 'per_month']),
	method: z.enum(['flat', 'declining_equal_installment', 'declining_equal_principal']),
	termMonths: z.number().int().positive(),
	purpose: z.string().max(60).optional(),
	/** The group's vote as recorded in the meeting. */
	decision: z.enum(['approved', 'rejected']),
	loanMultiple: z.number().int().positive(),
	disbursedOn: day,
});

export const recordPayloads = {
	/** Create or edit a member. Non-financial: field-level last-writer-wins by updatedAt. */
	member: z.object({
		memberId: uuid,
		groupId: uuid,
		number: z.number().int().positive(),
		displayName: z.string().min(1).max(120),
		sex: z.enum(['female', 'male']).optional(),
		ageBracket: z.string().max(10).optional(),
		consentStatus: z.enum(['granted', 'declined', 'pending']),
		updatedAt: z.iso.datetime({ offset: true }),
	}),
	/** Opens a meeting. Closing it is a separate record, so every pushed record stays an immutable fact. */
	meeting_open: z.object({
		meetingId: uuid,
		groupId: uuid,
		cycleId: uuid,
		number: z.number().int().positive(),
		heldOn: day,
	}),
	meeting_close: z.object({
		meetingId: uuid,
		expectedCash: amount,
		countedCash: amount,
		/** The group confirmed every member's figures before closing. */
		summaryConfirmed: z.boolean(),
	}),
	attendance: z.object({
		meetingId: uuid,
		memberId: uuid,
		status: z.enum(['present', 'absent', 'late', 'excused']),
	}),
	/** The record id is the entry id: a ledger entry is written once and never changed. */
	ledger_entry: z.object({
		groupId: uuid,
		meetingId: uuid.optional(),
		event: ledgerEventSchema,
		/** What the device computed; the server compares it with its own and flags a mismatch. */
		postings: z.array(z.object({ account: z.string(), debit: amount, credit: amount, memberId: uuid.optional() })).optional(),
		reversesId: uuid.optional(),
		reason: z.string().max(280).optional(),
		loan: loanTermsSchema.optional(),
	}),
} as const;

export type RecordKind = keyof typeof recordPayloads;
export const RECORD_KINDS = Object.keys(recordPayloads) as RecordKind[];

export const syncRecordSchema = z.object({
	id: uuid,
	kind: z.enum(RECORD_KINDS as [RecordKind, ...RecordKind[]]),
	deviceTime: z.iso.datetime({ offset: true }),
	payload: z.unknown(),
});

export const pushRequestSchema = z.object({
	deviceId: uuid,
	appVersion: z.string().max(20),
	rulesVersion: z.string().max(20),
	/** In device order, so parents (group, member, meeting) arrive before their entries. */
	records: z.array(syncRecordSchema).min(1).max(500),
	device: z.object({ pendingRecords: z.number().int().nonnegative(), freeStorageMb: z.number().int().nonnegative() }).optional(),
});

export const recordResultSchema = z.object({
	id: uuid,
	status: z.enum(['accepted', 'duplicate', 'flagged', 'rejected']),
	reason: z.string().optional(),
	flags: z.array(z.string()).optional(),
});

export const pushResponseSchema = z.object({
	results: z.array(recordResultSchema),
	serverTime: z.iso.datetime(),
	rulesVersion: z.string(),
	rulesVersionMismatch: z.boolean(),
});

export const pullQuerySchema = z.object({
	cursor: z.coerce.number().int().nonnegative().default(0),
	limit: z.coerce.number().int().min(1).max(1000).default(500),
});

export const pullResponseSchema = z.object({
	changes: z.array(
		z.object({
			seq: z.number().int(),
			groupId: uuid,
			entity: z.string(),
			entityId: uuid,
			op: z.string(),
			payload: z.unknown(),
			at: z.string(),
		}),
	),
	nextCursor: z.number().int(),
	hasMore: z.boolean(),
});

export type PushRequest = z.infer<typeof pushRequestSchema>;
export type PushResponse = z.infer<typeof pushResponseSchema>;
export type RecordResult = z.infer<typeof recordResultSchema>;
export type SyncRecord = z.infer<typeof syncRecordSchema>;
