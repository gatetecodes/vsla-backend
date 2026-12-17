import { boolean, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAt, id, tenantId } from './columns.js';

/**
 * The tenant directory. Not under row-level security: it holds no personal data and is read
 * before a tenant is known (organisation code → tenant). In the shared SaaS this moves to the control plane.
 */
export const tenants = pgTable('tenants', {
	id: id(),
	code: text('code').notNull().unique(),
	name: text('name').notNull(),
	country: text('country').notNull(),
	currency: text('currency').notNull(),
	locales: text('locales').array().notNull(),
	methodologyPack: text('methodology_pack').notNull(),
	/** Terminology, KPIs, allowed parameter ranges, branding: the tenant layer of the configuration. */
	settings: jsonb('settings').notNull().default({}),
	createdAt: createdAt(),
});

export const programmes = pgTable('programmes', {
	id: id(),
	tenantId: tenantId(),
	name: text('name').notNull(),
	donor: text('donor'),
	startsOn: date('starts_on'),
	endsOn: date('ends_on'),
	createdAt: createdAt(),
});

/** Rwanda: Province → District → Sector → Cell → Village. Levels come from tenant settings. */
export const adminAreas = pgTable(
	'admin_areas',
	{
		id: id(),
		tenantId: tenantId(),
		country: text('country').notNull(),
		level: integer('level').notNull(),
		parentId: uuid('parent_id'),
		name: text('name').notNull(),
		officialCode: text('official_code'),
	},
	(t) => [uniqueIndex('admin_areas_code_uq').on(t.tenantId, t.country, t.officialCode), index('admin_areas_parent_idx').on(t.parentId)],
);

/** Off by default; `sms` is the switch for member SMS (per tenant, optionally per group). */
export const featureFlags = pgTable(
	'feature_flags',
	{
		id: id(),
		tenantId: tenantId(),
		key: text('key').notNull(),
		groupId: uuid('group_id'),
		enabled: boolean('enabled').notNull().default(false),
		createdAt: createdAt(),
	},
	(t) => [uniqueIndex('feature_flags_scope_uq').on(t.tenantId, t.key, t.groupId)],
);
