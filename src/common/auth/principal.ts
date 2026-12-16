export const ROLES = ['member', 'champion', 'field_officer', 'programme_staff', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Who is calling. Group scope is resolved per request (ScopeService), not baked into the token. */
export interface Principal {
	userId: string;
	tenantId: string;
	role: Role;
	deviceId?: string;
}
