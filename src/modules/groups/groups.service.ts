import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, eq, ilike, inArray, isNull, max, or, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Principal } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { newId } from '../../common/ids.js';
import { TenantDb, type Tx } from '../../database/database.module.js';
import { adminAreas, groups, members, programmes, userGroups, users } from '../../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import type {
	areaRefSchema,
	areasQuerySchema,
	createGroupSchema,
	groupListQuerySchema,
	groupSchema,
	updateGroupSchema,
} from './groups.schemas.js';

type Group = z.infer<typeof groupSchema>;
type AreaRef = z.infer<typeof areaRefSchema>;
type Row = typeof groups.$inferSelect;

const seesWholeTenant = (p: Principal) => p.role === 'admin' || p.role === 'programme_staff';

/** Group registry for the portal: list with filters, create, read and change. Money and members come from sync. */
@Injectable()
export class GroupsService {
	constructor(
		private readonly db: TenantDb,
		private readonly scope: ScopeService,
		private readonly audit: AuditService,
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

	async create(p: Principal, req: z.infer<typeof createGroupSchema>): Promise<{ id: string; code: string }> {
		return this.db.run(p.tenantId, async (tx) => {
			// A field officer's new group is theirs: they cannot hand it to someone else.
			const fieldOfficerUserId = p.role === 'field_officer' ? p.userId : (req.fieldOfficerUserId ?? null);
			const championUserIds = [...new Set(req.championUserIds ?? [])];
			await this.checkArea(tx, req.adminAreaId);
			await this.checkProgramme(tx, req.programmeId ?? null);
			await this.checkFieldOfficer(tx, fieldOfficerUserId);
			await this.checkChampions(tx, p, championUserIds);
			const code = req.code ?? (await this.nextCode(tx, req.name));
			await this.assertCodeFree(tx, code);

			const id = newId();
			await tx.insert(groups).values({
				id,
				tenantId: p.tenantId,
				code,
				name: req.name,
				adminAreaId: req.adminAreaId,
				programmeId: req.programmeId ?? null,
				meetingFrequency: req.meetingFrequency,
				meetingDay: req.meetingDay,
				meetingTime: req.meetingTime,
				fieldOfficerUserId,
				status: 'setup',
			});
			const assigned = [...(fieldOfficerUserId ? [fieldOfficerUserId] : []), ...championUserIds];
			if (assigned.length) await tx.insert(userGroups).values(assigned.map((userId) => ({ tenantId: p.tenantId, userId, groupId: id })));
			await this.audit.record(tx, {
				tenantId: p.tenantId,
				actorUserId: p.userId,
				action: 'group.create',
				entity: 'group',
				entityId: id,
				after: { code, name: req.name, adminAreaId: req.adminAreaId, fieldOfficerUserId, championUserIds },
			});
			return { id, code };
		});
	}

	async update(p: Principal, id: string, req: z.infer<typeof updateGroupSchema>): Promise<Group> {
		return this.db.run(p.tenantId, async (tx) => {
			const before = await this.visibleGroup(tx, p, id);
			if (p.role === 'field_officer' && req.fieldOfficerUserId !== undefined && req.fieldOfficerUserId !== p.userId) {
				throw new ForbiddenException({ code: 'role_not_allowed' });
			}
			if (req.adminAreaId) await this.checkArea(tx, req.adminAreaId);
			if (req.programmeId !== undefined) await this.checkProgramme(tx, req.programmeId);
			if (req.fieldOfficerUserId !== undefined) await this.checkFieldOfficer(tx, req.fieldOfficerUserId);
			if (req.championUserIds) await this.checkChampions(tx, p, req.championUserIds);
			if (req.code && req.code !== before.code) await this.assertCodeFree(tx, req.code);

			const { championUserIds, ...fields } = req;
			if (Object.keys(fields).length) await tx.update(groups).set(fields).where(eq(groups.id, id));

			if (req.fieldOfficerUserId !== undefined && req.fieldOfficerUserId !== before.fieldOfficerUserId) {
				if (before.fieldOfficerUserId) {
					await tx.delete(userGroups).where(and(eq(userGroups.groupId, id), eq(userGroups.userId, before.fieldOfficerUserId)));
				}
				if (req.fieldOfficerUserId) {
					await tx.insert(userGroups).values({ tenantId: p.tenantId, userId: req.fieldOfficerUserId, groupId: id }).onConflictDoNothing();
				}
			}
			if (championUserIds) {
				const current = await this.championIds(tx, id);
				const wanted = new Set(championUserIds);
				const gone = current.filter((c) => !wanted.has(c));
				if (gone.length) await tx.delete(userGroups).where(and(eq(userGroups.groupId, id), inArray(userGroups.userId, gone)));
				const added = [...wanted].filter((c) => !current.includes(c));
				if (added.length) await tx.insert(userGroups).values(added.map((userId) => ({ tenantId: p.tenantId, userId, groupId: id })));
			}
			await this.audit.record(tx, {
				tenantId: p.tenantId,
				actorUserId: p.userId,
				action: 'group.update',
				entity: 'group',
				entityId: id,
				before: { code: before.code, name: before.name, adminAreaId: before.adminAreaId, fieldOfficerUserId: before.fieldOfficerUserId },
				after: req,
			});
			const [row] = await tx.select().from(groups).where(eq(groups.id, id));
			return (await this.describe(tx, [row as Row]))[0] as Group;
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

	/** Groups sit in a village: the lowest level loaded for the tenant's country. */
	private async checkArea(tx: Tx, areaId: string) {
		const [area] = await tx.select().from(adminAreas).where(eq(adminAreas.id, areaId));
		if (!area) throw new BadRequestException({ code: 'unknown_area' });
		const [deepest] = await tx
			.select({ level: max(adminAreas.level) })
			.from(adminAreas)
			.where(eq(adminAreas.country, area.country));
		if (area.level !== deepest?.level) throw new BadRequestException({ code: 'area_not_lowest_level' });
	}

	private async checkProgramme(tx: Tx, programmeId: string | null) {
		if (!programmeId) return;
		const [found] = await tx.select({ id: programmes.id }).from(programmes).where(eq(programmes.id, programmeId));
		if (!found) throw new BadRequestException({ code: 'unknown_programme' });
	}

	private async checkFieldOfficer(tx: Tx, userId: string | null) {
		if (!userId) return;
		const [u] = await tx
			.select({ id: users.id })
			.from(users)
			.where(and(eq(users.id, userId), eq(users.role, 'field_officer'), eq(users.status, 'active')));
		if (!u) throw new BadRequestException({ code: 'invalid_field_officer' });
	}

	/** Champions must exist; a field officer can only name champions already in their own groups. */
	private async checkChampions(tx: Tx, p: Principal, ids: string[]) {
		if (!ids.length) return;
		const found = await tx
			.select({ id: users.id })
			.from(users)
			.where(and(inArray(users.id, ids), eq(users.role, 'champion'), eq(users.status, 'active')));
		if (found.length !== new Set(ids).size) throw new BadRequestException({ code: 'invalid_champion' });
		if (p.role === 'field_officer') {
			const mine = await this.scope.groupIds(tx, p);
			const theirs = mine.length
				? await tx
						.selectDistinct({ userId: userGroups.userId })
						.from(userGroups)
						.where(and(inArray(userGroups.userId, ids), inArray(userGroups.groupId, mine)))
				: [];
			if (theirs.length !== new Set(ids).size) throw new ForbiddenException({ code: 'outside_portfolio' });
		}
	}

	private async championIds(tx: Tx, groupId: string): Promise<string[]> {
		const rows = await tx
			.select({ id: users.id })
			.from(userGroups)
			.innerJoin(users, eq(users.id, userGroups.userId))
			.where(and(eq(userGroups.groupId, groupId), eq(users.role, 'champion')));
		return rows.map((r) => r.id);
	}

	private async assertCodeFree(tx: Tx, code: string) {
		const [taken] = await tx.select({ id: groups.id }).from(groups).where(eq(groups.code, code));
		if (taken) throw new ConflictException({ code: 'code_taken' });
	}

	/** Two letters of the name and the first free number: Twisungane → TW01, then TW02. */
	private async nextCode(tx: Tx, name: string): Promise<string> {
		const letters = name
			.normalize('NFD')
			.replace(/[^A-Za-z]/g, '')
			.toUpperCase();
		const prefix = letters.length >= 2 ? letters.slice(0, 2) : 'GR';
		const taken = new Set(
			(
				await tx
					.select({ code: groups.code })
					.from(groups)
					.where(ilike(groups.code, `${prefix}%`))
			).map((r) => r.code.toUpperCase()),
		);
		for (let n = 1; ; n++) {
			const code = `${prefix}${String(n).padStart(2, '0')}`;
			if (!taken.has(code)) return code;
		}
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
