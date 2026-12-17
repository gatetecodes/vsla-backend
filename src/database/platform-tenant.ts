import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { newId } from '../common/ids.js';
import { PLATFORM_CODE } from '../common/platform.js';
import { tenants } from './schema/index.js';

/** The tenant platform operators sign in to (organisation code PLATFORM); made on first use. Owner connection only. */
// biome-ignore lint/suspicious/noExplicitAny: any drizzle database or transaction
export async function ensurePlatformTenant(tx: NodePgDatabase<any>): Promise<string> {
	const [t] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.code, PLATFORM_CODE));
	if (t) return t.id;
	const id = newId();
	await tx.insert(tenants).values({
		id,
		code: PLATFORM_CODE,
		name: 'Platform',
		country: 'RW',
		currency: 'RWF',
		locales: ['en'],
		methodologyPack: 'vsla-standard',
		settings: { branding: { displayName: 'VSLA platform' } },
	});
	return id;
}
