/**
 * Who does what (decisions, 17 Dec 2026): tenant administrators grant permissions inside the platform's limits, which sit
 * inside the catalogue. FG §3 applies until they change it; a permission never widens scope (a field officer acts on
 * their own groups' champions only); narrowing a limit takes the permission away at once.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensurePlatformTenant } from '../src/database/platform-tenant.js';
import { DEMO } from '../src/database/seed.js';
import { OWNER, startApp, type TestApp } from './support.js';

type Row = { key: string; limit: string[]; granted: string[] };

describe.skipIf(!OWNER)('permissions (e2e)', () => {
	let t: TestApp;
	let admin: string;
	let staff: string;
	let officer: string;
	let operator: string;
	let elsewhere: string;
	const http = () => request(t.app.getHttpServer());
	const as = (token: string) => ({ Authorization: `Bearer ${token}` });
	const row = (body: { permissions: Row[] }, key: string) => body.permissions.find((p) => p.key === key);
	const mine = async (token: string) => (await http().get('/v1/me').set(as(token)).expect(200)).body.permissions;
	const grant = (grants: Record<string, string[]>) => http().put('/v1/permissions').set(as(admin)).send({ grants });
	const champion = (groupId: string) => ({
		name: `Champion ${uuidv7().slice(-4)}`,
		role: 'champion',
		phone: `0733 ${String(Date.now()).slice(-6)}`,
		groupId,
	});

	beforeAll(async () => {
		t = await startApp('permissions');
		admin = await t.tokens.sign({ userId: DEMO.admin, tenantId: DEMO.tenantId, role: 'admin' });
		staff = await t.tokens.sign({ userId: DEMO.programmeStaff, tenantId: DEMO.tenantId, role: 'programme_staff' });
		officer = await t.tokens.sign({ userId: DEMO.fieldOfficer, tenantId: DEMO.tenantId, role: 'field_officer' });
		const operatorId = uuidv7();
		const platformId = await t.owner(async (c) => {
			const id = await ensurePlatformTenant(drizzle(c));
			await c.query(
				`insert into users (id, tenant_id, name, role, email) values ($1, $2, 'Operator', 'platform_admin', 'op@platform.test')`,
				[operatorId, id],
			);
			return id;
		});
		operator = await t.tokens.sign({ userId: operatorId, tenantId: platformId, role: 'platform_admin' });
		// A group in another field officer's hands (none), as sync would leave it.
		elsewhere = uuidv7();
		await t.owner((c) =>
			c.query(
				`insert into groups (id, tenant_id, code, name, meeting_frequency, meeting_day, meeting_time) values ($1, $2, 'EL01', 'Elsewhere', 'weekly', 2, '09:30')`,
				[elsewhere, DEMO.tenantId],
			),
		);
	}, 90_000);

	afterAll(async () => t?.close());

	it('follows FG §3 until the administrator changes it', async () => {
		const res = await http().get('/v1/permissions').set(as(admin)).expect(200);
		expect(res.body.roles).toEqual(['programme_staff', 'field_officer']);
		expect(row(res.body, 'users.view')).toMatchObject({ granted: ['field_officer'], limit: ['programme_staff', 'field_officer'] });
		expect(row(res.body, 'users.add')).toMatchObject({ granted: [], limit: ['field_officer'] });
		expect(await mine(admin)).toEqual(['users.view', 'users.add', 'codes.issue', 'devices.revoke', 'groups.assign_officer']);
		expect(await mine(officer)).toEqual(['users.view']);
		expect(await mine(staff)).toEqual([]);
		// Only administrators see or change who does what.
		await http().get('/v1/permissions').set(as(staff)).expect(403);
		await http()
			.put('/v1/permissions')
			.set(as(officer))
			.send({ grants: { 'users.add': ['field_officer'] } })
			.expect(403);
		expect((await http().get('/v1/users').set(as(staff)).expect(403)).body.code).toBe('not_permitted');
	});

	it('lets field officers add and support their own groups’ champions once granted, and no one else', async () => {
		expect((await http().post('/v1/users').set(as(officer)).send(champion(DEMO.groupId)).expect(403)).body.code).toBe('not_permitted');
		await grant({ 'users.add': ['field_officer'], 'codes.issue': ['field_officer'], 'devices.revoke': ['field_officer'] }).expect(200);
		expect(await mine(officer)).toEqual(['users.view', 'users.add', 'codes.issue', 'devices.revoke']);

		const created = await http().post('/v1/users').set(as(officer)).send(champion(DEMO.groupId)).expect(201);
		const code = await http().post(`/v1/users/${created.body.id}/codes`).set(as(officer)).send({ purpose: 'device' }).expect(200);
		expect(code.body.code).toMatch(/^\d{6}$/);

		// Scope does not widen: not another group, not staff, not a field officer.
		expect((await http().post('/v1/users').set(as(officer)).send(champion(elsewhere)).expect(403)).body.code).toBe('outside_portfolio');
		const fieldOfficer = { name: 'Another officer', role: 'field_officer', phone: '0733 999 111' };
		expect((await http().post('/v1/users').set(as(officer)).send(fieldOfficer).expect(403)).body.code).toBe('role_not_allowed');
		const issued = await http().post(`/v1/users/${DEMO.programmeStaff}/codes`).set(as(officer)).send({ purpose: 'portal' }).expect(403);
		expect(issued.body.code).toBe('role_not_allowed');
		const outsider = await http().post('/v1/users').set(as(admin)).send(champion(elsewhere)).expect(201);
		const far = await http().post(`/v1/users/${outsider.body.id}/codes`).set(as(officer)).send({ purpose: 'device' }).expect(403);
		expect(far.body.code).toBe('outside_portfolio');

		const audit = await t.owner((c) => c.query(`select actor_user_id from audit_events where action = 'permissions.grants'`));
		expect(audit.rows).toEqual([{ actor_user_id: DEMO.admin }]);
	});

	it('lets programme staff hand groups to a field officer once granted', async () => {
		const body = { groupIds: [elsewhere], fieldOfficerUserId: DEMO.fieldOfficer };
		expect((await http().post('/v1/groups/field-officer').set(as(staff)).send(body).expect(403)).body.code).toBe('not_permitted');
		await grant({ 'groups.assign_officer': ['programme_staff'], 'users.view': ['programme_staff', 'field_officer'] }).expect(200);
		await http().post('/v1/groups/field-officer').set(as(staff)).send(body).expect(201);
		await http().get('/v1/users').set(as(staff)).expect(200);
	});

	it('grants nothing outside the catalogue', async () => {
		const res = await grant({ 'users.add': ['programme_staff'] }).expect(400);
		expect(res.body.code).toBe('outside_limits');
		// Champions and members are not grantable at all.
		await grant({ 'users.view': ['champion'] }).expect(400);
	});

	it('lets the platform narrow what a tenant may grant, taking it away at once', async () => {
		await http().put(`/v1/platform/tenants/${DEMO.tenantId}/permissions`).set(as(admin)).send({ limits: {} }).expect(403);
		const never = await http()
			.put(`/v1/platform/tenants/${DEMO.tenantId}/permissions`)
			.set(as(operator))
			.send({ limits: { 'codes.issue': ['programme_staff'] } })
			.expect(400);
		expect(never.body.code).toBe('not_eligible');

		await http().patch(`/v1/platform/tenants/${DEMO.tenantId}`).set(as(operator)).send({ displayName: 'RDI Rwanda' }).expect(200);
		const res = await http()
			.put(`/v1/platform/tenants/${DEMO.tenantId}/permissions`)
			.set(as(operator))
			.send({ limits: { 'users.add': [] } })
			.expect(200);
		expect(row(res.body, 'users.add')).toMatchObject({ limit: [], granted: [] });
		expect(row(res.body, 'codes.issue')).toMatchObject({ granted: ['field_officer'] });
		expect((await http().post('/v1/users').set(as(officer)).send(champion(DEMO.groupId)).expect(403)).body.code).toBe('not_permitted');
		expect((await grant({ 'users.add': ['field_officer'] }).expect(400)).body.code).toBe('outside_limits');

		const seen = await http().get(`/v1/platform/tenants/${DEMO.tenantId}/permissions`).set(as(operator)).expect(200);
		expect(row(seen.body, 'users.add')).toMatchObject({ limit: [] });
		const audit = await t.owner((c) => c.query(`select via_platform from audit_events where action = 'permissions.limits'`));
		expect(audit.rows).toEqual([{ via_platform: true }]);
		// Branding set beside it is untouched.
		const name = await t.owner((c) =>
			c.query(`select settings->'branding'->>'displayName' as n from tenants where id = $1`, [DEMO.tenantId]),
		);
		expect(name.rows[0].n).toBe('RDI Rwanda');
	});

	it('leaves a field officer their own phones when users.view is taken away', async () => {
		await grant({ 'users.view': [] }).expect(200);
		expect((await http().get('/v1/users').set(as(officer)).expect(403)).body.code).toBe('not_permitted');
		await http().get('/v1/devices').query({ userId: DEMO.fieldOfficer }).set(as(officer)).expect(200);
		await http().get('/v1/devices').query({ userId: DEMO.champion }).set(as(officer)).expect(403);
	});
});
