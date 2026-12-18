/**
 * Identity end to end: staff create users and hand out codes, a phone activates with a device key, tokens come only
 * from assertions signed with that key, revocation takes effect at once, and portal staff sign in with TOTP.
 *   TEST_OWNER_URL=postgres://postgres@localhost:5432/postgres REDIS_URL=redis://localhost:6379 pnpm test:e2e
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { RULES_VERSION } from '@vsla/rules';
import { SignJWT } from 'jose';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/common/auth/totp.js';
import { DEMO } from '../src/database/seed.js';
import { TOKEN_AUDIENCE } from '../src/modules/identity/session.service.js';
import { OTHER, OWNER, startApp, type TestApp } from './support.js';

interface DeviceKey {
	privateKey: KeyObject;
	publicKey: string;
}
const newDeviceKey = (): DeviceKey => {
	const { privateKey, publicKey } = generateKeyPairSync('ed25519');
	return { privateKey, publicKey: String(publicKey.export({ format: 'jwk' }).x) };
};

describe.skipIf(!OWNER)('identity (e2e)', () => {
	let t: TestApp;
	let admin: string;
	let staff: string;
	let officer: string;
	const http = () => request(t.app.getHttpServer());
	const as = (token: string) => ({ Authorization: `Bearer ${token}` });

	const assertion = (k: DeviceKey, deviceId: string, userId: string, opts: { lifetime?: number; tenantId?: string } = {}) => {
		const now = Math.floor(Date.now() / 1000);
		return new SignJWT({ tid: opts.tenantId ?? DEMO.tenantId })
			.setProtectedHeader({ alg: 'EdDSA', kid: deviceId })
			.setIssuer(deviceId)
			.setSubject(userId)
			.setAudience(TOKEN_AUDIENCE)
			.setIssuedAt(now)
			.setExpirationTime(now + (opts.lifetime ?? 120))
			.setJti(uuidv7())
			.sign(k.privateKey);
	};

	const createChampion = async (by: string, phone: string, groupId = DEMO.groupId) => {
		const res = await http().post('/v1/users').set(as(by)).send({ name: 'Uwase Diane', role: 'champion', phone, groupId }).expect(201);
		return res.body.id as string;
	};
	const deviceCode = async (by: string, userId: string) =>
		(await http().post(`/v1/users/${userId}/codes`).set(as(by)).send({ purpose: 'device' }).expect(200)).body.code as string;
	const activate = (phone: string, code: string, key: DeviceKey, installId = uuidv7()) =>
		http().post('/v1/auth/activate').send({ phone, code, installId, publicKey: key.publicKey, appVersion: '0.1.0', label: 'Tecno Spark' });

	beforeAll(async () => {
		t = await startApp('identity');
		admin = await t.tokens.sign({ userId: DEMO.admin, tenantId: DEMO.tenantId, role: 'admin' });
		staff = await t.tokens.sign({ userId: DEMO.programmeStaff, tenantId: DEMO.tenantId, role: 'programme_staff' });
		officer = await t.tokens.sign({ userId: DEMO.fieldOfficer, tenantId: DEMO.tenantId, role: 'field_officer' });
	}, 60_000);

	afterAll(async () => t?.close());

	describe('phone activation and device tokens', () => {
		let userId: string;
		let deviceId: string;
		let accessToken: string;
		const key = newDeviceKey();

		it('activates a phone with the code, however the number is written, and returns the tenant profile and groups', async () => {
			userId = await createChampion(admin, '0788 123 456');
			const issued = await http().post(`/v1/users/${userId}/codes`).set(as(admin)).send({ purpose: 'device' }).expect(200);
			expect(issued.body).toMatchObject({ purpose: 'device', sentTo: '+250 788 123 456' });
			const code = issued.body.code as string;
			expect(code).toMatch(/^\d{6}$/);
			const res = await activate('+250788123456', code, key).expect(200);
			expect(res.body).toMatchObject({
				user: { id: userId, name: 'Uwase Diane', role: 'champion' },
				tenant: { code: 'RDI', branding: { displayName: expect.any(String) }, security: { offlineGraceDays: 30, autoLockMinutes: 5 } },
				groups: [{ id: DEMO.groupId, name: 'Twisungane' }],
				expiresIn: 900,
			});
			deviceId = res.body.deviceId;
			accessToken = res.body.accessToken;
			const me = await http().get('/v1/me').set(as(accessToken)).expect(200);
			expect(me.body.groupIds).toEqual([DEMO.groupId]);
		});

		it('refuses a used code', async () => {
			// The code was consumed above; a fresh key and install cannot reuse it.
			const code = await deviceCode(admin, userId);
			await activate('0788123456', code, newDeviceKey()).expect(200);
			const again = await activate('0788123456', code, newDeviceKey()).expect(400);
			expect(again.body.code).toBe('invalid_code');
		});

		it('kills a code after five wrong tries, even if the right one follows', async () => {
			const id = await createChampion(admin, '0722 000 111');
			const code = await deviceCode(admin, id);
			const wrong = code === '000000' ? '111111' : '000000';
			for (let i = 0; i < 4; i++) expect((await activate('0722000111', wrong, newDeviceKey()).expect(400)).body.code).toBe('invalid_code');
			expect((await activate('0722000111', wrong, newDeviceKey()).expect(400)).body.code).toBe('too_many_attempts');
			expect((await activate('0722000111', code, newDeviceKey()).expect(400)).body.code).toBe('too_many_attempts');
		});

		it('mints a new token from a signed assertion, once per assertion', async () => {
			const a = await assertion(key, deviceId, userId);
			const res = await http().post('/v1/auth/token').send({ assertion: a }).expect(200);
			expect(res.body.expiresIn).toBe(900);
			await http().get('/v1/me').set(as(res.body.accessToken)).expect(200);
			expect((await http().post('/v1/auth/token').send({ assertion: a }).expect(401)).body.code).toBe('invalid_assertion');
		});

		it('refuses assertions signed with another key, for another user or tenant, or living too long', async () => {
			const bad = [
				await assertion(newDeviceKey(), deviceId, userId),
				await assertion(key, deviceId, DEMO.champion),
				await assertion(key, deviceId, userId, { tenantId: OTHER.tenantId }),
				await assertion(key, deviceId, userId, { lifetime: 3600 }),
			];
			for (const a of bad) await http().post('/v1/auth/token').send({ assertion: a }).expect(401);
			await http().post('/v1/auth/token').send({ assertion: 'not.a.jwt' }).expect(401);
		});

		it('lets a device push only as itself', async () => {
			const res = await http()
				.post('/v1/sync/push')
				.set(as(accessToken))
				.send({
					deviceId: uuidv7(),
					appVersion: '0.1.0',
					rulesVersion: RULES_VERSION,
					records: [{ id: uuidv7(), kind: 'attendance', deviceTime: new Date().toISOString(), payload: {} }],
				})
				.expect(403);
			expect(res.body.code).toBe('device_mismatch');
		});

		it('signs a device out at once: current tokens and new assertions are refused', async () => {
			// The champion's field officer sees the phone (support) but cannot sign it out: that is the administrator's (FG §3).
			const list = await http().get('/v1/devices').query({ userId }).set(as(officer)).expect(200);
			expect(list.body.devices.find((d: { id: string }) => d.id === deviceId)).toMatchObject({ status: 'active', label: 'Tecno Spark' });
			await http().post(`/v1/devices/${deviceId}/revoke`).set(as(officer)).expect(403);
			await http().post(`/v1/devices/${deviceId}/revoke`).set(as(admin)).expect(204);
			expect((await http().get('/v1/me').set(as(accessToken)).expect(401)).body.code).toBe('device_revoked');
			const a = await assertion(key, deviceId, userId);
			expect((await http().post('/v1/auth/token').send({ assertion: a }).expect(401)).body.code).toBe('device_revoked');
		});
	});

	describe('who manages whom', () => {
		it('leaves accounts and codes to administrators (FG §3)', async () => {
			const champion = { name: 'Not allowed', role: 'champion', phone: '0733 111 222', groupId: DEMO.groupId };
			// Until the administrator grants it in Who does what (permissions e2e).
			for (const by of [staff, officer]) {
				const res = await http().post('/v1/users').set(as(by)).send(champion).expect(403);
				expect(res.body.code).toBe('not_permitted');
				await http().post(`/v1/users/${DEMO.champion}/codes`).set(as(by)).send({ purpose: 'device' }).expect(403);
			}
			await http().post('/v1/users').set(as(admin)).send(champion).expect(201);
		});

		it('validates the user and keeps personal data out of the list', async () => {
			await http().post('/v1/users').set(as(admin)).send({ name: 'No phone', role: 'champion', groupId: DEMO.groupId }).expect(400);
			// A field officer's groups are set on each group, never from the user form.
			await http()
				.post('/v1/users')
				.set(as(admin))
				.send({ name: 'Officer with groups', role: 'field_officer', phone: '0733 222 333', groupId: DEMO.groupId })
				.expect(400);
			await http().get('/v1/users').set(as(staff)).expect(403);
			const list = await http().get('/v1/users').set(as(admin)).expect(200);
			const diane = list.body.users.find((u: { name: string }) => u.name === 'Uwase Diane');
			// Administrators see the full number (they help people sign in); everyone else only its start and last four digits.
			expect(diane).toMatchObject({
				hasPhone: true,
				phone: '+250 788 123 456',
				phoneHint: '078 *** 3456',
				role: 'champion',
				groupIds: [DEMO.groupId],
			});
			// The field officer's portfolio is read from the groups that name them.
			const patrick = list.body.users.find((u: { id: string }) => u.id === DEMO.fieldOfficer);
			expect(patrick.groups).toEqual([{ id: DEMO.groupId, name: 'Twisungane' }]);
			const officerView = await http().get('/v1/users').set(as(officer)).expect(200);
			expect(officerView.body.users.find((u: { name: string }) => u.name === 'Uwase Diane')).toMatchObject({
				phone: null,
				phoneHint: '078 *** 3456',
			});
			expect(JSON.stringify(officerView.body)).not.toContain('788 123 456');
			const champion = await t.tokens.sign({ userId: DEMO.champion, tenantId: DEMO.tenantId, role: 'champion' });
			await http().get('/v1/users').set(as(champion)).expect(403);
		});
	});

	describe('portal sign-in', () => {
		const email = 'Alice.Officer@RDI.test';
		const password = 'a long enough passphrase';
		let secret: string;
		let step: number;

		it('sets a password with the code, then enrols the authenticator', async () => {
			const created = await http()
				.post('/v1/users')
				.set(as(admin))
				.send({ name: 'Alice Officer', role: 'field_officer', email })
				.expect(201);
			const code = (await http().post(`/v1/users/${created.body.id}/codes`).set(as(admin)).send({ purpose: 'portal' }).expect(200)).body
				.code;
			expect(code).toMatch(/^\d{8}$/);
			const setup = await http()
				.post('/v1/auth/setup')
				.send({ tenantCode: 'rdi', email: 'alice.officer@rdi.test', code, password })
				.expect(200);
			expect(setup.body).toMatchObject({ status: 'totp_enrolment', otpauthUri: expect.stringContaining('otpauth://totp/') });
			secret = setup.body.secret;
			step = currentStep();
			const done = await http()
				.post('/v1/auth/totp/confirm')
				.send({ enrolToken: setup.body.enrolToken, totp: totpAt(secret, step) })
				.expect(200);
			expect(done.body).toMatchObject({ status: 'ok', user: { name: 'Alice Officer', role: 'field_officer' }, expiresIn: 28_800 });
			await http().get('/v1/users').set(as(done.body.accessToken)).expect(200);
		});

		it('refuses the enrolment token anywhere else', async () => {
			const enrol = await t.tokens.signEnrol({ userId: DEMO.programmeStaff, tenantId: DEMO.tenantId, role: 'programme_staff' });
			await http().get('/v1/me').set(as(enrol)).expect(401);
		});

		it('asks for the authenticator code after the password, and refuses a code used before', async () => {
			expect((await http().post('/v1/auth/login').send({ tenantCode: 'RDI', email, password }).expect(200)).body).toEqual({
				status: 'totp_required',
			});
			const reused = await http()
				.post('/v1/auth/login')
				.send({ tenantCode: 'RDI', email, password, totp: totpAt(secret, step) })
				.expect(401);
			expect(reused.body.code).toBe('invalid_totp');
			const ok = await http()
				.post('/v1/auth/login')
				.send({ tenantCode: 'RDI', email, password, totp: totpAt(secret, step + 1) })
				.expect(200);
			expect(ok.body.status).toBe('ok');
		});

		it('refuses a wrong password and keeps the attempt in the audit log', async () => {
			const res = await http().post('/v1/auth/login').send({ tenantCode: 'RDI', email, password: 'wrong password!!' }).expect(401);
			expect(res.body.code).toBe('invalid_credentials');
			await http().post('/v1/auth/login').send({ tenantCode: 'RDI', email: 'nobody@rdi.test', password }).expect(401);
			const failed = await t.owner(async (c) => {
				await c.query(`select set_config('app.tenant_id', $1, false)`, [DEMO.tenantId]);
				return (await c.query(`select count(*)::int as n from audit_events where action = 'auth.login_failed'`)).rows[0].n;
			});
			expect(failed).toBe(1);
		});
	});
});
