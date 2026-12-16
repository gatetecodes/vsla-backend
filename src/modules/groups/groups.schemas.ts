import { z } from 'zod';

export const groupListSchema = z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string(), status: z.string() }));

export const groupSummarySchema = z.object({
	cashInBox: z.number().int(),
	savings: z.number().int(),
	loansOutstanding: z.number().int(),
	socialFund: z.number().int(),
	/** 0 when cash + loans (+ expenses) equals savings + social fund + earnings. */
	booksDifference: z.number().int(),
	members: z.number().int(),
	openFlags: z.number().int(),
	lastSyncedAt: z.iso.datetime().nullable(),
});
