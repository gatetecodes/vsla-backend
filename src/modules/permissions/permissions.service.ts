import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
	CATALOGUE,
	ELIGIBLE,
	GRANTABLE_ROLES,
	holds,
	isAdministrator,
	outside,
	type PartialRoleMap,
	PERMISSIONS,
	type Permission,
	permissionsOf,
	type RoleMap,
	resolvePermissions,
} from '../../common/auth/permissions.js';
import type { Principal } from '../../common/auth/principal.js';
import type { Tx } from '../../database/database.module.js';
import { tenants } from '../../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import type { permissionsViewSchema } from './permissions.schemas.js';

/** Reads and changes who does what in a tenant (see `common/auth/permissions.ts` for the three layers). */
@Injectable()
export class PermissionsService {
	constructor(private readonly audit: AuditService) {}

	async resolved(tx: Tx, tenantId: string, lock = false) {
		const q = tx.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId));
		const [t] = lock ? await q.for('update') : await q;
		if (!t) throw new NotFoundException();
		return resolvePermissions((t.settings as { permissions?: unknown } | null)?.permissions);
	}

	async can(tx: Tx, p: Principal, permission: Permission): Promise<boolean> {
		if (isAdministrator(p)) return true;
		return holds(p, permission, (await this.resolved(tx, p.tenantId)).grants);
	}

	async assert(tx: Tx, p: Principal, permission: Permission): Promise<void> {
		if (!(await this.can(tx, p, permission))) throw new ForbiddenException({ code: 'not_permitted', message: `Needs ${permission}.` });
	}

	async mine(tx: Tx, p: Principal): Promise<Permission[]> {
		if (isAdministrator(p)) return [...PERMISSIONS];
		return permissionsOf(p, (await this.resolved(tx, p.tenantId)).grants);
	}

	async view(tx: Tx, tenantId: string): Promise<z.infer<typeof permissionsViewSchema>> {
		const { limits, grants } = await this.resolved(tx, tenantId);
		return {
			roles: [...GRANTABLE_ROLES],
			permissions: PERMISSIONS.map((key) => ({
				key,
				eligible: [...CATALOGUE[key].eligible],
				guide: [...CATALOGUE[key].guide],
				limit: limits[key],
				granted: grants[key],
			})),
		};
	}

	/** A tenant administrator chooses, inside the platform's limits. */
	async setGrants(tx: Tx, p: Principal, want: PartialRoleMap) {
		const before = await this.resolved(tx, p.tenantId, true);
		const refused = outside(want, before.limits);
		if (refused.length)
			throw new BadRequestException({ code: 'outside_limits', message: `Not allowed by the platform: ${refused.join(', ')}.` });
		const grants = { ...before.grants, ...want } as RoleMap;
		await this.write(tx, p.tenantId, { limits: before.limits, grants });
		await this.audit.record(tx, {
			tenantId: p.tenantId,
			actorUserId: p.userId,
			action: 'permissions.grants',
			entity: 'tenant',
			entityId: p.tenantId,
			before: { grants: before.grants },
			after: { grants },
		});
		return this.view(tx, p.tenantId);
	}

	/** A platform operator sets what the tenant may grant; grants beyond the new limits are taken away. */
	async setLimits(tx: Tx, operatorId: string, tenantId: string, want: PartialRoleMap) {
		const refused = outside(want, ELIGIBLE);
		if (refused.length) throw new BadRequestException({ code: 'not_eligible', message: `Never allowed: ${refused.join(', ')}.` });
		const before = await this.resolved(tx, tenantId, true);
		const limits = { ...before.limits, ...want } as RoleMap;
		const grants = Object.fromEntries(PERMISSIONS.map((k) => [k, before.grants[k].filter((r) => limits[k].includes(r))])) as RoleMap;
		await this.write(tx, tenantId, { limits, grants });
		await this.audit.record(tx, {
			tenantId,
			actorUserId: operatorId,
			viaPlatform: true,
			action: 'permissions.limits',
			entity: 'tenant',
			entityId: tenantId,
			before,
			after: { limits, grants },
		});
		return this.view(tx, tenantId);
	}

	/** Only the permissions key changes, so a branding change at the same moment is not lost. */
	private async write(tx: Tx, tenantId: string, value: { limits: RoleMap; grants: RoleMap }) {
		await tx
			.update(tenants)
			.set({ settings: sql`jsonb_set(coalesce(${tenants.settings}, '{}'::jsonb), '{permissions}', ${JSON.stringify(value)}::jsonb, true)` })
			.where(eq(tenants.id, tenantId));
	}
}
