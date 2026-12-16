/**
 * Demo data for development: tenant RDI, one group (Twisungane) with its cycle, constitution, members and users.
 * Ids are fixed so the app and portal can sign in with a dev token. Run as the schema owner:
 *   MIGRATION_DATABASE_URL=... pnpm db:seed
 */
import { SAMPLE_CONSTITUTION } from '@vsla/rules';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { constitutions, cycles, groups, members, programmes, tenants, userGroups, users } from './schema/index.js';

export const DEMO = {
	tenantId: '0193a000-0000-7000-8000-000000000001',
	tenantCode: 'RDI',
	programmeId: '0193a000-0000-7000-8000-000000000002',
	groupId: '0193a000-0000-7000-8000-000000000010',
	cycleId: '0193a000-0000-7000-8000-000000000011',
	champion: '0193a000-0000-7000-8000-000000000020',
	fieldOfficer: '0193a000-0000-7000-8000-000000000021',
	programmeStaff: '0193a000-0000-7000-8000-000000000022',
	admin: '0193a000-0000-7000-8000-000000000023',
	members: [
		['0193a000-0000-7000-8000-000000000101', 'Mukamana Jeanne', 'female'],
		['0193a000-0000-7000-8000-000000000102', 'Uwimana Alice', 'female'],
		['0193a000-0000-7000-8000-000000000103', 'Habimana Eric', 'male'],
		['0193a000-0000-7000-8000-000000000104', 'Ndayisaba Jean', 'male'],
		['0193a000-0000-7000-8000-000000000105', 'Niyonsaba Claudine', 'female'],
		['0193a000-0000-7000-8000-000000000106', 'Nyirahabimana Vestine', 'female'],
	] as const,
};

export async function seed(ownerUrl: string, opts: { tenantId?: string; tenantCode?: string; groupId?: string } = {}) {
	const tenantId = opts.tenantId ?? DEMO.tenantId;
	const tenantCode = opts.tenantCode ?? DEMO.tenantCode;
	const groupId = opts.groupId ?? DEMO.groupId;
	const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
	const db = drizzle(pool);
	try {
		await db
			.insert(tenants)
			.values({
				id: tenantId,
				code: tenantCode,
				name: tenantCode === 'RDI' ? 'Rural Development Initiative' : tenantCode,
				country: 'RW',
				currency: 'RWF',
				locales: ['rw', 'en'],
				methodologyPack: 'rdi-vsla@1',
			})
			.onConflictDoNothing();
		await db.transaction(async (tx) => {
			await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
			const same = tenantId === DEMO.tenantId;
			const id = (fixed: string) => (same ? fixed : fixed.replace(/^0193a000/, '0193b000'));
			await tx
				.insert(programmes)
				.values({ id: id(DEMO.programmeId), tenantId, name: 'VSLA digitisation pilot' })
				.onConflictDoNothing();
			await tx
				.insert(groups)
				.values({
					id: groupId,
					tenantId,
					programmeId: id(DEMO.programmeId),
					code: 'TW01',
					name: 'Twisungane',
					meetingFrequency: 'weekly',
					meetingDay: 4,
					status: 'active',
				})
				.onConflictDoNothing();
			await tx
				.insert(cycles)
				.values({ id: id(DEMO.cycleId), tenantId, groupId, number: 2, startsOn: '2026-07-02' })
				.onConflictDoNothing();
			await tx
				.insert(constitutions)
				.values({
					id: id('0193a000-0000-7000-8000-000000000012'),
					tenantId,
					groupId,
					cycleId: id(DEMO.cycleId),
					version: 1,
					effectiveOn: '2026-07-02',
					params: SAMPLE_CONSTITUTION,
				})
				.onConflictDoNothing();
			await tx
				.insert(users)
				.values([
					{ id: id(DEMO.champion), tenantId, name: 'Mukamana Jeanne', role: 'champion' },
					{ id: id(DEMO.fieldOfficer), tenantId, name: 'Mugisha Patrick', role: 'field_officer' },
					{ id: id(DEMO.programmeStaff), tenantId, name: 'Programme officer', role: 'programme_staff' },
				])
				.onConflictDoNothing();
			await tx
				.insert(userGroups)
				.values([
					{ tenantId, userId: id(DEMO.champion), groupId },
					{ tenantId, userId: id(DEMO.fieldOfficer), groupId },
				])
				.onConflictDoNothing();
			await tx
				.insert(members)
				.values(
					DEMO.members.map(([mid, name, sex], i) => ({
						id: id(mid),
						tenantId,
						groupId,
						number: i + 1,
						displayName: name,
						sex,
						consentStatus: 'granted',
						smsOptIn: i % 2 === 0 ? 'receipts' : 'none',
					})),
				)
				.onConflictDoNothing();
		});
	} finally {
		await pool.end();
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const url = process.env.MIGRATION_DATABASE_URL;
	if (!url) {
		console.error('MIGRATION_DATABASE_URL is not set');
		process.exit(1);
	}
	await seed(url);
	console.log(`seeded tenant ${DEMO.tenantCode} (${DEMO.tenantId}); champion user ${DEMO.champion}`);
}
