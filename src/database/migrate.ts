/**
 * Applies drizzle/ migrations as the schema owner. Run before each deploy (Coolify pre-deploy command):
 *   node dist/database/migrate.js
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

export async function runMigrations(url: string, migrationsFolder = new URL('../../drizzle', import.meta.url).pathname) {
	const pool = new pg.Pool({ connectionString: url, max: 1 });
	try {
		await migrate(drizzle(pool), { migrationsFolder });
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
	await runMigrations(url);
	console.log('migrations applied');
}
