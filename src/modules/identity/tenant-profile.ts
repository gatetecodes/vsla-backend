import { z } from 'zod';
import type { tenants } from '../../database/schema/index.js';
import type { TenantProfile } from './identity.schemas.js';

/** The parts of `tenants.settings` identity reads, with the defaults that apply until a tenant sets them. */
const settingsSchema = z.object({
	branding: z
		.object({
			displayName: z.string().optional(),
			logoOnDarkUrl: z.url().optional(),
			logoOnLightUrl: z.url().optional(),
			// A bad title only loses itself, not the logos.
			dashboardTitle: z.string().trim().min(1).max(60).optional().catch(undefined),
		})
		.catch({}),
	security: z
		.object({
			offlineGraceDays: z.number().int().min(1).max(90).catch(30),
			autoLockMinutes: z.number().int().min(1).max(60).catch(5),
		})
		.catch({ offlineGraceDays: 30, autoLockMinutes: 5 }),
	/** Written by `pnpm areas:load` with the country's location tree. */
	areas: z.object({ levels: z.array(z.record(z.string(), z.string())).catch([]) }).catch({ levels: [] }),
});

export function tenantProfile(t: typeof tenants.$inferSelect): TenantProfile {
	const s = settingsSchema.parse({ branding: {}, security: {}, areas: {}, ...(t.settings as object) });
	return {
		id: t.id,
		code: t.code,
		name: t.name,
		country: t.country,
		currency: t.currency,
		locales: t.locales,
		branding: {
			displayName: s.branding.displayName ?? t.name,
			...(s.branding.logoOnDarkUrl ? { logoOnDarkUrl: s.branding.logoOnDarkUrl } : {}),
			...(s.branding.logoOnLightUrl ? { logoOnLightUrl: s.branding.logoOnLightUrl } : {}),
			...(s.branding.dashboardTitle ? { dashboardTitle: s.branding.dashboardTitle } : {}),
		},
		security: { offlineGraceDays: s.security.offlineGraceDays, autoLockMinutes: s.security.autoLockMinutes },
		adminLevels: s.areas.levels,
	};
}
