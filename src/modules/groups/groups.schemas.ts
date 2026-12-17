import { z } from 'zod';

const uuid = z.uuid();

export const GROUP_STATUSES = ['setup', 'active', 'closed'] as const;

const ref = z.object({ id: uuid, name: z.string() });
export const areaRefSchema = z.object({ id: uuid, level: z.number().int(), name: z.string() });

export const groupSchema = z.object({
	id: uuid,
	code: z.string(),
	name: z.string(),
	status: z.string(),
	/** Where the group meets, top level first (Province → Village). Empty if not set. */
	area: z.array(areaRefSchema),
	programme: ref.nullable(),
	fieldOfficer: ref.nullable(),
	champions: z.array(ref),
	meeting: z.object({
		frequency: z.string(),
		/** ISO weekday, 1 = Monday. */
		day: z.number().int().nullable(),
		/** "HH:MM", local time. */
		time: z.string().nullable(),
	}),
	members: z.number().int(),
	createdAt: z.iso.datetime(),
});

export const groupListQuerySchema = z.object({
	/** Matches the name or the code. */
	q: z.string().trim().max(100).optional(),
	status: z.enum(GROUP_STATUSES).optional(),
	/** An area at any level: groups in it or anywhere below it. */
	areaId: uuid.optional(),
	programmeId: uuid.optional(),
	fieldOfficerId: uuid.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const groupListSchema = z.object({
	items: z.array(groupSchema),
	total: z.number().int(),
	page: z.number().int(),
	pageSize: z.number().int(),
});

/** Hands several groups to one field officer (or to none), e.g. when an officer leaves. */
export const assignFieldOfficerSchema = z.object({
	groupIds: z.array(uuid).min(1).max(500),
	fieldOfficerUserId: uuid.nullable(),
});
export const assignFieldOfficerResultSchema = z.object({ changed: z.number().int() });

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

export const areasQuerySchema = z.object({
	/** Children of this area; without it, the top level (or every area at `level`, up to sectors). */
	parentId: uuid.optional(),
	level: z.coerce.number().int().min(1).max(3).optional(),
});
export const areasSchema = z.object({ areas: z.array(areaRefSchema.extend({ parentId: uuid.nullable() })) });

export const programmesSchema = z.object({
	programmes: z.array(z.object({ id: uuid, name: z.string(), donor: z.string().nullable() })),
});
