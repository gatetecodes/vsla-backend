/**
 * Operator commands, run as the schema owner (MIGRATION_DATABASE_URL) with the deployment's PII_KEY:
 *   pnpm tenant:create --code RDI --name "Rural Development Initiative" --country RW --currency RWF --locales rw,en \
 *     --admin-name "Jane Admin" --admin-email jane@example.rw
 *   pnpm admin:code --tenant RDI --email jane@example.rw      (a new setup code: lost password or authenticator)
 * Each prints an 8-digit portal code; the admin opens the portal's setup page, sets a password and enrols TOTP.
 *   pnpm tenant:branding --tenant RDI --logo-on-dark dark.svg --logo-on-light light.svg [--display-name "…"] [--dashboard-title "…"]
 * stores the logos in the tenant's settings (see `brandingFile`), so the app shows them offline too.
 *   pnpm phone:code --tenant RDI --phone 0788123456 [--name "Uwase Diane" --role champion --group KG-001]
 * prints a 6-digit phone code (30 minutes) for whoever has that phone, creating them first if --name is given
 * (a champion joins --group, or the tenant's first group). Staff normally do this from the portal's Users page.
 *   pnpm areas:load --tenant RDI
 * loads the tenant country's locations (data/admin-areas/<country>.json; tenant:create does this too) for group addresses.
 *   pnpm platform:operator --email you@example.com [--name "Your Name"]
 * a platform operator (decisions, 17 Dec 2026): makes the PLATFORM tenant and the operator if needed, and prints a
 * setup code. They sign in to the portal with organisation code PLATFORM; more operators are added there.
 * Everything else (more staff, groups, champions) is done in the portal.
 */
import { parseArgs } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { normaliseEmail } from '../common/auth/credentials.js';
import { newId } from '../common/ids.js';
import { normalisePhone } from '../common/phone.js';
import { PiiService } from '../common/pii.service.js';
import { codeKeys, issueCode } from '../modules/identity/codes.js';
import { loadAdminAreas } from './admin-areas.js';
import { brandingFile } from './branding.js';
import { ensurePlatformTenant } from './platform-tenant.js';
import * as schema from './schema/index.js';

const { groups, tenants, userGroups, users } = schema;

function env(name: string): string {
	const v = process.env[name];
	if (!v) throw new Error(`${name} is not set`);
	return v;
}

