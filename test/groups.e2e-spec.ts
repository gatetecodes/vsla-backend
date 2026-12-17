/**
 * Groups end to end: what the portal reads (list with filters, a group, the location lookups behind the filters), handing
 * groups to a field officer, and the scope rules (field officers see only their own groups; tenants are apart). Groups
 * are created in the app (FG §5.1), so these tests add them to the database as sync would.
 */
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO } from '../src/database/seed.js';
import { OTHER, OWNER, startApp, type TestApp } from './support.js';

type Area = { id: string; level: number; name: string; parentId: string | null };

describe.skipIf(!OWNER)('groups (e2e)', () => {
	let t: TestApp;
	let admin: string;
	let staff: string;
	let officer: string;
	let champion: string;
	let otherStaff: string;
	const http = () => request(t.app.getHttpServer());
	const as = (token: string) => ({ Authorization: `Bearer ${token}` });

	const children = async (parentId?: string, level?: number): Promise<Area[]> =>
		(await http().get('/v1/admin-areas').query({ parentId, level }).set(as(staff)).expect(200)).body.areas;
	const pick = (areas: Area[], name: string) => {
		const a = areas.find((x) => x.name === name);
		if (!a) throw new Error(`no ${name}`);
		return a;
	};
	/** The first village under a path of names below the province. */
	const village = async (district: string, sector: string): Promise<{ village: Area; district: Area }> => {
		const d = pick(await children(undefined, 2), district);
		const s = pick(await children(d.id), sector);
		const [cell] = await children(s.id);
		const [v] = await children(cell?.id);
		return { village: v as Area, district: d };
	};
	/** A group as the app's sync would leave it: in setup, in a village, maybe with a field officer. */
	const addGroup = async (name: string, code: string, villageId: string, fieldOfficer: string | null = null): Promise<string> => {
		const id = uuidv7();
		await t.owner((c) =>
			c.query(
				`insert into groups (id, tenant_id, code, name, admin_area_id, meeting_frequency, meeting_day, meeting_time, field_officer_user_id)
				 values ($1, $2, $3, $4, $5, 'weekly', 2, '09:30', $6)`,
				[id, DEMO.tenantId, code, name, villageId, fieldOfficer],
			),
		);
		return id;
	};

	beforeAll(async () => {
		t = await startApp('groups');
		admin = await t.tokens.sign({ userId: DEMO.admin, tenantId: DEMO.tenantId, role: 'admin' });
		staff = await t.tokens.sign({ userId: DEMO.programmeStaff, tenantId: DEMO.tenantId, role: 'programme_staff' });
		officer = await t.tokens.sign({ userId: DEMO.fieldOfficer, tenantId: DEMO.tenantId, role: 'field_officer' });
		champion = await t.tokens.sign({ userId: DEMO.champion, tenantId: DEMO.tenantId, role: 'champion' });
		otherStaff = await t.tokens.sign({
			userId: DEMO.programmeStaff.replace(/^0193a000/, '0193b000'),
			tenantId: OTHER.tenantId,
			role: 'programme_staff',
		});
	}, 90_000);

	afterAll(async () => t?.close());

	it('lists groups with where they meet, who runs them and how many members they have', async () => {
		const res = await http().get('/v1/groups').set(as(staff)).expect(200);
		expect(res.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
		const [tw] = res.body.items;
		expect(tw).toMatchObject({
			code: 'TW01',
			name: 'Twisungane',
			status: 'active',
			programme: { name: 'VSLA digitisation pilot' },
			fieldOfficer: { id: DEMO.fieldOfficer, name: 'Mugisha Patrick' },
			champions: [{ id: DEMO.champion }],
			meeting: { frequency: 'weekly', day: 4, time: '14:00' },
			members: DEMO.members.length,
		});
		expect(tw.area.map((a: Area) => a.name).slice(0, 4)).toEqual(['Southern Province', 'Gisagara', 'Mamba', 'Mamba']);
		expect(tw.area.map((a: Area) => a.level)).toEqual([1, 2, 3, 4, 5]);
	});

	it('serves the location tree a level at a time', async () => {
		expect(await children(undefined, 2)).toHaveLength(30);
		const gisagara = pick(await children(undefined, 2), 'Gisagara');
		expect(gisagara.level).toBe(2);
		expect((await children(gisagara.id)).map((s) => s.name)).toContain('Mamba');
		expect(await children()).toHaveLength(5);
	});

	it('has no way to create or edit a group: field staff set groups up in the app', async () => {
		const { village: v } = await village('Huye', 'Tumba');
		await addGroup('Imbere Heza', 'IM01', v.id, DEMO.fieldOfficer);
		await addGroup('Imena', 'IM02', v.id);
		const create = await http().post('/v1/groups').set(as(staff)).send({ name: 'Portal group', adminAreaId: v.id });
		expect(create.status).toBe(404);
		const edit = await http().patch(`/v1/groups/${DEMO.groupId}`).set(as(staff)).send({ name: 'Renamed' });
		expect(edit.status).toBe(404);
		const got = await http().get(`/v1/groups?q=IM01`).set(as(staff)).expect(200);
		expect(got.body.items[0]).toMatchObject({
			status: 'setup',
			fieldOfficer: { id: DEMO.fieldOfficer },
			meeting: { day: 2, time: '09:30' },
		});
		expect(got.body.items[0].area.map((a: Area) => a.name).slice(0, 3)).toEqual(['Southern Province', 'Huye', 'Tumba']);
	});

	describe('filters', () => {
		it('finds groups by any level of place, name or code, status, and a page at a time', async () => {
			const { district } = await village('Gisagara', 'Save');
			const inGisagara = await http().get('/v1/groups').query({ areaId: district.id }).set(as(staff)).expect(200);
			expect(inGisagara.body.items.map((g: { code: string }) => g.code)).toEqual(['TW01']);
			const byName = await http().get('/v1/groups').query({ q: 'imbere' }).set(as(staff)).expect(200);
			expect(byName.body.items.map((g: { name: string }) => g.name)).toEqual(['Imbere Heza']);
			const byCode = await http().get('/v1/groups').query({ q: 'im0' }).set(as(staff)).expect(200);
			expect(byCode.body.total).toBe(2);
			const setup = await http().get('/v1/groups').query({ status: 'setup' }).set(as(staff)).expect(200);
			expect(setup.body.items.every((g: { status: string }) => g.status === 'setup')).toBe(true);
			const page2 = await http().get('/v1/groups').query({ pageSize: 1, page: 2 }).set(as(staff)).expect(200);
			expect(page2.body).toMatchObject({ total: 3, page: 2, pageSize: 1 });
			expect(page2.body.items).toHaveLength(1);
		});
	});

	describe('field officers', () => {
		it('see only the groups that name them', async () => {
			await addGroup('Abishyizehamwe', 'AB01', (await village('Gisagara', 'Kansi')).village.id, DEMO.fieldOfficer);
			const list = await http().get('/v1/groups').set(as(officer)).expect(200);
			expect(list.body.items.map((g: { name: string }) => g.name).sort()).toEqual(['Abishyizehamwe', 'Imbere Heza', 'Twisungane']);
			const imena = (await http().get('/v1/groups').query({ q: 'imena' }).set(as(staff)).expect(200)).body.items[0];
			const outside = await http().get(`/v1/groups/${imena.id}`).set(as(officer));
			expect([outside.status, outside.body.code]).toEqual([403, 'outside_portfolio']);
		});

		it('cannot hand a group to someone else', async () => {
			const res = await http()
				.post('/v1/groups/field-officer')
				.set(as(officer))
				.send({ groupIds: [DEMO.groupId], fieldOfficerUserId: null });
			expect(res.status).toBe(403);
		});
	});

	describe('handing groups to a field officer', () => {
		it('moves several groups at once; the old officer loses them and the new one gains them', async () => {
			const { village: v } = await village('Gisagara', 'Musha');
			const ids = [await addGroup('Dukorere Hamwe', 'DH01', v.id), await addGroup('Dufatanye', 'DF01', v.id)];
			const to = (fieldOfficerUserId: string | null) =>
				http().post('/v1/groups/field-officer').set(as(admin)).send({ groupIds: ids, fieldOfficerUserId });

			expect((await to(DEMO.fieldOfficer).expect(201)).body).toEqual({ changed: 2 });
			for (const id of ids) await http().get(`/v1/groups/${id}`).set(as(officer)).expect(200);
			const mine = await http().get('/v1/groups').query({ fieldOfficerId: DEMO.fieldOfficer }).set(as(staff)).expect(200);
			expect(mine.body.items.map((g: { name: string }) => g.name)).toEqual(expect.arrayContaining(['Dukorere Hamwe', 'Dufatanye']));
			// Already theirs: nothing to change.
			expect((await to(DEMO.fieldOfficer).expect(201)).body).toEqual({ changed: 0 });

			expect((await to(null).expect(201)).body).toEqual({ changed: 2 });
			for (const id of ids) await http().get(`/v1/groups/${id}`).set(as(officer)).expect(403);
		});

		it('is for administrators only (FG §3), and only to an active field officer', async () => {
			const body = { groupIds: [DEMO.groupId], fieldOfficerUserId: DEMO.fieldOfficer };
			await http().post('/v1/groups/field-officer').set(as(staff)).send(body).expect(403);
			await http().post('/v1/groups/field-officer').set(as(officer)).send(body).expect(403);
			await http().post('/v1/groups/field-officer').set(as(champion)).send(body).expect(403);
			const wrong = await http()
				.post('/v1/groups/field-officer')
				.set(as(admin))
				.send({ ...body, fieldOfficerUserId: DEMO.champion });
			expect([wrong.status, wrong.body.code]).toEqual([400, 'invalid_field_officer']);
			const unknown = await http()
				.post('/v1/groups/field-officer')
				.set(as(admin))
				.send({ ...body, groupIds: [OTHER.groupId] });
			expect([unknown.status, unknown.body.code]).toEqual([400, 'unknown_group']);
		});
	});

	it("keeps each tenant's groups and places to itself", async () => {
		const other = await http().get('/v1/groups').set(as(otherStaff)).expect(200);
		expect(other.body.items.every((g: { id: string }) => g.id !== DEMO.groupId)).toBe(true);
		await http().get(`/v1/groups/${DEMO.groupId}`).set(as(otherStaff)).expect(404);
		const gisagara = pick(await children(undefined, 2), 'Gisagara');
		const theirs = (await http().get('/v1/admin-areas').query({ parentId: gisagara.id }).set(as(otherStaff)).expect(200)).body.areas;
		expect(theirs).toEqual([]);
	});
});
