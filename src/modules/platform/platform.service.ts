import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { asc, count, eq, ne } from 'drizzle-orm';
import type { z } from 'zod';
import type { PartialRoleMap } from '../../common/auth/permissions.js';
import type { Principal } from '../../common/auth/principal.js';
import { TokenService } from '../../common/auth/token.service.js';
import { newId } from '../../common/ids.js';
import { PLATFORM_CODE } from '../../common/platform.js';
import { loadAdminAreas } from '../../database/admin-areas.js';
import { TenantDb } from '../../database/database.module.js';
import { groups, tenants, users } from '../../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { tenantProfile } from '../identity/tenant-profile.js';
import { PermissionsService } from '../permissions/permissions.service.js';
import type { createTenantSchema, updateTenantSchema } from './platform.schemas.js';

/** How long an operator stays inside a tenant before opening it again. */
const TENANT_SESSION = { ttl: '8h', seconds: 8 * 3600 } as const;

/**
 * Platform operators govern the platform (decisions, 17 Dec 2026): they create and configure tenants, and open any
 * tenant as its administrator. What they do inside a tenant is in that tenant's audit log, marked as platform.
 */
@Injectable()
export class PlatformService {
	constructor(
		private readonly db: TenantDb,
		private readonly tokens: TokenService,
		private readonly audit: AuditService,
		private readonly permissions: PermissionsService,
	) {}

	async tenants(p: Principal) {
		const home = await this.platformTenant(p);
		const rows = await this.db.directory.select().from(tenants).where(ne(tenants.id, home.id)).orderBy(asc(tenants.name));
		const out = [];
		for (const t of rows) {
			const counts = await this.db.run(t.id, async (tx) => ({
				groups: (await tx.select({ n: count() }).from(groups))[0]?.n ?? 0,
				users: (await tx.select({ n: count() }).from(users))[0]?.n ?? 0,
			}));
			out.push({ ...tenantProfile(t), createdAt: t.createdAt.toISOString(), ...counts });
		}
		return { tenants: out };
	}

	/** A new tenant with its country's locations; its first administrator comes next, from inside it (Users and devices). */
	async create(p: Principal, req: z.infer<typeof createTenantSchema>) {
		const home = await this.platformTenant(p);
		if (req.code === PLATFORM_CODE) throw new ConflictException({ code: 'tenant_code_taken' });
		const [taken] = await this.db.directory.select({ id: tenants.id }).from(tenants).where(eq(tenants.code, req.code));
		if (taken) throw new ConflictException({ code: 'tenant_code_taken' });
		const id = newId();
		await this.db.directory.insert(tenants).values({
			id,
			code: req.code,
			name: req.name,
			country: req.country,
			currency: req.currency,
			locales: req.locales,
			methodologyPack: 'vsla-standard',
			settings: { branding: { displayName: req.name } },
		});
		const areas = await this.db.run(id, async (tx) => {
			try {
				// biome-ignore lint/suspicious/noExplicitAny: the loader takes any drizzle transaction
				return await loadAdminAreas(tx as any, id);
			} catch (e) {
				// No location data for this country yet: the tenant works, its groups just have no place.
				if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
				throw e;
			}
		});
		await this.db.run(home.id, (tx) =>
			this.audit.record(tx, {
				tenantId: home.id,
				actorUserId: p.userId,
				action: 'tenant.create',
				entity: 'tenant',
				entityId: id,
				after: req,
			}),
		);
		return { id, code: req.code, areasLoaded: areas?.loaded ?? 0 };
	}

	async update(p: Principal, id: string, req: z.infer<typeof updateTenantSchema>) {
		const home = await this.platformTenant(p);
		const t = await this.tenant(id, home.id);
		const settings = structuredClone((t.settings ?? {}) as Record<string, Record<string, unknown>>);
		const branding = { ...(settings.branding ?? {}) };
		const security = { ...(settings.security ?? {}) };
		if (req.displayName !== undefined) branding.displayName = req.displayName;
		if (req.dashboardTitle !== undefined) {
			if (req.dashboardTitle) branding.dashboardTitle = req.dashboardTitle;
			else delete branding.dashboardTitle;
		}
		for (const key of ['logoOnDarkUrl', 'logoOnLightUrl'] as const) {
			const v = req[key];
			if (v === null) delete branding[key];
			else if (v !== undefined) branding[key] = v;
		}
		if (req.offlineGraceDays !== undefined) security.offlineGraceDays = req.offlineGraceDays;
		if (req.autoLockMinutes !== undefined) security.autoLockMinutes = req.autoLockMinutes;
		const [row] = await this.db.directory
			.update(tenants)
			.set({ ...(req.name ? { name: req.name } : {}), settings: { ...settings, branding, security } })
			.where(eq(tenants.id, id))
			.returning();
		const { logoOnDarkUrl, logoOnLightUrl, ...shown } = req;
		await this.db.run(id, (tx) =>
			this.audit.record(tx, {
				tenantId: id,
				actorUserId: p.userId,
				viaPlatform: true,
				action: 'tenant.settings',
				entity: 'tenant',
				entityId: id,
				after: { ...shown, ...(logoOnDarkUrl !== undefined || logoOnLightUrl !== undefined ? { logos: 'changed' } : {}) },
			}),
		);
		return tenantProfile(row as typeof tenants.$inferSelect);
	}

	/** What the tenant may grant, and what it has granted. */
	async permissionsOf(p: Principal, id: string) {
		const home = await this.platformTenant(p);
		const t = await this.tenant(id, home.id);
		return this.db.run(t.id, (tx) => this.permissions.view(tx, t.id));
	}

	/** Platform limits: which roles the tenant may grant each permission to, inside the catalogue. */
	async setLimits(p: Principal, id: string, limits: PartialRoleMap) {
		const home = await this.platformTenant(p);
		const t = await this.tenant(id, home.id);
		return this.db.run(t.id, (tx) => this.permissions.setLimits(tx, p.userId, t.id, limits));
	}

	/** A token to work inside the tenant as its administrator, marked as platform; the operator stays signed in here too. */
	async open(p: Principal, id: string) {
		const home = await this.platformTenant(p);
		const t = await this.tenant(id, home.id);
		await this.db.run(t.id, (tx) =>
			this.audit.record(tx, {
				tenantId: t.id,
				actorUserId: p.userId,
				viaPlatform: true,
				action: 'platform.open',
				entity: 'tenant',
				entityId: t.id,
			}),
		);
		const accessToken = await this.tokens.sign(
			{ userId: p.userId, tenantId: t.id, role: 'admin', platformTenantId: home.id },
			TENANT_SESSION.ttl,
		);
		return { accessToken, expiresIn: TENANT_SESSION.seconds, tenantId: t.id };
	}

	/** Operators act from the PLATFORM tenant only; the role alone, anywhere else, is refused. */
	private async platformTenant(p: Principal) {
		const [home] = await this.db.directory.select().from(tenants).where(eq(tenants.id, p.tenantId));
		if (p.role !== 'platform_admin' || home?.code !== PLATFORM_CODE) throw new ForbiddenException();
		return home;
	}

	private async tenant(id: string, homeId: string) {
		if (id === homeId) throw new BadRequestException({ code: 'platform_tenant' });
		const [t] = await this.db.directory.select().from(tenants).where(eq(tenants.id, id));
		if (!t) throw new NotFoundException();
		return t;
	}
}
