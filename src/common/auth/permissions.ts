import { z } from 'zod';
import type { Principal, Role } from './principal.js';

/**
 * Who does what, configurable within guardrails (decisions, 17 Dec 2026). Three layers, each inside the one above:
 *
 * 1. This catalogue (code): which roles may ever hold each permission. Outside it nothing can be granted, and the
 *    guardrails that protect members' money are not permissions at all: append-only money, corrections by a second
 *    person, a champion's single group, aggregates only for programme staff, no override of loan eligibility, the audit log.
 * 2. Platform limits (per tenant, set by platform operators): which of those roles the tenant may grant each permission to.
 * 3. Tenant grants (set by the tenant's administrators): who holds each permission; FG §3's table until they change it.
 *
 * Administrators hold every permission (FG §3: full access, every action logged). Scope does not change with a
 * permission: a field officer acts on their own groups' champions only. Champions' and members' rights stay as FG §3
 * sets them; each later phase adds its own permissions here (approving corrections, exports, constitution defaults).
 */
export const GRANTABLE_ROLES = ['programme_staff', 'field_officer'] as const;
export type GrantableRole = (typeof GRANTABLE_ROLES)[number];

export const PERMISSIONS = ['users.view', 'users.add', 'codes.issue', 'devices.revoke', 'groups.assign_officer'] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type RoleMap = Record<Permission, GrantableRole[]>;

interface Entry {
	/** The roles that may ever hold it. */
	eligible: readonly GrantableRole[];
	/** FG §3's answer, the default. */
	guide: readonly GrantableRole[];
}

export const CATALOGUE: Record<Permission, Entry> = {
	/** Programme staff: everyone; field officers: themselves and their groups' champions. */
	'users.view': { eligible: ['programme_staff', 'field_officer'], guide: ['field_officer'] },
	/** Field officers: champions, for their own groups. */
	'users.add': { eligible: ['field_officer'], guide: [] },
	/** Field officers: phone codes for their groups' champions. */
	'codes.issue': { eligible: ['field_officer'], guide: [] },
	/** Field officers: their groups' champions' phones. Everyone may sign out their own phone. */
	'devices.revoke': { eligible: ['field_officer'], guide: [] },
	'groups.assign_officer': { eligible: ['programme_staff'], guide: [] },
};

const map = (pick: (e: Entry) => readonly GrantableRole[]): RoleMap =>
	Object.fromEntries(PERMISSIONS.map((k) => [k, [...pick(CATALOGUE[k])]])) as RoleMap;

export const ELIGIBLE: RoleMap = map((e) => e.eligible);
export const GUIDE: RoleMap = map((e) => e.guide);

/** A role map as stored or sent: unknown permissions and roles are dropped, order follows the catalogue. */
export const roleMapSchema = z.partialRecord(z.enum(PERMISSIONS), z.array(z.enum(GRANTABLE_ROLES)));
export type PartialRoleMap = z.infer<typeof roleMapSchema>;

const stored = z.object({ limits: roleMapSchema.optional().catch(undefined), grants: roleMapSchema.optional().catch(undefined) }).catch({});

/** `tenants.settings.permissions` resolved: limits default to the catalogue, grants to the guide, each kept inside the one above. */
export function resolvePermissions(raw: unknown): { limits: RoleMap; grants: RoleMap } {
	const s = stored.parse(raw ?? {});
	const limits = map((e) => e.eligible);
	const grants = map((e) => e.guide);
	for (const k of PERMISSIONS) {
		const cap = CATALOGUE[k].eligible;
		limits[k] = cap.filter((r) => (s.limits?.[k] ?? cap).includes(r));
		grants[k] = limits[k].filter((r) => (s.grants?.[k] ?? CATALOGUE[k].guide).includes(r));
	}
	return { limits, grants };
}

/** Roles outside the bounds, as `permission: role` pairs; empty when the map fits. */
export function outside(want: PartialRoleMap, bounds: RoleMap): string[] {
	return PERMISSIONS.flatMap((k) => (want[k] ?? []).filter((r) => !bounds[k].includes(r)).map((r) => `${k}: ${r}`));
}

/** Administrators of a tenant, and operators in their own PLATFORM tenant, hold everything. */
export const isAdministrator = (p: Pick<Principal, 'role'>) => p.role === 'admin' || p.role === 'platform_admin';

export function holds(p: Pick<Principal, 'role'>, permission: Permission, grants: RoleMap): boolean {
	if (isAdministrator(p)) return true;
	return (grants[permission] as Role[]).includes(p.role);
}

export function permissionsOf(p: Pick<Principal, 'role'>, grants: RoleMap): Permission[] {
	return PERMISSIONS.filter((k) => holds(p, k, grants));
}
