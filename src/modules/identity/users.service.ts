import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { z } from 'zod';
import { revokedDeviceKey } from '../../common/auth/auth.guard.js';
import { normaliseEmail } from '../../common/auth/credentials.js';
import { isAdministrator, type Permission } from '../../common/auth/permissions.js';
import type { Principal, Role } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { newId } from '../../common/ids.js';
import { formatPhone, maskPhone, normalisePhone } from '../../common/phone.js';
import { PiiService } from '../../common/pii.service.js';
import type { Env } from '../../config/env.js';
import { TenantDb, type Tx } from '../../database/database.module.js';
import { devices, groups, tenants, userGroups, users } from '../../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { REDIS } from '../health/redis.provider.js';
import { PermissionsService } from '../permissions/permissions.service.js';
import { type CodeKeys, type CodePurpose, codeKeys, issueCode } from './codes.js';
import type { createUserRequestSchema, deviceSchema, userSchema } from './identity.schemas.js';

/**
 * Whom administrators manage: accounts, activation codes and other people's devices (FG §3). Anyone else needs a
 * permission the tenant granted (see `common/auth/permissions.ts`), and then manages only their own groups' champions.
 */
export const MANAGES: Partial<Record<Role, readonly Role[]>> = {
	admin: ['admin', 'programme_staff', 'field_officer', 'champion'],
	/** Operators add fellow operators, in the PLATFORM tenant; inside a tenant they act as its admin. */
	platform_admin: ['platform_admin'],
};

/** Longer than any access token lives (15 minutes for the app). */
const REVOCATION_MEMORY_S = 3600;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Local phone numbers are read in the tenant's country. */
export async function tenantCountry(tx: Tx, tenantId: string): Promise<string> {
	const [t] = await tx.select({ country: tenants.country }).from(tenants).where(eq(tenants.id, tenantId));
	if (!t) throw new NotFoundException();
	return t.country;
}

@Injectable()
export class UsersService {
	private readonly keys: CodeKeys;

	constructor(
		private readonly db: TenantDb,
		private readonly scope: ScopeService,
		private readonly audit: AuditService,
		private readonly pii: PiiService,
		private readonly permissions: PermissionsService,
		@Inject(REDIS) private readonly redis: Redis,
		config: ConfigService<Env, true>,
	) {
		this.keys = codeKeys(Buffer.from(String(config.get('PII_KEY')), 'base64'));
	}

	async list(p: Principal): Promise<z.infer<typeof userSchema>[]> {
		return this.db.run(p.tenantId, async (tx) => {
			await this.permissions.assert(tx, p, 'users.view');
			const visible = await this.visibleUserIds(tx, p);
			if (!visible.length) return [];
			const rows = await tx.select().from(users).where(inArray(users.id, visible)).orderBy(users.name);
			// Champions' groups from user_groups, field officers' from the groups naming them: each link has one home.
			const championOf = await tx
				.select({ userId: userGroups.userId, groupId: userGroups.groupId, name: groups.name })
				.from(userGroups)
				.innerJoin(groups, eq(groups.id, userGroups.groupId))
				.where(inArray(userGroups.userId, visible));
			const officerOf = await tx
				.select({ userId: sql<string>`${groups.fieldOfficerUserId}`, groupId: groups.id, name: groups.name })
				.from(groups)
				.where(inArray(groups.fieldOfficerUserId, visible));
			const memberships = [...championOf, ...officerOf].sort((a, b) => a.name.localeCompare(b.name));
			const active = await tx
				.select({ userId: devices.userId, n: sql<number>`count(*)::int` })
				.from(devices)
				.where(and(inArray(devices.userId, visible), eq(devices.status, 'active')))
				.groupBy(devices.userId);
			return rows.map((u) => ({
				id: u.id,
				name: u.name,
				role: u.role,
				email: u.email,
				hasPhone: u.phone !== null,
				phone: u.phone && isAdministrator(p) ? formatPhone(this.pii.decrypt(u.phone)) : null,
				phoneHint: u.phone ? maskPhone(this.pii.decrypt(u.phone)) : null,
				status: u.status,
				groupIds: memberships.filter((m) => m.userId === u.id).map((m) => m.groupId),
				groups: memberships.filter((m) => m.userId === u.id).map((m) => ({ id: m.groupId, name: m.name })),
				portal: { passwordSet: u.passwordHash !== null, totpEnabled: u.totpEnabledAt !== null },
				activeDevices: active.find((a) => a.userId === u.id)?.n ?? 0,
				lastLoginAt: iso(u.lastLoginAt),
				createdAt: u.createdAt.toISOString(),
			}));
		});
	}

