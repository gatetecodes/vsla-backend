import type { Constitution } from '@vsla/rules';
import { date, index, integer, jsonb, pgTable, text, time, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { bytea, createdAt, id, tenantId } from './columns.js';

export const groups = pgTable(
	'groups',
	{
		id: id(),
		tenantId: tenantId(),
		programmeId: uuid('programme_id'),
		adminAreaId: uuid('admin_area_id'),
		/** Short code people read out; appears on statements and SMS. */
		code: text('code').notNull(),
		name: text('name').notNull(),
		meetingFrequency: text('meeting_frequency').notNull(),
		meetingDay: integer('meeting_day'),
		meetingTime: time('meeting_time'),
		status: text('status').notNull().default('setup'),
		/** The only record of who supports the group: their portfolio and access come from here. */
		fieldOfficerUserId: uuid('field_officer_user_id'),
		createdAt: createdAt(),
	},
	(t) => [
		uniqueIndex('groups_code_uq').on(t.tenantId, t.code),
		index('groups_area_idx').on(t.adminAreaId),
		index('groups_field_officer_idx').on(t.fieldOfficerUserId),
	],
);

export const cycles = pgTable(
	'cycles',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		number: integer('number').notNull(),
		startsOn: date('starts_on').notNull(),
		plannedEndOn: date('planned_end_on'),
		status: text('status').notNull().default('active'),
		shareOutSummary: jsonb('share_out_summary'),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex('cycles_group_number_uq').on(t.groupId, t.number)],
);

/** Versioned per cycle. A loan stores the version it was issued under. */
export const constitutions = pgTable(
	'constitutions',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		cycleId: uuid('cycle_id').notNull(),
		version: integer('version').notNull(),
		effectiveOn: date('effective_on').notNull(),
		params: jsonb('params').$type<Constitution>().notNull(),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex('constitutions_cycle_version_uq').on(t.cycleId, t.version)],
);

/** Data-minimised: what every screen needs. Personal fields sit encrypted in member_private. */
export const members = pgTable(
	'members',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		number: integer('number').notNull(),
		displayName: text('display_name').notNull(),
		sex: text('sex'),
		ageBracket: text('age_bracket'),
		/** granted | declined | pending. Declined members are pseudonymous and keep every group service. */
		consentStatus: text('consent_status').notNull().default('pending'),
		smsOptIn: text('sms_opt_in').notNull().default('none'),
		status: text('status').notNull().default('active'),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex('members_group_number_uq').on(t.groupId, t.number)],
);

/** Encrypted with the tenant's data key (OpenBao in production). Disability reaches programme staff only as aggregates. */
export const memberPrivate = pgTable('member_private', {
	memberId: uuid('member_id').primaryKey(),
	tenantId: tenantId(),
	keyVersion: integer('key_version').notNull(),
	phone: bytea('phone_enc'),
	dateOfBirth: bytea('date_of_birth_enc'),
	disability: bytea('disability_enc'),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const memberCycles = pgTable(
	'member_cycles',
	{
		id: id(),
		tenantId: tenantId(),
		memberId: uuid('member_id').notNull(),
		cycleId: uuid('cycle_id').notNull(),
		joinedOn: date('joined_on').notNull(),
		exitedOn: date('exited_on'),
		exitReason: text('exit_reason'),
	},
	(t) => [uniqueIndex('member_cycles_uq').on(t.memberId, t.cycleId)],
);

/** Role history; one active role per member is enforced by the partial index in migration 0001. */
export const officerRoles = pgTable(
	'officer_roles',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		memberId: uuid('member_id').notNull(),
		role: text('role').notNull(),
		fromOn: date('from_on').notNull(),
		toOn: date('to_on'),
	},
	(t) => [index('officer_roles_group_idx').on(t.groupId)],
);

export const consents = pgTable('consents', {
	id: id(),
	tenantId: tenantId(),
	memberId: uuid('member_id').notNull(),
	formVersion: text('form_version').notNull(),
	method: text('method').notNull(),
	decision: text('decision').notNull(),
	witnessUserId: uuid('witness_user_id'),
	recordedOn: date('recorded_on').notNull(),
	createdAt: createdAt(),
});
