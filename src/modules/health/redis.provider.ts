import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';

export const REDIS = Symbol('REDIS');

/** BullMQ needs maxRetriesPerRequest: null on the connections it uses. */
export const redisConnection = (url: string) => new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true });

@Injectable()
class RedisCloser implements OnApplicationShutdown {
	constructor(@Inject(REDIS) private readonly redis: Redis) {}
	async onApplicationShutdown() {
		this.redis.disconnect();
	}
}

@Global()
@Module({
	providers: [
		{ provide: REDIS, inject: [ConfigService], useFactory: (c: ConfigService<Env, true>) => redisConnection(c.get('REDIS_URL')) },
		RedisCloser,
	],
	exports: [REDIS],
})
export class RedisModule {}
