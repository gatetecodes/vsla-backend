/**
 * The platform console end to end (decisions, 17 Dec 2026): only platform operators, from the PLATFORM tenant, list,
 * create and configure tenants and open them as administrator; what they do inside a tenant is marked in its audit log.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensurePlatformTenant } from '../src/database/platform-tenant.js';
import { DEMO } from '../src/database/seed.js';
import { OTHER, OWNER, startApp, type TestApp } from './support.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe.skipIf(!OWNER)('platform (e2e)', () => {
	let t: TestApp;
	let operator: string;
	let platformId: string;
	const operatorId = uuidv7();
	const http = () => request(t.app.getHttpServer());
	const as = (token: string) => ({ Authorization: `Bearer ${token}` });

	beforeAll(async () => {
		t = await startApp('platform');
		platformId = await t.owner(async (c) => {
			const id = await ensurePlatformTenant(drizzle(c));
			await c.query(
				`insert into users (id, tenant_id, name, role, email) values ($1, $2, 'Platform operator', 'platform_admin', 'op@platform.test')`,
				[operatorId, id],
			);
			return id;
		});
		operator = await t.tokens.sign({ userId: operatorId, tenantId: platformId, role: 'platform_admin' });
	}, 90_000);

	afterAll(async () => t?.close());

	it('is for platform operators in the PLATFORM tenant only', async () => {
		const admin = await t.tokens.sign({ userId: DEMO.admin, tenantId: DEMO.tenantId, role: 'admin' });
		await http().get('/v1/platform/tenants').set(as(admin)).expect(403);
		// The role alone, in another tenant, is not enough.
		const stray = await t.tokens.sign({ userId: DEMO.admin, tenantId: DEMO.tenantId, role: 'platform_admin' });
		await http().get('/v1/platform/tenants').set(as(stray)).expect(403);
		// A tenant admin cannot make an operator.
		const res = await http().post('/v1/users').set(as(admin)).send({ name: 'Sneaky', role: 'platform_admin', email: 's@rdi.test' });
		expect(res.status).toBe(403);
	});

	it('lists every tenant but its own, with how many groups and users each has', async () => {
		const res = await http().get('/v1/platform/tenants').set(as(operator)).expect(200);
		const codes = res.body.tenants.map((x: { code: string }) => x.code).sort();
		expect(codes).toEqual(['OTHER', 'RDI']);
		expect(res.body.tenants.find((x: { code: string }) => x.code === 'RDI')).toMatchObject({ groups: 1, users: 3 });
	});

	it("creates a tenant with its country's locations, and refuses a code in use", async () => {
		const res = await http()
			.post('/v1/platform/tenants')
			.set(as(operator))
			.send({ code: 'acme', name: 'Acme Savings', country: 'rw' })
			.expect(201);
		expect(res.body).toMatchObject({ code: 'ACME' });
		expect(res.body.areasLoaded).toBeGreaterThan(17_000);
		for (const code of ['ACME', 'PLATFORM', 'RDI']) {
			const again = await http().post('/v1/platform/tenants').set(as(operator)).send({ code, name: 'Copy', country: 'RW' });
			expect([again.status, again.body.code]).toEqual([409, 'tenant_code_taken']);
		}
	});

	it('changes a tenant’s name, branding and security settings', async () => {
		const acme = (await http().get('/v1/platform/tenants').set(as(operator)).expect(200)).body.tenants.find(
			(x: { code: string }) => x.code === 'ACME',
		);
		const res = await http()
			.patch(`/v1/platform/tenants/${acme.id}`)
			.set(as(operator))
			.send({ displayName: 'Acme', dashboardTitle: 'Programme overview', logoOnDarkUrl: PNG, autoLockMinutes: 10 })
			.expect(200);
		expect(res.body).toMatchObject({
			branding: { displayName: 'Acme', dashboardTitle: 'Programme overview', logoOnDarkUrl: PNG },
			security: { autoLockMinutes: 10, offlineGraceDays: 30 },
		});
		const cleared = await http()
			.patch(`/v1/platform/tenants/${acme.id}`)
			.set(as(operator))
			.send({ dashboardTitle: '', logoOnDarkUrl: null })
			.expect(200);
		expect(cleared.body.branding).toEqual({ displayName: 'Acme' });
		await http()
			.patch(`/v1/platform/tenants/${acme.id}`)
			.set(as(operator))
			.send({ logoOnDarkUrl: 'https://example.com/x.png' })
			.expect(400);
	});

	it('opens a tenant as its administrator, and the tenant’s audit log marks what the operator did', async () => {
		const open = await http().post(`/v1/platform/tenants/${DEMO.tenantId}/session`).set(as(operator)).expect(200);
		const inside = open.body.accessToken as string;
		const me = await http().get('/v1/me').set(as(inside)).expect(200);
		expect(me.body).toMatchObject({
			platform: true,
			user: { id: operatorId, name: 'Platform operator', role: 'admin' },
			tenant: { code: 'RDI' },
		});
		const created = await http()
			.post('/v1/users')
			.set(as(inside))
			.send({ name: 'Added by the platform', role: 'programme_staff', email: 'platform-made@rdi.test' })
			.expect(201);
		// The operator is not one of the tenant's users.
		const list = (await http().get('/v1/users').set(as(inside)).expect(200)).body.users;
		expect(list.some((u: { id: string }) => u.id === operatorId)).toBe(false);
		const marked = await t.owner(
			async (c) =>
				(
					await c.query(`select action, via_platform from audit_events where tenant_id = $1 and actor_user_id = $2 order by seq`, [
						DEMO.tenantId,
						operatorId,
					])
				).rows,
		);
		expect(marked).toEqual([
			{ action: 'platform.open', via_platform: true },
			{ action: 'user.create', via_platform: true },
		]);
		expect(created.body.id).toBeDefined();
	});

	it('does not open its own tenant, and other tenants stay apart', async () => {
		const own = await http().post(`/v1/platform/tenants/${platformId}/session`).set(as(operator));
		expect([own.status, own.body.code]).toEqual([400, 'platform_tenant']);
		const open = await http().post(`/v1/platform/tenants/${OTHER.tenantId}/session`).set(as(operator)).expect(200);
		const groups = (await http().get('/v1/groups').set(as(open.body.accessToken)).expect(200)).body.items;
		expect(groups.every((g: { id: string }) => g.id !== DEMO.groupId)).toBe(true);
	});

	it('lets operators add fellow operators in the PLATFORM tenant', async () => {
		await http()
			.post('/v1/users')
			.set(as(operator))
			.send({ name: 'Second operator', role: 'platform_admin', email: 'two@platform.test' })
			.expect(201);
		const users = (await http().get('/v1/users').set(as(operator)).expect(200)).body.users;
		expect(users.map((u: { role: string }) => u.role)).toEqual(['platform_admin', 'platform_admin']);
	});
});
