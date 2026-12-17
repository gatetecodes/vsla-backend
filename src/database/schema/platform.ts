import { sql } from 'drizzle-orm';
import { bigserial, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { bytea, createdAt, id, tenantId } from './columns.js';

/**
 * member | champion | field_officer | programme_staff | admin (FG §3).
 * App users activate a phone with a code; portal staff sign in with email, password and TOTP.
 */
export const users = pgTable(
	'users',
	{
		id: id(),
		tenantId: tenantId(),
		name: text('name').notNull(),
		role: text('role').notNull(),
		/** Encrypted (PiiService); activation codes are matched by a keyed hash of it, never by the number itself. */
		phone: bytea('phone_enc'),
		/** Work email, lower-case; the portal sign-in name. */
		email: text('email'),
		passwordHash: text('password_hash'),
		/** Encrypted TOTP secret; required for every portal sign-in once enrolled. */
		totpSecret: bytea('totp_secret_enc'),
		totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
		/** Last accepted TOTP time step, so a code cannot be used twice. */
		totpLastStep: integer('totp_last_step'),
		lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
		status: text('status').notNull().default('active'),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex('users_tenant_email_idx').on(t.tenantId, t.email).where(sql`${t.email} is not null`)],
);

/**
 * One-time codes from staff: `device` codes activate the app on a phone (6 digits, typed with the phone number);
 * `portal` codes let staff set their password and TOTP. Looked up before the tenant is known, so this table is not
 * under row-level security, like the tenant directory; it holds only keyed hashes, no personal data.
 */
export const activationCodes = pgTable(
	'activation_codes',
	{
		id: id(),
		tenantId: uuid('tenant_id').notNull(),
		userId: uuid('user_id').notNull(),
		purpose: text('purpose').notNull(),
		/** HMAC of the normalised phone (device) or email (portal). */
		lookupHash: text('lookup_hash').notNull(),
		codeHash: text('code_hash').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		usedAt: timestamp('used_at', { withTimezone: true }),
		attempts: integer('attempts').notNull().default(0),
		createdByUserId: uuid('created_by_user_id'),
		createdAt: createdAt(),
	},
	(t) => [index('activation_codes_lookup_idx').on(t.lookupHash, t.purpose)],
);

/**
 * The group a champion runs: one each. A field officer's groups are `groups.field_officer_user_id`, never rows here, so
 * each link has one home (decisions, 17 Dec 2026).
 */
export const userGroups = pgTable(
	'user_groups',
	{
		tenantId: tenantId(),
		userId: uuid('user_id').notNull(),
		groupId: uuid('group_id').notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.groupId] }), uniqueIndex('user_groups_one_group_uq').on(t.userId)],
);

/**
 * A user's registration on one app install (a shared phone has one row per user). The app holds the Ed25519 private
 * key; the server keeps the public key and trusts tokens only from assertions signed with it. Sync from old app
 * versions is refused.
 */
export const devices = pgTable('devices', {
	id: id(),
	tenantId: tenantId(),
	userId: uuid('user_id').notNull(),
	/** The app install (one per phone), shared by every user registered on it. */
	installId: uuid('install_id'),
	label: text('label'),
	/** Ed25519 public key, base64url (JWK `x`). */
	publicKey: text('public_key'),
	lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
	revokedAt: timestamp('revoked_at', { withTimezone: true }),
	revokedByUserId: uuid('revoked_by_user_id'),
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
		/** The actor is a platform operator (their user row is in the PLATFORM tenant), not one of the tenant's users. */
		viaPlatform: boolean('via_platform').notNull().default(false),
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