async function main() {
	const [command, ...rest] = process.argv.slice(2);
	const { values: a } = parseArgs({
		args: rest,
		options: {
			code: { type: 'string' },
			name: { type: 'string' },
			country: { type: 'string', default: 'RW' },
			currency: { type: 'string', default: 'RWF' },
			locales: { type: 'string', default: 'rw,en' },
			'methodology-pack': { type: 'string', default: 'vsla-standard' },
			'admin-name': { type: 'string' },
			'admin-email': { type: 'string' },
			tenant: { type: 'string' },
			email: { type: 'string' },
			'logo-on-dark': { type: 'string' },
			'logo-on-light': { type: 'string' },
			'display-name': { type: 'string' },
			'dashboard-title': { type: 'string' },
			phone: { type: 'string' },
			role: { type: 'string', default: 'champion' },
			group: { type: 'string' },
		},
	});
	const keys = codeKeys(Buffer.from(env('PII_KEY'), 'base64'));
	const pool = new pg.Pool({ connectionString: env('MIGRATION_DATABASE_URL'), max: 1 });
	const db = drizzle(pool, { schema });
	try {
		if (command === 'tenant:create') {
			const code = a.code?.trim().toUpperCase();
			const email = a['admin-email'] ? normaliseEmail(a['admin-email']) : undefined;
			if (!code || !a.name || !a['admin-name'] || !email) throw new Error('needs --code, --name, --admin-name and --admin-email');
			const result = await db.transaction(async (tx) => {
				const [exists] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.code, code));
				if (exists) throw new Error(`tenant ${code} already exists; use admin:code for a new setup code`);
				const tenantId = newId();
				await tx.insert(tenants).values({
					id: tenantId,
					code,
					name: a.name as string,
					country: a.country as string,
					currency: a.currency as string,
					locales: (a.locales as string).split(',').map((l) => l.trim()),
					methodologyPack: a['methodology-pack'] as string,
					settings: { branding: { displayName: a.name } },
				});
				await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
				const userId = newId();
				await tx.insert(users).values({ id: userId, tenantId, name: a['admin-name'] as string, role: 'admin', email });
				// No data file for the country yet: the tenant starts without locations.
				const areas = await loadAdminAreas(tx, tenantId).catch((e: NodeJS.ErrnoException) => {
					if (e.code === 'ENOENT') return null;
					throw e;
				});
				return { tenantId, areas, ...(await issueCode(tx, keys, { tenantId, userId, purpose: 'portal', lookupValue: email })) };
			});
			console.log(`tenant ${code} created (${result.tenantId})`);
			console.log(
				result.areas ? `${result.areas.loaded} locations loaded for ${result.areas.country}` : `no location data for ${a.country}`,
			);
			console.log(`admin setup code for ${email}: ${result.code} (valid until ${result.expiresAt.toISOString()})`);
		} else if (command === 'admin:code') {
			const code = a.tenant?.trim().toUpperCase();
			const email = a.email ? normaliseEmail(a.email) : undefined;
			if (!code || !email) throw new Error('needs --tenant and --email');
			const result = await db.transaction(async (tx) => {
				const [t] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.code, code));
				if (!t) throw new Error(`no tenant ${code}`);
				await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
				const [u] = await tx
					.select({ id: users.id })
					.from(users)
					.where(and(eq(users.email, email), eq(users.role, 'admin')));
				if (!u) throw new Error(`no admin ${email} in ${code}`);
				return issueCode(tx, keys, { tenantId: t.id, userId: u.id, purpose: 'portal', lookupValue: email });
			});
			console.log(`setup code for ${email}: ${result.code} (valid until ${result.expiresAt.toISOString()})`);
		} else if (command === 'platform:operator') {
			const email = a.email ? normaliseEmail(a.email) : undefined;
			if (!email) throw new Error('needs --email (and --name for a new operator)');
			const result = await db.transaction(async (tx) => {
				const tenantId = await ensurePlatformTenant(tx);
				await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
				let [u] = await tx
					.select({ id: users.id })
					.from(users)
					.where(and(eq(users.email, email), eq(users.role, 'platform_admin')));
				if (!u) {
					if (!a.name) throw new Error(`no operator ${email} yet; add --name to create them`);
					u = { id: newId() };
					await tx.insert(users).values({ id: u.id, tenantId, name: a.name.trim(), role: 'platform_admin', email });
				}
				return issueCode(tx, keys, { tenantId, userId: u.id, purpose: 'portal', lookupValue: email });
			});
			console.log(`operator setup code for ${email}: ${result.code} (valid until ${result.expiresAt.toISOString()})`);
			console.log('Open the portal, choose "Use a setup code", organisation PLATFORM.');
		} else if (command === 'areas:load') {
			const code = a.tenant?.trim().toUpperCase();
			if (!code) throw new Error('needs --tenant');
			const [t] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.code, code));
			if (!t) throw new Error(`no tenant ${code}`);
			const r = await db.transaction((tx) => loadAdminAreas(tx, t.id));
			console.log(
				r.loaded
					? `${code}: ${r.loaded} locations loaded for ${r.country}`
					: `${code} already has ${r.existing} locations for ${r.country}`,
			);
		} else if (command === 'tenant:branding') {
			const code = a.tenant?.trim().toUpperCase();
			if (!code) throw new Error('needs --tenant, and --logo-on-dark, --logo-on-light, --display-name or --dashboard-title');
			const branding: Record<string, string> = {};
			if (a['logo-on-dark']) branding.logoOnDarkUrl = await brandingFile(a['logo-on-dark']);
			if (a['logo-on-light']) branding.logoOnLightUrl = await brandingFile(a['logo-on-light']);
			if (a['display-name']) branding.displayName = a['display-name'].trim();
			if (a['dashboard-title']) branding.dashboardTitle = a['dashboard-title'].trim();
			if (!Object.keys(branding).length)
				throw new Error('nothing to change: give --logo-on-dark, --logo-on-light, --display-name or --dashboard-title');
			const [t] = await db
				.update(tenants)
				.set({
					settings: sql`jsonb_set(${tenants.settings}, '{branding}', coalesce(${tenants.settings}->'branding', '{}'::jsonb) || ${JSON.stringify(branding)}::jsonb)`,
				})
				.where(eq(tenants.code, code))
				.returning({ id: tenants.id });
			if (!t) throw new Error(`no tenant ${code}`);
			console.log(`tenant ${code}: branding updated (${Object.keys(branding).join(', ')})`);
		} else if (command === 'phone:code') {
			const code = a.tenant?.trim().toUpperCase();
			if (!code || !a.phone) throw new Error('needs --tenant and --phone');
			if (!['champion', 'field_officer'].includes(a.role as string)) throw new Error('--role is champion or field_officer');
			const pii = new PiiService({ get: () => env('PII_KEY') } as never);
			const result = await db.transaction(async (tx) => {
				const [t] = await tx.select({ id: tenants.id, country: tenants.country }).from(tenants).where(eq(tenants.code, code));
				if (!t) throw new Error(`no tenant ${code}`);
				const wanted = normalisePhone(a.phone as string, t.country);
				if (!wanted) throw new Error(`${a.phone} is not a mobile number in ${t.country}`);
				await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
				const withPhones = await tx
					.select({ id: users.id, name: users.name, role: users.role, phone: users.phone })
					.from(users)
					.where(and(eq(users.tenantId, t.id), sql`${users.phone} is not null`));
				let user = withPhones.find((u) => u.phone && normalisePhone(pii.decrypt(u.phone), t.country) === wanted);
				if (user && !['champion', 'field_officer'].includes(user.role))
					throw new Error(`${user.name} is ${user.role}: phones are for champions and field officers`);
				if (!user) {
					if (!a.name) throw new Error(`nobody in ${code} has that phone; add --name to create them`);
					const id = newId();
					await tx.insert(users).values({ id, tenantId: t.id, name: a.name.trim(), role: a.role as string, phone: pii.encrypt(wanted) });
					if (a.role === 'champion') {
						const [g] = a.group
							? await tx.select({ id: groups.id }).from(groups).where(eq(groups.code, a.group))
							: await tx.select({ id: groups.id }).from(groups).orderBy(groups.code).limit(1);
						if (!g) throw new Error(a.group ? `no group ${a.group} in ${code}` : `${code} has no groups yet`);
						await tx.insert(userGroups).values({ tenantId: t.id, userId: id, groupId: g.id });
					}
					user = { id, name: a.name.trim(), role: a.role as string, phone: null };
				}
				const issued = await issueCode(tx, keys, { tenantId: t.id, userId: user.id, purpose: 'device', lookupValue: wanted });
				return { ...issued, name: user.name };
			});
			console.log(`phone code for ${result.name} (${a.phone}): ${result.code} (valid until ${result.expiresAt.toISOString()})`);
		} else {
			throw new Error('commands: tenant:create, admin:code, tenant:branding, phone:code, areas:load, platform:operator');
		}
	} finally {
		await pool.end();
	}
}

main().catch((e: Error) => {
	console.error(e.message);
	process.exit(1);
});
