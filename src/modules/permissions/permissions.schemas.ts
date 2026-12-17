import { z } from 'zod';
import { GRANTABLE_ROLES, PERMISSIONS, roleMapSchema } from '../../common/auth/permissions.js';

const roles = z.array(z.enum(GRANTABLE_ROLES));

/** One permission as the "Who does what" page shows it: the catalogue, the platform's limit and the tenant's choice. */
export const permissionRowSchema = z.object({
	key: z.enum(PERMISSIONS),
	/** Roles that may ever hold it (code). */
	eligible: roles,
	/** FG §3's answer: the default. */
	guide: roles,
	/** Roles the platform lets this tenant grant it to. */
	limit: roles,
	/** Roles that hold it now. Administrators always do. */
	granted: roles,
});
export const permissionsViewSchema = z.object({ roles, permissions: z.array(permissionRowSchema) });

/** Permissions left out keep their current roles. */
export const setGrantsSchema = z.object({ grants: roleMapSchema });
export const setLimitsSchema = z.object({ limits: roleMapSchema });
