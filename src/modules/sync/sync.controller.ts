import { Body, Controller, ForbiddenException, Get, HttpCode, HttpException, Post, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { CurrentPrincipal } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import type { Env } from '../../config/env.js';
import { type PushRequest, pullQuerySchema, pullResponseSchema, pushRequestSchema, pushResponseSchema } from './sync.schemas.js';
import { SyncService, versionBelow } from './sync.service.js';

/** Versioned: older app versions stay in the field for weeks after a release. */
@ApiTags('sync')
@ApiBearerAuth()
@Controller('v1/sync')
export class SyncController {
	constructor(
		private readonly sync: SyncService,
		private readonly config: ConfigService<Env, true>,
	) {}

	@Post('push')
	@HttpCode(200)
	@ApiOkResponse({ standardSchema: pushResponseSchema })
	push(@CurrentPrincipal() p: Principal, @Body({ schema: pushRequestSchema }) body: PushRequest) {
		const minimum = this.config.get('MIN_APP_VERSION');
		if (versionBelow(body.appVersion, minimum)) {
			throw new HttpException({ code: 'upgrade_required', minimum, message: `Update the app to ${minimum} or later to sync.` }, 426);
		}
		// A registered device pushes as itself only: the token names the device its key signed for.
		if (p.deviceId && body.deviceId !== p.deviceId) throw new ForbiddenException({ code: 'device_mismatch' });
		return this.sync.push(p, body);
	}

	@Get('pull')
	@ApiOkResponse({ standardSchema: pullResponseSchema })
	pull(@CurrentPrincipal() p: Principal, @Query({ schema: pullQuerySchema }) q: { cursor: number; limit: number }) {
		return this.sync.pull(p, q.cursor, q.limit);
	}
}
