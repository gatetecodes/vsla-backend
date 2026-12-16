import { defineConfig } from 'drizzle-kit';

// Migrations run as the schema owner (MIGRATION_DATABASE_URL), never as the app role.
export default defineConfig({
	dialect: 'postgresql',
	schema: './src/database/schema/index.ts',
	out: './drizzle',
	dbCredentials: { url: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL ?? '' },
	strict: true,
});
