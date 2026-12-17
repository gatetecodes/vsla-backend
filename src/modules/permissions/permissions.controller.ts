import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import { CurrentPrincipal, Roles } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import { TenantDb } from '../../database/database.module.js';
import { permissionsViewSchema, setGrantsSchema } from './permissions.schemas.js';
import { PermissionsService } from './permissions.service.js';

/** "Who does what": a tenant's administrators choose who holds each permission, inside the platform's limits (FG §3: manage permissions). */
@ApiTags('permissions')
@ApiBearerAuth()
@Controller('v1/permissions')
@Roles('admin')
export class PermissionsController {
	constructor(
		private readonly db: TenantDb,
		private readonly permissions: PermissionsService,
	) {}

	@Get()
	@ApiOkResponse({ standardSchema: permissionsViewSchema })
	view(@CurrentPrincipal() p: Principal) {
		return this.db.run(p.tenantId, (tx) => this.permissions.view(tx, p.tenantId));
	}

	@Put()
	@ApiOkResponse({ standardSchema: permissionsViewSchema })
	set(@CurrentPrincipal() p: Principal, @Body({ schema: setGrantsSchema }) body: z.infer<typeof setGrantsSchema>) {
		return this.db.run(p.tenantId, (tx) => this.permissions.setGrants(tx, p, body.grants));
	}
}
