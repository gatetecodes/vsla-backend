import { bigserial, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, tenantId } from './columns.js';

/** member | champion | field_officer | programme_staff | admin (FG §3). */
export const users = pgTable('users', {
	id: id(),
	tenantId: tenantId(),
	name: text('name').notNull(),
	role: text('role').notNull(),
	phone: text('phone'),
	email: text('email'),
	status: text('status').notNull().default('active'),
	createdAt: createdAt(),
});

/** Scopes each user to their portfolio of groups. */
export const userGroups = pgTable(
	'user_groups',
	{
		tenantId: tenantId(),
		userId: uuid('user_id').notNull(),
		groupId: uuid('group_id').notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.groupId] })],
);

/** Registered by an admin; requests are signed with the device key; sync from old app versions is refused. */
export const devices = pgTable('devices', {
	id: id(),
	tenantId: tenantId(),
	userId: uuid('user_id').notNull(),
	label: text('label'),
	publicKey: text('public_key'),
	appVersion: text('app_version'),
	rulesVersion: text('rules_version'),
	lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
	pendingRecords: integer('pending_records'),
	freeStorageMb: integer('free_storage_mb'),
	status: text('status').notNull().default('active'),
	createdAt: createdAt(),
});

/** One row per record a device pushed. Makes push idempotent: a resent id is a duplicate, never a second write. */
export const syncReceipts = pgTable(
	'sync_receipts',
	{
		recordId: uuid('record_id').primaryKey(),
		tenantId: tenantId(),
		deviceId: uuid('device_id').notNull(),
		kind: text('kind').notNull(),
		status: text('status').notNull(),
		reason: text('reason'),
		receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('sync_receipts_device_idx').on(t.deviceId, t.receivedAt)],
);

/** What pull returns: every change in a group, in server order. The device keeps the last seq it saw as its cursor. */
export const changes = pgTable(
	'changes',
	{
		seq: bigserial('seq', { mode: 'number' }).primaryKey(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		entity: text('entity').notNull(),
		entityId: uuid('entity_id').notNull(),
		op: text('op').notNull(),
		payload: jsonb('payload').notNull(),
		at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [index('changes_group_seq_idx').on(t.groupId, t.seq)],
);

/** Flags raised on sync (duplicate meeting, over-limit loan, balance mismatch, clock skew) for field staff to resolve. */
export const flags = pgTable(
	'flags',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		kind: text('kind').notNull(),
		entity: text('entity').notNull(),
		entityId: uuid('entity_id').notNull(),
		detail: jsonb('detail').notNull().default({}),
		status: text('status').notNull().default('open'),
		resolvedByUserId: uuid('resolved_by_user_id'),
		createdAt: createdAt(),
	},
	(t) => [index('flags_group_status_idx').on(t.groupId, t.status)],
);

/** Append-only, hash-chained per tenant. */
export const auditEvents = pgTable(
	'audit_events',
	{
		id: id(),
		tenantId: tenantId(),
		seq: bigserial('seq', { mode: 'number' }).notNull(),
		actorUserId: uuid('actor_user_id'),
		action: text('action').notNull(),
		entity: text('entity').notNull(),
		entityId: uuid('entity_id'),
		beforeHash: text('before_hash'),
		afterHash: text('after_hash'),
		prevHash: text('prev_hash'),
		hash: text('hash').notNull(),
		at: createdAt(),
	},
	(t) => [index('audit_tenant_seq_idx').on(t.tenantId, t.seq)],
);

/** Member SMS outbox. With the flag off, the dry-run adapter marks rows `dry_run`: the log shows what would have been sent. */
export const notifications = pgTable(
	'notifications',
	{
		id: id(),
		tenantId: tenantId(),
		groupId: uuid('group_id').notNull(),
		memberId: uuid('member_id').notNull(),
		channel: text('channel').notNull(),
		template: text('template').notNull(),
		locale: text('locale').notNull(),
		body: text('body').notNull(),
		status: text('status').notNull().default('queued'),
		attempts: integer('attempts').notNull().default(0),
		providerRef: text('provider_ref'),
		lastError: text('last_error'),
		dedupeKey: text('dedupe_key').notNull().unique(),
		meta: jsonb('meta').notNull().default({}),
		createdAt: createdAt(),
	},
	(t) => [index('notifications_status_idx').on(t.status)],
);
