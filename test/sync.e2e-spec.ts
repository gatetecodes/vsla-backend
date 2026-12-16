/**
 * Runs against a real PostgreSQL and Redis, because row-level security and the append-only grants are the point.
 *   TEST_OWNER_URL=postgres://postgres@localhost:5432/postgres REDIS_URL=redis://localhost:6379 pnpm test:e2e
 * The suite creates (and drops) its own database.
 */
import { type INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { postingsFor, RULES_VERSION } from '@vsla/rules';
import pg from 'pg';
import request from 'supertest';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TokenService } from '../src/common/auth/token.service.js';
import { runMigrations } from '../src/database/migrate.js';
import { ensureAppRole } from '../src/database/roles.js';
import { DEMO, seed } from '../src/database/seed.js';

const OWNER = process.env.TEST_OWNER_URL;
const DB_NAME = `vsla_e2e_${process.pid}`;
const APP_ROLE = 'vsla_api_test';
const APP_PASSWORD = 'e2e-app-role-password';
const OTHER = { tenantId: '0193b000-0000-7000-8000-000000000001', tenantCode: 'OTHER', groupId: '0193b000-0000-7000-8000-000000000010' };
const [jeanne, alice, eric] = DEMO.members.map(([id]) => id);

const withDb = (base: string, db: string) => {
	const u = new URL(base);
	u.pathname = `/${db}`;
	return u.toString();
};

