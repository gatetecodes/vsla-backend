/**
 * Shared e2e setup: a throwaway database with migrations, the app role and the demo tenants, and the Nest app on it.
 * Each spec file passes its own name, so files can run in parallel without sharing a database or a role.
 */
import { type INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { TokenService } from '../src/common/auth/token.service.js';
import { runMigrations } from '../src/database/migrate.js';
import { ensureAppRole } from '../src/database/roles.js';
import { seed } from '../src/database/seed.js';

export const OWNER = process.env.TEST_OWNER_URL;
export const OTHER = {
	tenantId: '0193b000-0000-7000-8000-000000000001',
	tenantCode: 'OTHER',
	groupId: '0193b000-0000-7000-8000-000000000010',
};

const withDb = (base: string, db: string) => {
	const u = new URL(base);
	u.pathname = `/${db}`;
	return u.toString();
};

export interface TestApp {
	app: INestApplication;
	ownerUrl: string;
	tokens: TokenService;
	owner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T>;
	close(): Promise<void>;
}

export async function startApp(name: string): Promise<TestApp> {
	const dbName = `vsla_e2e_${name}_${process.pid}`;
	const role = `vsla_api_${name}`;
	const password = `e2e-${name}-role-password`;
	const admin = new pg.Client({ connectionString: OWNER });
	await admin.connect();
	await admin.query(`drop database if exists ${dbName} with (force)`);
	await admin.query(`create database ${dbName}`);
	await admin.end();
	const ownerUrl = withDb(OWNER as string, dbName);
	await runMigrations(ownerUrl);
	await ensureAppRole(ownerUrl, password, role);
	await seed(ownerUrl);
	await seed(ownerUrl, OTHER);

	const appUrl = new URL(ownerUrl);
	appUrl.username = role;
	appUrl.password = password;
	Object.assign(process.env, {
		DATABASE_URL: appUrl.toString(),
		JWT_SECRET: 'e2e-secret-e2e-secret-e2e-secret-0000',
		PII_KEY: Buffer.alloc(32, 7).toString('base64'),
		NODE_ENV: 'test',
	});
	const { AppModule } = await import('../src/app.module.js');
	const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
	const app = moduleRef.createNestApplication();
	app.useGlobalPipes(new StandardSchemaValidationPipe());
	await app.init();

	return {
		app,
		ownerUrl,
		tokens: app.get(TokenService),
		async owner(fn) {
			const c = new pg.Client({ connectionString: ownerUrl });
			await c.connect();
			try {
				return await fn(c);
			} finally {
				await c.end();
			}
		},
		async close() {
			await app.close();
			const a = new pg.Client({ connectionString: OWNER });
			await a.connect();
			await a.query(`drop database if exists ${dbName} with (force)`);
			await a.end();
		},
	};
}
