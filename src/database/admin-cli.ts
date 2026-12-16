/**
 * Operator commands, run as the schema owner (MIGRATION_DATABASE_URL) with the deployment's PII_KEY:
 *   pnpm tenant:create --code RDI --name "Rural Development Initiative" --country RW --currency RWF --locales rw,en \
 *     --admin-name "Jane Admin" --admin-email jane@example.rw
 *   pnpm admin:code --tenant RDI --email jane@example.rw      (a new setup code: lost password or authenticator)
 * Each prints an 8-digit portal code; the admin opens the portal's setup page, sets a password and enrols TOTP.
 *   pnpm tenant:branding --tenant RDI --logo-on-dark dark.svg --logo-on-light light.svg [--display-name "…"]
 * stores the logos in the tenant's settings (see `brandingFile`), so the app shows them offline too.
 * Everything else (more staff, groups, champions) is done in the portal.
 */
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { parseArgs } from 'node:util';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { normaliseEmail } from '../common/auth/credentials.js';
import { newId } from '../common/ids.js';
import { codeKeys, issueCode } from '../modules/identity/codes.js';
import * as schema from './schema/index.js';

const { tenants, users } = schema;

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
				return { tenantId, ...(await issueCode(tx, keys, { tenantId, userId, purpose: 'portal', lookupValue: email })) };
			});
			console.log(`tenant ${code} created (${result.tenantId})`);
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
		} else if (command === 'tenant:branding') {
			const code = a.tenant?.trim().toUpperCase();
			if (!code) throw new Error('needs --tenant, and --logo-on-dark, --logo-on-light or --display-name');
			const branding: Record<string, string> = {};
			if (a['logo-on-dark']) branding.logoOnDarkUrl = await brandingFile(a['logo-on-dark']);
			if (a['logo-on-light']) branding.logoOnLightUrl = await brandingFile(a['logo-on-light']);
			if (a['display-name']) branding.displayName = a['display-name'].trim();
			if (!Object.keys(branding).length) throw new Error('nothing to change: give --logo-on-dark, --logo-on-light or --display-name');
			const [t] = await db
				.update(tenants)
				.set({
					settings: sql`jsonb_set(${tenants.settings}, '{branding}', coalesce(${tenants.settings}->'branding', '{}'::jsonb) || ${JSON.stringify(branding)}::jsonb)`,
				})
				.where(eq(tenants.code, code))
				.returning({ id: tenants.id });
			if (!t) throw new Error(`no tenant ${code}`);
			console.log(`tenant ${code}: branding updated (${Object.keys(branding).join(', ')})`);
		} else {
			throw new Error('commands: tenant:create, admin:code, tenant:branding');
		}
	} finally {
		await pool.end();
	}
}

const LOGO_TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
/** Logos are small: kept inline so the app has them offline (the PIN screen shows one) and no file store is needed. */
const MAX_LOGO_BYTES = 48 * 1024;

/** A logo file as a data URL. SVGs must be plain drawings: no scripts, event handlers or external references. */
async function brandingFile(path: string): Promise<string> {
	const type = LOGO_TYPES[extname(path).toLowerCase()];
	if (!type) throw new Error(`${path}: logos must be .svg, .png or .webp`);
	const bytes = await readFile(path);
	if (bytes.length > MAX_LOGO_BYTES) throw new Error(`${path}: ${bytes.length} bytes; logos must be under ${MAX_LOGO_BYTES / 1024} KB`);
	if (type === 'image/svg+xml' && /<script|\son\w+\s*=|(?:href|src)\s*=\s*["'](?!#)|<foreignObject/i.test(bytes.toString('utf8'))) {
		throw new Error(`${path}: the SVG has scripts, event handlers or external references`);
	}
	return `data:${type};base64,${bytes.toString('base64')}`;
}

main().catch((e: Error) => {
	console.error(e.message);
	process.exit(1);
});
