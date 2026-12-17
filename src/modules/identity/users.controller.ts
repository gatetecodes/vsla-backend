import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import {
	createUserRequestSchema,
	devicesQuerySchema,
	devicesResponseSchema,
	issueCodeRequestSchema,
	issueCodeResponseSchema,
	usersResponseSchema,
} from './identity.schemas.js';
import { UsersService } from './users.service.js';

const createdSchema = z.object({ id: z.uuid() });

/**
 * Portal: administrators create users, hand out activation codes and sign devices out (FG §3). Others do what the
 * tenant's "Who does what" grants them, in their own scope; anyone may see and sign out their own phones.
 */
@ApiTags('users')
@ApiBearerAuth()
@Controller('v1')
@Roles('admin', 'programme_staff', 'field_officer', 'platform_admin')
export class UsersController {
	constructor(private readonly users: UsersService) {}

	@Get('users')
	@ApiOkResponse({ standardSchema: usersResponseSchema })
	async list(@CurrentPrincipal() p: Principal) {
		return { users: await this.users.list(p) };
	}

	@Post('users')
	@ApiOkResponse({ standardSchema: createdSchema })
	create(@CurrentPrincipal() p: Principal, @Body({ schema: createUserRequestSchema }) body: z.infer<typeof createUserRequestSchema>) {
		return this.users.create(p, body);
	}

	@Post('users/:id/codes')
	@HttpCode(200)
	@ApiOkResponse({ standardSchema: issueCodeResponseSchema })
	issueCode(
		@CurrentPrincipal() p: Principal,
		@Param('id', ParseUUIDPipe) id: string,
		@Body({ schema: issueCodeRequestSchema }) body: z.infer<typeof issueCodeRequestSchema>,
	) {
		return this.users.issueCode(p, id, body.purpose);
	}

	@Get('devices')
	@ApiOkResponse({ standardSchema: devicesResponseSchema })
	async devices(@CurrentPrincipal() p: Principal, @Query({ schema: devicesQuerySchema }) q: z.infer<typeof devicesQuerySchema>) {
		return { devices: await this.users.devices(p, q.userId) };
	}

	@Post('devices/:id/revoke')
	@HttpCode(204)
	async revoke(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
		await this.users.revokeDevice(p, id);
	}
}
