import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, eq, ilike, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Principal } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { TenantDb, type Tx } from '../../database/database.module.js';
import { adminAreas, groups, members, programmes, userGroups, users } from '../../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { PermissionsService } from '../permissions/permissions.service.js';
import type { areaRefSchema, areasQuerySchema, groupListQuerySchema, groupSchema } from './groups.schemas.js';

type Group = z.infer<typeof groupSchema>;
type AreaRef = z.infer<typeof areaRefSchema>;
type Row = typeof groups.$inferSelect;

const seesWholeTenant = (p: Principal) => p.role === 'admin' || p.role === 'programme_staff';

/**
 * Groups for the portal: list with filters, read, and who supports them. Groups are created and set up in the app by
 * field staff (FG §5.1) and arrive by sync; the portal changes only the field officer, a staff decision.
 */
@Injectable()
export class GroupsService {
	constructor(
		private readonly db: TenantDb,
		private readonly scope: ScopeService,
		private readonly audit: AuditService,
		private readonly permissions: PermissionsService,
	) {}

	async list(p: Principal, q: z.infer<typeof groupListQuerySchema>) {
		return this.db.run(p.tenantId, async (tx) => {
			const where: SQL[] = [];
			if (!seesWholeTenant(p)) {
				const mine = await this.scope.groupIds(tx, p);
				if (!mine.length) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
				where.push(inArray(groups.id, mine));
			}
			if (q.q) {
				const like = `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
				where.push(or(ilike(groups.name, like), ilike(groups.code, like)) as SQL);
			}
			if (q.status) where.push(eq(groups.status, q.status));
			if (q.programmeId) where.push(eq(groups.programmeId, q.programmeId));
			if (q.fieldOfficerId) where.push(eq(groups.fieldOfficerUserId, q.fieldOfficerId));
			if (q.areaId) {
				where.push(sql`${groups.adminAreaId} in (
					with recursive below as (
						select id from admin_areas where id = ${q.areaId}
						union all
						select a.id from admin_areas a join below b on a.parent_id = b.id
					) select id from below)`);
			}
			const cond = where.length ? and(...where) : undefined;
			const [total] = await tx.select({ n: count() }).from(groups).where(cond);
			const rows = await tx
				.select()
				.from(groups)
				.where(cond)
				.orderBy(asc(groups.name), asc(groups.code))
				.limit(q.pageSize)
				.offset((q.page - 1) * q.pageSize);
			return { items: await this.describe(tx, rows), total: total?.n ?? 0, page: q.page, pageSize: q.pageSize };
		});
	}

	async get(p: Principal, id: string): Promise<Group> {
		return this.db.run(p.tenantId, async (tx) => {
			const row = await this.visibleGroup(tx, p, id);
			return (await this.describe(tx, [row]))[0] as Group;
		});
	}

	/**
	 * Hands groups to one field officer, or to none. Administrators only (the controller's roles; FG §3). The old
	 * officer loses access with the column: there is no other link to undo. Groups already with that officer are left out.
	 */
	async assignFieldOfficer(p: Principal, groupIds: string[], fieldOfficerUserId: string | null): Promise<{ changed: number }> {
		return this.db.run(p.tenantId, async (tx) => {
			await this.permissions.assert(tx, p, 'groups.assign_officer');
			await this.checkFieldOfficer(tx, fieldOfficerUserId);
			const ids = [...new Set(groupIds)];
			const rows = await tx
				.select({ id: groups.id, fieldOfficerUserId: groups.fieldOfficerUserId })
				.from(groups)
				.where(inArray(groups.id, ids));
			if (rows.length !== ids.length) throw new BadRequestException({ code: 'unknown_group' });
			const moving = rows.filter((r) => r.fieldOfficerUserId !== fieldOfficerUserId);
			if (!moving.length) return { changed: 0 };
			await tx
				.update(groups)
				.set({ fieldOfficerUserId })
				.where(
					inArray(
						groups.id,
						moving.map((r) => r.id),
					),
				);
			for (const r of moving) {
				await this.audit.record(tx, {
					tenantId: p.tenantId,
					actorUserId: p.userId,
					action: 'group.update',
					entity: 'group',
					entityId: r.id,
					before: { fieldOfficerUserId: r.fieldOfficerUserId },
					after: { fieldOfficerUserId },
				});
			}
			return { changed: moving.length };
		});
	}

	/** Children of an area, or a whole level down to sectors (districts for a filter, say). */
	async areas(p: Principal, q: z.infer<typeof areasQuerySchema>) {
		return this.db.run(p.tenantId, async (tx) => {
			const where = q.parentId
				? eq(adminAreas.parentId, q.parentId)
				: q.level
					? eq(adminAreas.level, q.level)
					: isNull(adminAreas.parentId);
			const rows = await tx
				.select({ id: adminAreas.id, level: adminAreas.level, name: adminAreas.name, parentId: adminAreas.parentId })
				.from(adminAreas)
				.where(where)
				.orderBy(asc(adminAreas.name));
			return { areas: rows };
		});
	}

	async programmes(p: Principal) {
		return this.db.run(p.tenantId, async (tx) => ({
			programmes: await tx
				.select({ id: programmes.id, name: programmes.name, donor: programmes.donor })
				.from(programmes)
				.orderBy(asc(programmes.name)),
		}));
	}

	private async visibleGroup(tx: Tx, p: Principal, id: string): Promise<Row> {
		const [row] = await tx.select().from(groups).where(eq(groups.id, id));
		if (!row) throw new NotFoundException();
		if (!seesWholeTenant(p) && !(await this.scope.canAccessGroup(tx, p, id))) throw new ForbiddenException({ code: 'outside_portfolio' });
		return row;
	}

	/** The list shape: location path, programme, people and member count, in a fixed number of queries per page. */
	private async describe(tx: Tx, rows: Row[]): Promise<Group[]> {
		if (!rows.length) return [];
		const ids = rows.map((r) => r.id);
		const paths = await areaPaths(
			tx,
			rows.map((r) => r.adminAreaId).filter((a): a is string => a !== null),
		);
		const programmeIds = [...new Set(rows.map((r) => r.programmeId).filter((x): x is string => x !== null))];
		const progs = programmeIds.length
			? await tx.select({ id: programmes.id, name: programmes.name }).from(programmes).where(inArray(programmes.id, programmeIds))
			: [];
		const officerIds = [...new Set(rows.map((r) => r.fieldOfficerUserId).filter((x): x is string => x !== null))];
		const officers = officerIds.length
			? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, officerIds))
			: [];
		const champions = await tx
			.select({ groupId: userGroups.groupId, id: users.id, name: users.name })
			.from(userGroups)
			.innerJoin(users, eq(users.id, userGroups.userId))
			.where(and(inArray(userGroups.groupId, ids), eq(users.role, 'champion')))
			.orderBy(asc(users.name));
		const counts = await tx
			.select({ groupId: members.groupId, n: count() })
			.from(members)
			.where(and(inArray(members.groupId, ids), eq(members.status, 'active')))
			.groupBy(members.groupId);
		return rows.map((r) => ({
			id: r.id,
			code: r.code,
			name: r.name,
			status: r.status,
			area: r.adminAreaId ? (paths.get(r.adminAreaId) ?? []) : [],
			programme: progs.find((x) => x.id === r.programmeId) ?? null,
			fieldOfficer: officers.find((x) => x.id === r.fieldOfficerUserId) ?? null,
			champions: champions.filter((c) => c.groupId === r.id).map(({ id, name }) => ({ id, name })),
			meeting: { frequency: r.meetingFrequency, day: r.meetingDay, time: r.meetingTime ? r.meetingTime.slice(0, 5) : null },
			members: counts.find((c) => c.groupId === r.id)?.n ?? 0,
			createdAt: r.createdAt.toISOString(),
		}));
	}

	private async checkFieldOfficer(tx: Tx, userId: string | null) {
		if (!userId) return;
		const [u] = await tx
			.select({ id: users.id })
			.from(users)
			.where(and(eq(users.id, userId), eq(users.role, 'field_officer'), eq(users.status, 'active')));
		if (!u) throw new BadRequestException({ code: 'invalid_field_officer' });
	}
}

/** Each area's path from the top level down to itself. */
export async function areaPaths(tx: Tx, areaIds: string[]): Promise<Map<string, AreaRef[]>> {
	const out = new Map<string, AreaRef[]>();
	const unique = [...new Set(areaIds)];
	if (!unique.length) return out;
	const rows = await tx.execute<{ start: string; id: string; level: number; name: string }>(sql`
		with recursive up as (
			select a.id as start, a.id, a.parent_id, a.level, a.name from admin_areas a
			where a.id in (${sql.join(
				unique.map((id) => sql`${id}::uuid`),
				sql`, `,
			)})
			union all
			select up.start, p.id, p.parent_id, p.level, p.name from admin_areas p join up on p.id = up.parent_id
		)
		select start, id, level, name from up order by start, level`);
	for (const r of rows.rows) {
		const path = out.get(r.start) ?? [];
		path.push({ id: r.id, level: Number(r.level), name: r.name });
		out.set(r.start, path);
	}
	return out;
}
