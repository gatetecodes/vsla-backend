import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RULES_VERSION } from '@vsla/rules';
import type { Redis } from 'ioredis';
import type pg from 'pg';
import { Public } from '../../common/auth/decorators.js';
import { PG_POOL } from '../../database/database.module.js';
import { REDIS } from './redis.provider.js';

@ApiTags('health')
@Controller('health')
export class HealthController {
	constructor(
		@Inject(PG_POOL) private readonly pool: pg.Pool,
		@Inject(REDIS) private readonly redis: Redis,
	) {}

	/** Liveness for Coolify: the process is up. */
	@Public()
	@Get('live')
	live() {
		return { status: 'ok' };
	}

	/** Readiness: the database and Redis answer. */
	@Public()
	@Get()
	async ready() {
		const check = async (fn: () => Promise<unknown>) => {
			try {
				await fn();
				return 'up';
			} catch {
				return 'down';
			}
		};
		const db = await check(() => this.pool.query('select 1'));
		const redis = await check(() => this.redis.ping());
		const body = { status: db === 'up' && redis === 'up' ? 'ok' : 'degraded', db, redis, rulesVersion: RULES_VERSION };
		if (body.status !== 'ok') throw new ServiceUnavailableException(body);
		return body;
	}
}
