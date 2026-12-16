/**
 * The deploy step, run as the schema owner before the API and worker start (a one-shot service in the Coolify stack):
 *   node dist/database/migrate.js
 * MIGRATION_DATABASE_URL  required: applies drizzle/ migrations.
 * APP_DB_PASSWORD         optional: creates or updates the vsla_api login role (see roles.ts).
 * SEED_DEMO=true          optional: loads the demo tenant (development and staging only; refused in production).
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { ensureAppRole } from './roles.js';

export async function runMigrations(url: string, migrationsFolder = new URL('../../drizzle', import.meta.url).pathname) {
	const pool = new pg.Pool({ connectionString: url, max: 1 });
	try {
		await migrate(drizzle(pool), { migrationsFolder });
	} finally {
		await pool.end();
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const { MIGRATION_DATABASE_URL: url, APP_DB_PASSWORD, SEED_DEMO, NODE_ENV } = process.env;
	if (!url) {
		console.error('MIGRATION_DATABASE_URL is not set');
		process.exit(1);
	}
	if (SEED_DEMO === 'true' && NODE_ENV === 'production') {
		console.error('SEED_DEMO must not be set in production');
		process.exit(1);
	}
	await runMigrations(url);
	console.log('migrations applied');
	if (APP_DB_PASSWORD) {
		await ensureAppRole(url, APP_DB_PASSWORD);
		console.log('app role ready');
	}
	if (SEED_DEMO === 'true') {
		const { seed } = await import('./seed.js');
		await seed(url);
		console.log('demo data loaded');
	}
}
