import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { Env } from '../config/env.js';
import * as schema from './schema/index.js';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const PG_POOL = Symbol('PG_POOL');
export const DB = Symbol('DB');

/**
 * Runs `fn` in a transaction scoped to one tenant. Row-level security reads app.tenant_id,
 * so a query that forgets a tenant filter still cannot see another tenant's rows.
 */
@Injectable()
export class TenantDb {
	constructor(@Inject(DB) private readonly db: Db) {}

	run<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
		return this.db.transaction(async (tx) => {
			await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
			return fn(tx);
		});
	}

	/** For the tenant directory only (no tenant yet). */
	get directory(): Db {
		return this.db;
	}
}

@Injectable()
class PoolCloser implements OnApplicationShutdown {
	constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}
	async onApplicationShutdown() {
		await this.pool.end();
	}
}

@Global()
@Module({
	providers: [
		{
			provide: PG_POOL,
			inject: [ConfigService],
			useFactory: (config: ConfigService<Env, true>) => new pg.Pool({ connectionString: config.get('DATABASE_URL'), max: 10 }),
		},
		{
			provide: DB,
			inject: [PG_POOL],
			useFactory: (pool: pg.Pool) => drizzle(pool, { schema }),
		},
		TenantDb,
		PoolCloser,
	],
	exports: [DB, PG_POOL, TenantDb],
})
export class DatabaseModule {}
