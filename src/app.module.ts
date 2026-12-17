import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './common/auth/auth.module.js';
import { PiiService } from './common/pii.service.js';
import { type Env, validateEnv } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { GroupsModule } from './modules/groups/groups.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { RedisModule, redisConnection } from './modules/health/redis.provider.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { PermissionsModule } from './modules/permissions/permissions.module.js';
import { PlatformModule } from './modules/platform/platform.module.js';
import { StorageModule } from './modules/storage/storage.module.js';
import { SyncModule } from './modules/sync/sync.module.js';

@Global()
@Module({ providers: [PiiService], exports: [PiiService] })
class CommonModule {}

/** Shared by the API and the worker process. */
export const coreImports = [
	ConfigModule.forRoot({ isGlobal: true, validate: validateEnv, cache: true }),
	BullModule.forRootAsync({
		inject: [ConfigService],
		useFactory: (c: ConfigService<Env, true>) => ({ connection: redisConnection(c.get('REDIS_URL')) }),
	}),
	DatabaseModule,
	RedisModule,
	CommonModule,
	AuditModule,
	StorageModule,
];

/**
 * Modular monolith: one deployable, modules that own their tables and talk through services,
 * so any of them can be split out later. Planned modules not scaffolded yet: Loans (approval flow), Cycles and
 * Share-out, Corrections (maker-checker), Reporting schema refresh, Integrations (mobile money, lender access).
 */
@Module({
	imports: [
		...coreImports,
		ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
		AuthModule,
		HealthModule,
		IdentityModule,
		GroupsModule,
		SyncModule,
		PermissionsModule,
		PlatformModule,
	],
	providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
