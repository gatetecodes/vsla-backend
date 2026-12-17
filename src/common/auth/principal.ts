/** Tenant roles from FG §3, plus `platform_admin`: platform operators, who live in the PLATFORM tenant (decisions, 17 Dec 2026). */
export const ROLES = ['member', 'champion', 'field_officer', 'programme_staff', 'admin', 'platform_admin'] as const;
export type Role = (typeof ROLES)[number];

/** Who is calling. Group scope is resolved per request (ScopeService), not baked into the token. */
export interface Principal {
	userId: string;
	tenantId: string;
	role: Role;
	deviceId?: string;
	/**
	 * Set when a platform operator has opened this tenant: the operator (`userId`) lives in this platform tenant, acts as
	 * the tenant's admin, and every audit record they cause is marked as platform.
	 */
	platformTenantId?: string;
}
