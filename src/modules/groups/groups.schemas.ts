import { z } from 'zod';

const uuid = z.uuid();

export const GROUP_STATUSES = ['setup', 'active', 'closed'] as const;
/** Screen 06: every week, every two weeks, every month. */
export const MEETING_FREQUENCIES = ['weekly', 'fortnightly', 'monthly'] as const;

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

const groupFields = {
	name: z.string().trim().min(2).max(80),
	/** Read out at meetings and printed on statements. Left out: made from the name (Twisungane → TW01). */
	code: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^[A-Z0-9][A-Z0-9-]{1,11}$/, 'letters, digits and dashes, 2 to 12'),
	/** The village (the lowest level of the tenant's locations). */
	adminAreaId: uuid,
	programmeId: uuid.nullable(),
	meetingFrequency: z.enum(MEETING_FREQUENCIES),
	meetingDay: z.number().int().min(1).max(7),
	meetingTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM'),
	/** The group's only link to a field officer. A field officer creating a group is its field officer. */
	fieldOfficerUserId: uuid.nullable(),
};

export const createGroupSchema = z.object({
	...groupFields,
	code: groupFields.code.optional(),
	programmeId: groupFields.programmeId.optional(),
	fieldOfficerUserId: groupFields.fieldOfficerUserId.optional(),
});
export const updateGroupSchema = z.object(groupFields).partial();
export const groupCreatedSchema = z.object({ id: uuid, code: z.string() });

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
