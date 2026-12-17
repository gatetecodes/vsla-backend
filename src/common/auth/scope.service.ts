import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { groups, userGroups } from '../../database/schema/index.js';
import type { Principal } from './principal.js';

/**
 * Narrows access inside a tenant (row-level security already enforces the tenant itself).
 * Programme staff and admins see the whole tenant; a field officer the groups that name them as field officer; a champion
 * the one group they run.
 */
@Injectable()
export class ScopeService {
	async groupIds(tx: Tx, p: Principal): Promise<string[]> {
		if (p.role === 'programme_staff' || p.role === 'admin') {
			return (await tx.select({ id: groups.id }).from(groups)).map((r) => r.id);
		}
		if (p.role === 'field_officer') {
			return (await tx.select({ id: groups.id }).from(groups).where(eq(groups.fieldOfficerUserId, p.userId))).map((r) => r.id);
		}
		return (await tx.select({ id: userGroups.groupId }).from(userGroups).where(eq(userGroups.userId, p.userId))).map((r) => r.id);
	}

	async canAccessGroup(tx: Tx, p: Principal, groupId: string): Promise<boolean> {
		return (await this.groupIds(tx, p)).includes(groupId);
	}
}
