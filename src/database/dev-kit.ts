/**
 * Local development only: everything needed to try the portal and the app on this machine.
 *   pnpm dev:setup   migrations, demo data (tenant RDI, group Twisungane), staff logins, logos, then how to sign in.
 *                    Safe to run again; it resets the demo people's logins and leaves everything else alone.
 *   pnpm dev:login   how to sign in again: the logins, the current authenticator code and fresh phone codes
 *   pnpm dev:reset   drops the local database and starts again from dev:setup
 * Refuses to run in production or against a database that is not on this machine.
 */
import { existsSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { hashPassword } from '../common/auth/credentials.js';
import { currentStep, totpAt } from '../common/auth/totp.js';
import { PiiService } from '../common/pii.service.js';
import { codeKeys, issueCode } from '../modules/identity/codes.js';
import { brandingFile } from './branding.js';
import { runMigrations } from './migrate.js';
import { ensureAppRole } from './roles.js';
import { tenants, users } from './schema/index.js';
import { DEMO, seed } from './seed.js';

/** Every demo staff member's password. */
export const DEV_PASSWORD = 'rdi-demo-password';
/** One authenticator entry signs in every demo staff member (`pnpm dev:login` prints the current code too). */
export const DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

type Person = { id: string; name: string; role: string; email?: string; phone?: string };
const PEOPLE: Person[] = [
	{ id: DEMO.admin, name: 'Demo admin', role: 'admin', email: 'admin@rdi.test' },
	{ id: DEMO.programmeStaff, name: 'Programme officer', role: 'programme_staff', email: 'programme@rdi.test' },
	{ id: DEMO.fieldOfficer, name: 'Mugisha Patrick', role: 'field_officer', email: 'officer@rdi.test', phone: '0788000002' },
	{ id: DEMO.champion, name: 'Mukamana Jeanne', role: 'champion', phone: '0788000001' },
];

const LOGOS = new URL('../../../vsla-infra/tenants/rdi/', import.meta.url);

function env(name: string): string {
	const v = process.env[name];
	if (!v) throw new Error(`${name} is not set (see .env.example)`);
	return v;
}

/** Only ever on a developer's machine. */
function localUrl(): string {
	if (process.env.NODE_ENV === 'production') throw new Error('the dev kit never runs in production');
	const url = env('MIGRATION_DATABASE_URL');
	const host = new URL(url).hostname;
	if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) throw new Error(`the dev kit only runs on a local database, not ${host}`);
	return url;
}

/** Gives the demo people their sign-in details: staff a password and the shared authenticator, phones to the app users. */
async function devLogins(url: string, pii: PiiService) {
	const pool = new pg.Pool({ connectionString: url, max: 1 });
	const db = drizzle(pool);
	try {
		const passwordHash = await hashPassword(DEV_PASSWORD);
		await db.transaction(async (tx) => {
			await tx.execute(sql`select set_config('app.tenant_id', ${DEMO.tenantId}, true)`);
			for (const p of PEOPLE) {
				const login = {
					name: p.name,
					role: p.role,
					email: p.email ?? null,
					phone: p.phone ? pii.encrypt(p.phone) : null,
					passwordHash: p.email ? passwordHash : null,
					totpSecret: p.email ? pii.encrypt(DEV_TOTP_SECRET) : null,
					totpEnabledAt: p.email ? new Date() : null,
					totpLastStep: null,
					status: 'active',
				};
				await tx
					.insert(users)
					.values({ id: p.id, tenantId: DEMO.tenantId, ...login })
					.onConflictDoUpdate({ target: users.id, set: login });
			}
			const branding: Record<string, string> = {};
			for (const [key, file] of [
				['logoOnDarkUrl', 'logo-on-dark.svg'],
				['logoOnLightUrl', 'logo-on-light.svg'],
			] as const) {
				const path = new URL(file, LOGOS).pathname;
				if (existsSync(path)) branding[key] = await brandingFile(path);
			}
			if (Object.keys(branding).length) {
				await tx
					.update(tenants)
					.set({
						settings: sql`jsonb_set(${tenants.settings}, '{branding}', coalesce(${tenants.settings}->'branding', '{}'::jsonb) || ${JSON.stringify(branding)}::jsonb)`,
					})
					.where(eq(tenants.id, DEMO.tenantId));
			}
		});
	} finally {
		await pool.end();
	}
}

