/**
 * Groups end to end: the registry staff manage in the portal (list with filters, create, read, change), the location
 * lookups behind its forms, and the scope rules (field officers see and change only their own groups; tenants are apart).
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO } from '../src/database/seed.js';
import { OTHER, OWNER, startApp, type TestApp } from './support.js';

type Area = { id: string; level: number; name: string; parentId: string | null };

describe.skipIf(!OWNER)('groups (e2e)', () => {
	let t: TestApp;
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
	const group = (over: Record<string, unknown>) => ({ meetingFrequency: 'weekly', meetingDay: 2, meetingTime: '09:30', ...over });

	beforeAll(async () => {
		t = await startApp('groups');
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

	describe('creating', () => {
		it('registers a group in setup, with a code made from its name', async () => {
			const { village: v } = await village('Huye', 'Tumba');
			const res = await http()
				.post('/v1/groups')
				.set(as(staff))
				.send(group({ name: 'Imbere Heza', adminAreaId: v.id, fieldOfficerUserId: DEMO.fieldOfficer }))
				.expect(201);
			expect(res.body.code).toBe('IM01');
			const again = await http()
				.post('/v1/groups')
				.set(as(staff))
				.send(group({ name: 'Imena', adminAreaId: v.id }))
				.expect(201);
			expect(again.body.code).toBe('IM02');
			const got = await http().get(`/v1/groups/${res.body.id}`).set(as(staff)).expect(200);
			expect(got.body).toMatchObject({ status: 'setup', fieldOfficer: { id: DEMO.fieldOfficer }, meeting: { day: 2, time: '09:30' } });
			expect(got.body.area.map((a: Area) => a.name).slice(0, 3)).toEqual(['Southern Province', 'Huye', 'Tumba']);
		});

		it('refuses a code already in use, a place above village level and a champion as field officer', async () => {
			const { village: v } = await village('Gisagara', 'Save');
			const taken = await http()
				.post('/v1/groups')
				.set(as(staff))
				.send(group({ name: 'Copy', code: 'tw01', adminAreaId: v.id }));
			expect([taken.status, taken.body.code]).toEqual([409, 'code_taken']);
			const cell = v.parentId as string;
			const high = await http()
				.post('/v1/groups')
				.set(as(staff))
				.send(group({ name: 'Too high', adminAreaId: cell }));
			expect([high.status, high.body.code]).toEqual([400, 'area_not_lowest_level']);
			const wrong = await http()
				.post('/v1/groups')
				.set(as(staff))
				.send(group({ name: 'Wrong officer', adminAreaId: v.id, fieldOfficerUserId: DEMO.champion }));
			expect([wrong.status, wrong.body.code]).toEqual([400, 'invalid_field_officer']);
		});

		it('is for staff, not champions', async () => {
			const { village: v } = await village('Gisagara', 'Save');
			await http()
				.post('/v1/groups')
				.set(as(champion))
				.send(group({ name: 'Mine', adminAreaId: v.id }))
				.expect(403);
		});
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
		it('own the groups they create and see only their portfolio', async () => {
			const { village: v } = await village('Gisagara', 'Kansi');
			const res = await http()
				.post('/v1/groups')
				.set(as(officer))
				.send(group({ name: 'Abishyizehamwe', adminAreaId: v.id, fieldOfficerUserId: null }))
				.expect(201);
			const got = await http().get(`/v1/groups/${res.body.id}`).set(as(officer)).expect(200);
			expect(got.body.fieldOfficer).toMatchObject({ id: DEMO.fieldOfficer });

			const list = await http().get('/v1/groups').set(as(officer)).expect(200);
			expect(list.body.items.map((g: { name: string }) => g.name).sort()).toEqual(['Abishyizehamwe', 'Imbere Heza', 'Twisungane']);
			const imena = (await http().get('/v1/groups').query({ q: 'imena' }).set(as(staff)).expect(200)).body.items[0];
			const outside = await http().get(`/v1/groups/${imena.id}`).set(as(officer));
			expect([outside.status, outside.body.code]).toEqual([403, 'outside_portfolio']);
		});

		it('cannot hand a group to someone else', async () => {
			const res = await http().patch(`/v1/groups/${DEMO.groupId}`).set(as(officer)).send({ fieldOfficerUserId: null });
			expect(res.status).toBe(403);
		});
	});

	describe('changing', () => {
		it('renames a group and keeps its people', async () => {
			const tw = (await http().get(`/v1/groups/${DEMO.groupId}`).set(as(staff)).expect(200)).body;
			const renamed = await http().patch(`/v1/groups/${DEMO.groupId}`).set(as(staff)).send({ name: 'Twisungane B' }).expect(200);
			expect(renamed.body).toMatchObject({
				name: 'Twisungane B',
				champions: [{ id: DEMO.champion }],
				fieldOfficer: { id: DEMO.fieldOfficer },
			});
			await http().patch(`/v1/groups/${DEMO.groupId}`).set(as(staff)).send({ name: tw.name }).expect(200);
		});

		it('moves a group to another field officer, and the old one loses it', async () => {
			const created = await http()
				.post('/v1/groups')
				.set(as(staff))
				.send(
					group({
						name: 'Turwanyubukene',
						adminAreaId: (await village('Gisagara', 'Ndora')).village.id,
						fieldOfficerUserId: DEMO.fieldOfficer,
					}),
				)
				.expect(201);
			await http().get(`/v1/groups/${created.body.id}`).set(as(officer)).expect(200);
			await http().patch(`/v1/groups/${created.body.id}`).set(as(staff)).send({ fieldOfficerUserId: null }).expect(200);
			await http().get(`/v1/groups/${created.body.id}`).set(as(officer)).expect(403);
		});
	});

	describe('handing groups to a field officer', () => {
		it('moves several groups at once; the old officer loses them and the new one gains them', async () => {
			const { village: v } = await village('Gisagara', 'Musha');
			const ids: string[] = [];
			for (const name of ['Dukorere Hamwe', 'Dufatanye']) {
				ids.push(
					(
						await http()
							.post('/v1/groups')
							.set(as(staff))
							.send(group({ name, adminAreaId: v.id }))
							.expect(201)
					).body.id,
				);
			}
			const to = (fieldOfficerUserId: string | null) =>
				http().post('/v1/groups/field-officer').set(as(staff)).send({ groupIds: ids, fieldOfficerUserId });

			expect((await to(DEMO.fieldOfficer).expect(201)).body).toEqual({ changed: 2 });
			for (const id of ids) await http().get(`/v1/groups/${id}`).set(as(officer)).expect(200);
			const mine = await http().get('/v1/groups').query({ fieldOfficerId: DEMO.fieldOfficer }).set(as(staff)).expect(200);
			expect(mine.body.items.map((g: { name: string }) => g.name)).toEqual(expect.arrayContaining(['Dukorere Hamwe', 'Dufatanye']));
			// Already theirs: nothing to change.
			expect((await to(DEMO.fieldOfficer).expect(201)).body).toEqual({ changed: 0 });

			expect((await to(null).expect(201)).body).toEqual({ changed: 2 });
			for (const id of ids) await http().get(`/v1/groups/${id}`).set(as(officer)).expect(403);
		});

		it('is for admins and programme staff, and only to an active field officer', async () => {
			const body = { groupIds: [DEMO.groupId], fieldOfficerUserId: DEMO.fieldOfficer };
			await http().post('/v1/groups/field-officer').set(as(officer)).send(body).expect(403);
			const wrong = await http()
				.post('/v1/groups/field-officer')
				.set(as(staff))
				.send({ ...body, fieldOfficerUserId: DEMO.champion });
			expect([wrong.status, wrong.body.code]).toEqual([400, 'invalid_field_officer']);
			const unknown = await http()
				.post('/v1/groups/field-officer')
				.set(as(staff))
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
