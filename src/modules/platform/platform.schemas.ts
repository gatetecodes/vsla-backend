import { z } from 'zod';
import { tenantProfileSchema } from '../identity/identity.schemas.js';

const uuid = z.uuid();

/** A logo as the portal uploads it: SVG or PNG, inline, small enough to sync to phones (as `pnpm tenant:branding`). */
const logo = z
	.string()
	.regex(/^data:image\/(svg\+xml|png);base64,[A-Za-z0-9+/]+=*$/, 'an SVG or PNG data URL')
	.max(70_000, 'under 48 KB');

export const platformTenantSchema = tenantProfileSchema.extend({
	createdAt: z.iso.datetime(),
	groups: z.number().int(),
	users: z.number().int(),
});
export const platformTenantsSchema = z.object({ tenants: z.array(platformTenantSchema) });

export const createTenantSchema = z.object({
	/** What staff type to sign in (RDI). */
	code: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^[A-Z][A-Z0-9-]{1,15}$/, 'letters, digits and dashes, 2 to 16, starting with a letter'),
	name: z.string().trim().min(2).max(120),
	/** ISO 3166 country: phone numbers are read there and its locations are loaded when the data exists. */
	country: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^[A-Z]{2}$/),
	currency: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^[A-Z]{3}$/)
		.default('RWF'),
	locales: z
		.array(z.string().regex(/^[a-z]{2}$/))
		.min(1)
		.max(4)
		.default(['rw', 'en']),
});

export const updateTenantSchema = z
	.object({
		name: z.string().trim().min(2).max(120),
		displayName: z.string().trim().min(2).max(120),
		/** Empty removes it ("Dashboard" then). */
		dashboardTitle: z.string().trim().max(60),
		logoOnDarkUrl: logo.nullable(),
		logoOnLightUrl: logo.nullable(),
		offlineGraceDays: z.number().int().min(1).max(90),
		autoLockMinutes: z.number().int().min(1).max(60),
	})
	.partial();

export const tenantSessionSchema = z.object({ accessToken: z.string(), expiresIn: z.number().int(), tenantId: uuid });