	async create(p: Principal, req: z.infer<typeof createUserRequestSchema>): Promise<{ id: string }> {
		return this.db.run(p.tenantId, async (tx) => {
			if (isAdministrator(p)) this.assertCanManage(p, req.role);
			else {
				await this.permissions.assert(tx, p, 'users.add');
				if (req.role !== 'champion') throw new ForbiddenException({ code: 'role_not_allowed' });
				if (!(await this.scope.canAccessGroup(tx, p, req.groupId as string))) throw new ForbiddenException({ code: 'outside_portfolio' });
			}
			if (req.groupId) {
				const [found] = await tx.select({ id: groups.id }).from(groups).where(eq(groups.id, req.groupId));
				if (!found) throw new BadRequestException({ code: 'unknown_group' });
			}
			const phone = req.phone ? normalisePhone(req.phone, await tenantCountry(tx, p.tenantId)) : null;
			if (req.phone && !phone) throw new BadRequestException({ code: 'invalid_phone' });
			const email = req.email ? normaliseEmail(req.email) : null;
			if (email) {
				const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
				if (taken) throw new ConflictException({ code: 'email_taken' });
			}
			const id = newId();
			await tx.insert(users).values({
				id,
				tenantId: p.tenantId,
				name: req.name,
				role: req.role,
				email,
				phone: phone ? this.pii.encrypt(phone) : null,
			});
			if (req.groupId) await tx.insert(userGroups).values({ tenantId: p.tenantId, userId: id, groupId: req.groupId });
			await this.audit.record(tx, {
				tenantId: p.tenantId,
				actorUserId: p.userId,
				action: 'user.create',
				entity: 'user',
				entityId: id,
				after: { role: req.role, groupId: req.groupId ?? null },
			});
			return { id };
		});
	}

	/** A device code goes to the user's phone number; a portal code to their work email. Retires any earlier code. */
	async issueCode(
		p: Principal,
		userId: string,
		purpose: CodePurpose,
	): Promise<{ purpose: CodePurpose; code: string; expiresAt: string; sentTo: string | null }> {
		return this.db.run(p.tenantId, async (tx) => {
			const user = await this.managedUser(tx, p, userId, 'codes.issue');
			let lookupValue: string;
			if (purpose === 'device') {
				if (!user.phone) throw new BadRequestException({ code: 'no_phone', message: 'Add a phone number first.' });
				if (!['champion', 'field_officer'].includes(user.role)) throw new BadRequestException({ code: 'not_an_app_user' });
				const phone = normalisePhone(this.pii.decrypt(user.phone), await tenantCountry(tx, p.tenantId));
				if (!phone) throw new BadRequestException({ code: 'invalid_phone' });
				lookupValue = phone;
			} else {
				if (!user.email) throw new BadRequestException({ code: 'no_email', message: 'Add a work email first.' });
				if (user.role === 'champion') throw new BadRequestException({ code: 'not_a_portal_user' });
				lookupValue = user.email;
			}
			const issued = await issueCode(tx, this.keys, { tenantId: p.tenantId, userId, purpose, lookupValue, createdByUserId: p.userId });
			await this.audit.record(tx, {
				tenantId: p.tenantId,
				actorUserId: p.userId,
				action: `code.issue.${purpose}`,
				entity: 'user',
				entityId: userId,
			});
			return {
				purpose,
				code: issued.code,
				expiresAt: issued.expiresAt.toISOString(),
				sentTo: purpose === 'device' ? (isAdministrator(p) ? formatPhone(lookupValue) : maskPhone(lookupValue)) : lookupValue,
			};
		});
	}