/** Prints how to sign in, with fresh phone codes (earlier ones are retired). */
async function printLogins(url: string) {
	const pool = new pg.Pool({ connectionString: url, max: 1 });
	const db = drizzle(pool);
	const keys = codeKeys(Buffer.from(env('PII_KEY'), 'base64'));
	try {
		const codes = await db.transaction(async (tx) => {
			await tx.execute(sql`select set_config('app.tenant_id', ${DEMO.tenantId}, true)`);
			const out: { person: Person; code: string }[] = [];
			for (const person of PEOPLE.filter((p) => p.phone)) {
				const issued = await issueCode(tx, keys, {
					tenantId: DEMO.tenantId,
					userId: person.id,
					purpose: 'device',
					lookupValue: person.phone as string,
				});
				out.push({ person, code: issued.code });
			}
			return out;
		});
		const portal = (process.env.CORS_ORIGINS ?? '').split(',')[0]?.trim() || 'http://localhost:5173';
		const step = currentStep();
		const secondsLeft = 30 - (Math.floor(Date.now() / 1000) % 30);
		const role = (r: string) => r.replace('_', ' ');
		console.log(`
Portal  ${portal}   organisation code ${DEMO.tenantCode}, password ${DEV_PASSWORD}
${PEOPLE.filter((p) => p.email)
	.map((p) => `  ${(p.email as string).padEnd(20)} ${role(p.role)}`)
	.join('\n')}
  Authenticator code now: ${totpAt(DEV_TOTP_SECRET, step)} (${secondsLeft}s left; next ${totpAt(DEV_TOTP_SECRET, step + 1)}).
  Or add this secret to any authenticator app once: ${DEV_TOTP_SECRET}

App  first sign-in (codes work once, for 30 minutes; run pnpm dev:login for new ones)
${codes.map(({ person, code }) => `  ${person.phone}   code ${code}   ${person.name}, ${role(person.role)}`).join('\n')}
`);
	} finally {
		await pool.end();
	}
}

async function setup(url: string) {
	await runMigrations(url);
	console.log('migrations applied');
	if (process.env.APP_DB_PASSWORD) {
		await ensureAppRole(url, process.env.APP_DB_PASSWORD);
		console.log('app role ready');
	}
	await seed(url);
	await devLogins(url, new PiiService({ get: () => env('PII_KEY') } as never));
	console.log(`demo tenant ${DEMO.tenantCode} ready: group Twisungane, ${DEMO.members.length} members, staff and phone logins`);
	await printLogins(url);
}

async function reset(url: string) {
	const target = new URL(url);
	const name = decodeURIComponent(target.pathname.slice(1));
	if (!/^[\w-]+$/.test(name)) throw new Error(`unexpected database name ${name}`);
	const server = new URL(url);
	server.pathname = '/postgres';
	const client = new pg.Client({ connectionString: server.toString() });
	await client.connect();
	try {
		await client.query(`drop database if exists "${name}" with (force)`);
		await client.query(`create database "${name}"`);
	} finally {
		await client.end();
	}
	console.log(`database ${name} recreated`);
	await setup(url);
}

const commands: Record<string, (url: string) => Promise<void>> = { setup, login: printLogins, reset };
const command = commands[process.argv[2] ?? ''];
if (!command) {
	console.error('commands: setup, login, reset');
	process.exit(1);
}
Promise.resolve()
	.then(() => command(localUrl()))
	.catch((e: Error) => {
		console.error(e.message);
		process.exit(1);
	});