describe.skipIf(!OWNER)('sync (e2e)', () => {
	let app: INestApplication;
	let ownerUrl: string;
	let champion: string;
	let otherTenant: string;
	const deviceId = uuidv7();
	const now = () => new Date().toISOString();

	const push = (token: string, records: unknown[]) =>
		request(app.getHttpServer())
			.post('/v1/sync/push')
			.set('Authorization', `Bearer ${token}`)
			.send({ deviceId, appVersion: '0.1.0', rulesVersion: RULES_VERSION, records });

	beforeAll(async () => {
		const admin = new pg.Client({ connectionString: OWNER });
		await admin.connect();
		await admin.query(`create database ${DB_NAME}`);
		await admin.end();
		ownerUrl = withDb(OWNER as string, DB_NAME);
		await runMigrations(ownerUrl);

		await ensureAppRole(ownerUrl, APP_PASSWORD, APP_ROLE);
		await seed(ownerUrl);
		await seed(ownerUrl, OTHER);

		const appUrl = new URL(ownerUrl);
		appUrl.username = APP_ROLE;
		appUrl.password = APP_PASSWORD;
		Object.assign(process.env, {
			DATABASE_URL: appUrl.toString(),
			JWT_SECRET: 'e2e-secret-e2e-secret-e2e-secret-0000',
			PII_KEY: Buffer.alloc(32, 7).toString('base64'),
			NODE_ENV: 'test',
		});

		const { AppModule } = await import('../src/app.module.js');
		const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
		app = moduleRef.createNestApplication();
		app.useGlobalPipes(new StandardSchemaValidationPipe());
		await app.init();

		const tokens = app.get(TokenService);
		champion = await tokens.sign({ userId: DEMO.champion, tenantId: DEMO.tenantId, role: 'champion', deviceId });
		otherTenant = await tokens.sign({ userId: '0193b000-0000-7000-8000-000000000022', tenantId: OTHER.tenantId, role: 'programme_staff' });
	}, 60_000);

	afterAll(async () => {
		await app?.close();
		if (!OWNER) return;
		const admin = new pg.Client({ connectionString: OWNER });
		await admin.connect();
		await admin.query(`drop database if exists ${DB_NAME} with (force)`);
		await admin.end();
	});

	const meetingId = uuidv7();
	const shareId = uuidv7();

	it('sets up the app role idempotently, inside vsla_app and unable to bypass row-level security', async () => {
		await ensureAppRole(ownerUrl, APP_PASSWORD, APP_ROLE);
		const owner = new pg.Client({ connectionString: ownerUrl });
		await owner.connect();
		const { rows } = await owner.query(
			`select r.rolcanlogin, r.rolbypassrls, r.rolsuper, pg_has_role(r.rolname, 'vsla_app', 'member') as in_app
			 from pg_roles r where r.rolname = $1`,
			[APP_ROLE],
		);
		await owner.end();
		expect(rows).toEqual([{ rolcanlogin: true, rolbypassrls: false, rolsuper: false, in_app: true }]);
		await expect(ensureAppRole(ownerUrl, 'short', APP_ROLE)).rejects.toThrow('at least 16');
	});

	it('accepts a meeting with shares, then treats a resend as a duplicate', async () => {
		const records = [
			{
				id: uuidv7(),
				kind: 'meeting_open',
				deviceTime: now(),
				payload: { meetingId, groupId: DEMO.groupId, cycleId: DEMO.cycleId, number: 22, heldOn: '2026-12-03' },
			},
			{ id: uuidv7(), kind: 'attendance', deviceTime: now(), payload: { meetingId, memberId: alice, status: 'present' } },
			{
				id: shareId,
				kind: 'ledger_entry',
				deviceTime: now(),
				payload: {
					groupId: DEMO.groupId,
					meetingId,
					event: { type: 'share_purchase', memberId: alice, shares: 40, shareValue: 1_000 },
					postings: postingsFor({ type: 'share_purchase', memberId: alice as string, shares: 40, shareValue: 1_000 }),
				},
			},
		];
		const first = await push(champion, records).expect(200);
		expect(first.body.results.map((r: { status: string }) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);
		expect(first.body.rulesVersionMismatch).toBe(false);

		const again = await push(champion, records).expect(200);
		expect(again.body.results.map((r: { status: string }) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
	});

	it('stores a loan above the limit but flags it (the cash has already moved)', async () => {
		const res = await push(champion, [
			{
				id: uuidv7(),
				kind: 'ledger_entry',
				deviceTime: now(),
				payload: {
					groupId: DEMO.groupId,
					meetingId,
					event: { type: 'loan_disbursement', memberId: alice, amount: 150_000 },
					loan: {
						loanId: uuidv7(),
						cycleId: DEMO.cycleId,
						constitutionVersion: 1,
						rateBps: 1_000,
						unit: 'per_loan',
						method: 'flat',
						termMonths: 3,
						decision: 'approved',
						loanMultiple: 3,
						disbursedOn: '2026-12-03',
					},
				},
			},
		]).expect(200);
		expect(res.body.results[0]).toMatchObject({ status: 'flagged', flags: ['over_limit'] });
	});

	it('flags device postings that differ from the shared rules', async () => {
		const res = await push(champion, [
			{
				id: uuidv7(),
				kind: 'ledger_entry',
				deviceTime: now(),
				payload: {
					groupId: DEMO.groupId,
					event: { type: 'share_purchase', memberId: eric, shares: 2, shareValue: 1_000 },
					postings: [
						{ account: 'asset.cash_box', debit: 3_000, credit: 0 },
						{ account: 'liability.member_savings', debit: 0, credit: 3_000, memberId: eric },
					],
				},
			},
		]).expect(200);
		expect(res.body.results[0].flags).toContain('rules_mismatch');
	});

	it('rejects a malformed record and keeps the rest', async () => {
		const res = await push(champion, [
			{
				id: uuidv7(),
				kind: 'ledger_entry',
				deviceTime: now(),
				payload: { groupId: DEMO.groupId, event: { type: 'share_purchase', memberId: jeanne, shares: 1.5, shareValue: 1_000 } },
			},
			{ id: uuidv7(), kind: 'attendance', deviceTime: now(), payload: { meetingId, memberId: jeanne, status: 'present' } },
		]).expect(200);
		expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['rejected', 'accepted']);
	});

	it('closes the meeting, flags the cash difference and queues receipts for opted-in members', async () => {
		const res = await push(champion, [
			{
				id: uuidv7(),
				kind: 'meeting_close',
				deviceTime: now(),
				payload: { meetingId, expectedCash: 980_000, countedCash: 979_500, summaryConfirmed: true },
			},
		]).expect(200);
		expect(res.body.results[0]).toMatchObject({ status: 'flagged', flags: ['cash_difference'] });
		const owner = new pg.Client({ connectionString: ownerUrl });
		await owner.connect();
		await owner.query(`select set_config('app.tenant_id', $1, false)`, [DEMO.tenantId]);
		const queued = await owner.query(`select count(*)::int as n from notifications where status = 'queued'`);
		await owner.end();
		// Members 1, 3 and 5 opted in to receipts in the seed; SMS stays switched off, so the worker will mark them dry_run.
		expect(queued.rows[0].n).toBe(3);
	});

	it('pulls changes after a cursor, in order', async () => {
		const res = await request(app.getHttpServer())
			.get('/v1/sync/pull?cursor=0&limit=2')
			.set('Authorization', `Bearer ${champion}`)
			.expect(200);
		expect(res.body.changes).toHaveLength(2);
		expect(res.body.hasMore).toBe(true);
		const next = await request(app.getHttpServer())
			.get(`/v1/sync/pull?cursor=${res.body.nextCursor}`)
			.set('Authorization', `Bearer ${champion}`)
			.expect(200);
		expect(next.body.changes[0].seq).toBeGreaterThan(res.body.nextCursor);
	});

	it('keeps the books balanced', async () => {
		const res = await request(app.getHttpServer())
			.get(`/v1/groups/${DEMO.groupId}/summary`)
			.set('Authorization', `Bearer ${champion}`)
			.expect(200);
		expect(res.body.booksDifference).toBe(0);
		expect(res.body.savings).toBe(42_000);
	});

	it('never shows one tenant another tenant’s data', async () => {
		const pull = await request(app.getHttpServer()).get('/v1/sync/pull?cursor=0').set('Authorization', `Bearer ${otherTenant}`).expect(200);
		expect(pull.body.changes).toEqual([]);
		await request(app.getHttpServer()).get(`/v1/groups/${DEMO.groupId}/summary`).set('Authorization', `Bearer ${otherTenant}`).expect(403);
		const intruder = await push(otherTenant, [
			{ id: uuidv7(), kind: 'attendance', deviceTime: now(), payload: { meetingId, memberId: jeanne, status: 'absent' } },
		]).expect(200);
		expect(intruder.body.results[0]).toMatchObject({ status: 'rejected', reason: 'unknown_meeting' });
	});

	it('enforces row-level security and append-only money in the database itself', async () => {
		const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
		await client.connect();
		try {
			const none = await client.query('select count(*)::int as n from ledger_entries');
			expect(none.rows[0].n).toBe(0);
			await client.query('begin');
			await client.query(`select set_config('app.tenant_id', $1, true)`, [OTHER.tenantId]);
			const other = await client.query('select count(*)::int as n from ledger_entries');
			expect(other.rows[0].n).toBe(0);
			await client.query('rollback');
			await client.query('begin');
			await client.query(`select set_config('app.tenant_id', $1, true)`, [DEMO.tenantId]);
			await expect(client.query('update ledger_entries set amount = 1')).rejects.toThrow(/permission denied/);
			await client.query('rollback');
		} finally {
			await client.end();
		}
	});
});
