import { readFile } from 'node:fs/promises';
import { and, count, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { newId } from '../common/ids.js';
import { adminAreas, tenants } from './schema/index.js';

// biome-ignore lint/suspicious/noExplicitAny: any schema; the CLI, the dev kit and tests pass their own.
type Q = NodePgDatabase<any>;

/**
 * A country's location tree, `data/admin-areas/<country>.json`: level names per locale (top first) and every area as
 * [level, index of its parent or -1, name], parents before children.
 */
interface AreaFile {
	country: string;
	levels: Record<string, string>[];
	areas: [number, number, string][];
}

export async function readAreaFile(country: string): Promise<AreaFile> {
	const url = new URL(`../../data/admin-areas/${country.toUpperCase()}.json`, import.meta.url);
	return JSON.parse(await readFile(url, 'utf8')) as AreaFile;
}

/**
 * Loads the tenant's country into `admin_areas` once, and its level names into the tenant settings. Run as the schema
 * owner: it sets `app.tenant_id` itself. Does nothing if the tenant already has areas for that country.
 */
export async function loadAdminAreas(tx: Q, tenantId: string): Promise<{ country: string; loaded: number; existing: number }> {
	const [t] = await tx.select({ country: tenants.country }).from(tenants).where(eq(tenants.id, tenantId));
	if (!t) throw new Error(`no tenant ${tenantId}`);
	const file = await readAreaFile(t.country);
	await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
	await tx
		.update(tenants)
		.set({ settings: sql`jsonb_set(${tenants.settings}, '{areas}', ${JSON.stringify({ levels: file.levels })}::jsonb)` })
		.where(eq(tenants.id, tenantId));
	const [have] = await tx
		.select({ n: count() })
		.from(adminAreas)
		.where(and(eq(adminAreas.tenantId, tenantId), eq(adminAreas.country, t.country)));
	if (have && have.n > 0) return { country: t.country, loaded: 0, existing: have.n };

	const ids = file.areas.map(() => newId());
	const rows = file.areas.map(([level, parent, name], i) => ({
		id: ids[i] as string,
		tenantId,
		country: t.country,
		level,
		parentId: parent >= 0 ? (ids[parent] as string) : null,
		name,
	}));
	for (let i = 0; i < rows.length; i += 2000) await tx.insert(adminAreas).values(rows.slice(i, i + 2000));
	return { country: t.country, loaded: rows.length, existing: 0 };
}
