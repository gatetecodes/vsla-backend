import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import { tenantProfileSchema } from '../identity/identity.schemas.js';
import { permissionsViewSchema, setLimitsSchema } from '../permissions/permissions.schemas.js';
import { createTenantSchema, platformTenantsSchema, tenantSessionSchema, updateTenantSchema } from './platform.schemas.js';
import { PlatformService } from './platform.service.js';

const createdSchema = z.object({ id: z.uuid(), code: z.string(), areasLoaded: z.number().int() });

/** The platform console: platform operators govern tenants (decisions, 17 Dec 2026). */
@ApiTags('platform')
@ApiBearerAuth()
@Controller('v1/platform')
@Roles('platform_admin')
export class PlatformController {
	constructor(private readonly platform: PlatformService) {}

	@Get('tenants')
	@ApiOkResponse({ standardSchema: platformTenantsSchema })
	tenants(@CurrentPrincipal() p: Principal) {
		return this.platform.tenants(p);
	}

	@Post('tenants')
	@ApiOkResponse({ standardSchema: createdSchema })
	create(@CurrentPrincipal() p: Principal, @Body({ schema: createTenantSchema }) body: z.infer<typeof createTenantSchema>) {
		return this.platform.create(p, body);
	}

	@Patch('tenants/:id')
	@ApiOkResponse({ standardSchema: tenantProfileSchema })
	update(
		@CurrentPrincipal() p: Principal,
		@Param('id', ParseUUIDPipe) id: string,
		@Body({ schema: updateTenantSchema }) body: z.infer<typeof updateTenantSchema>,
	) {
		return this.platform.update(p, id, body);
	}

	@Get('tenants/:id/permissions')
	@ApiOkResponse({ standardSchema: permissionsViewSchema })
	permissions(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
		return this.platform.permissionsOf(p, id);
	}

	/** Narrowing a limit also takes the permission away from roles that held it. */
	@Put('tenants/:id/permissions')
	@ApiOkResponse({ standardSchema: permissionsViewSchema })
	setLimits(
		@CurrentPrincipal() p: Principal,
		@Param('id', ParseUUIDPipe) id: string,
		@Body({ schema: setLimitsSchema }) body: z.infer<typeof setLimitsSchema>,
	) {
		return this.platform.setLimits(p, id, body.limits);
	}

	/** Opens a tenant as its administrator; the portal keeps the operator's own session to come back to. */
	@Post('tenants/:id/session')
	@HttpCode(200)
	@ApiOkResponse({ standardSchema: tenantSessionSchema })
	open(@CurrentPrincipal() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
		return this.platform.open(p, id);
	}
}