	async devices(p: Principal, userId?: string): Promise<z.infer<typeof deviceSchema>[]> {
		return this.db.run(p.tenantId, async (tx) => {
			if (userId !== p.userId) await this.permissions.assert(tx, p, 'users.view');
			const visible = userId === p.userId ? [p.userId] : await this.visibleUserIds(tx, p);
			const ids = userId ? visible.filter((v) => v === userId) : visible;
			if (!ids.length) return [];
			const rows = await tx
				.select({ d: devices, userName: users.name })
				.from(devices)
				.innerJoin(users, eq(users.id, devices.userId))
				.where(inArray(devices.userId, ids))
				.orderBy(desc(devices.createdAt));
			return rows.map(({ d, userName }) => ({
				id: d.id,
				userId: d.userId,
				userName,
				label: d.label,
				appVersion: d.appVersion,
				status: d.status,
				lastSeenAt: iso(d.lastSeenAt),
				lastSyncAt: iso(d.lastSyncAt),
				pendingRecords: d.pendingRecords,
				createdAt: d.createdAt.toISOString(),
				revokedAt: iso(d.revokedAt),
			}));
		});
	}

	/** Signs a device out: no new tokens, and current ones are refused on their next request. Its unsynced records stay on the phone. */
	async revokeDevice(p: Principal, deviceId: string): Promise<void> {
		await this.db.run(p.tenantId, async (tx) => {
			const [d] = await tx.select().from(devices).where(eq(devices.id, deviceId));
			if (!d) throw new NotFoundException();
			if (d.userId !== p.userId) await this.managedUser(tx, p, d.userId, 'devices.revoke');
			if (d.status !== 'active') return;
			await tx.update(devices).set({ status: 'revoked', revokedAt: new Date(), revokedByUserId: p.userId }).where(eq(devices.id, deviceId));
			await this.audit.record(tx, {
				tenantId: p.tenantId,
				actorUserId: p.userId,
				action: 'device.revoke',
				entity: 'device',
				entityId: deviceId,
			});
		});
		await this.redis.set(revokedDeviceKey(deviceId), '1', 'EX', REVOCATION_MEMORY_S);
	}

	/** Administrators manage by role; anyone else needs the permission, and then only their own groups' champions. */
	private async managedUser(tx: Tx, p: Principal, userId: string, permission: Permission) {
		const [user] = await tx.select().from(users).where(eq(users.id, userId));
		if (!user) throw new NotFoundException();
		if (isAdministrator(p)) {
			this.assertCanManage(p, user.role as Role);
			return user;
		}
		await this.permissions.assert(tx, p, permission);
		if (user.role !== 'champion') throw new ForbiddenException({ code: 'role_not_allowed' });
		if (!(await this.visibleUserIds(tx, p)).includes(user.id)) throw new ForbiddenException({ code: 'outside_portfolio' });
		return user;
	}

	private assertCanManage(p: Principal, role: Role) {
		if (!MANAGES[p.role]?.includes(role)) throw new ForbiddenException({ code: 'role_not_allowed' });
	}

	/** Administrators, programme staff and operators (in the PLATFORM tenant) see everyone; a field officer sees themselves and their groups' champions. */
	private async visibleUserIds(tx: Tx, p: Principal): Promise<string[]> {
		if (isAdministrator(p) || p.role === 'programme_staff') {
			return (await tx.select({ id: users.id }).from(users)).map((r) => r.id);
		}
		if (p.role !== 'field_officer') return [p.userId];
		const mine = await this.scope.groupIds(tx, p);
		if (!mine.length) return [p.userId];
		const champions = await tx
			.selectDistinct({ id: users.id })
			.from(users)
			.innerJoin(userGroups, eq(userGroups.userId, users.id))
			.where(and(inArray(userGroups.groupId, mine), eq(users.role, 'champion')));
		return [p.userId, ...champions.map((c) => c.id).filter((id) => id !== p.userId)];
	}
}
