import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentPrincipal, Public } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import { TokenService } from '../../common/auth/token.service.js';
import type { Env } from '../../config/env.js';
import { TenantDb } from '../../database/database.module.js';
import { tenants, users } from '../../database/schema/index.js';
import { PermissionsService } from '../permissions/permissions.service.js';
import { devTokenRequestSchema, devTokenResponseSchema, directorySchema, meSchema } from './identity.schemas.js';
import { SessionService } from './session.service.js';
import { tenantProfile } from './tenant-profile.js';

@ApiTags('identity')
@Controller('v1')
export class IdentityController {
	constructor(
		private readonly db: TenantDb,
		private readonly tokens: TokenService,
		private readonly sessions: SessionService,
		private readonly config: ConfigService<Env, true>,
		private readonly permissions: PermissionsService,
	) {}

	/**
	 * First login: the app sends the organisation code and learns which deployment (cell) serves it.
	 * In the shared SaaS this moves to the control plane; personal data never passes through it.
	 */
	@Public()
	@Get('directory/:code')
	@ApiOkResponse({ standardSchema: directorySchema })
	async directory(@Param('code') code: string) {
		const [t] = await this.db.directory.select().from(tenants).where(eq(tenants.code, code.toUpperCase()));
		if (!t) throw new NotFoundException();
		return { tenantId: t.id, ...tenantProfile(t) };
	}

	/** Development only (ENABLE_DEV_AUTH=true): mints a token for a seeded user. Activation codes and device keys replace it. */
	@Public()
	@Post('auth/dev-token')
	@ApiOkResponse({ standardSchema: devTokenResponseSchema })
	@HttpCode(200)
	async devToken(@Body({ schema: devTokenRequestSchema }) body: z.infer<typeof devTokenRequestSchema>) {
		if (!this.config.get('ENABLE_DEV_AUTH')) throw new NotFoundException();
		const [t] = await this.db.directory.select().from(tenants).where(eq(tenants.code, body.tenantCode.toUpperCase()));
		if (!t) throw new NotFoundException();
		const user = await this.db.run(
			t.id,
			async (tx) =>
				(
					await tx
						.select()
						.from(users)
						.where(and(eq(users.id, body.userId), eq(users.status, 'active')))
				)[0],
		);
		if (!user) throw new NotFoundException();
		const principal = {
			userId: user.id,
			tenantId: t.id,
			role: user.role as Principal['role'],
			...(body.deviceId ? { deviceId: body.deviceId } : {}),
		};
		return { accessToken: await this.tokens.sign(principal, '12h') };
	}

	@ApiBearerAuth()
	@Get('me')
	@ApiOkResponse({ standardSchema: meSchema })
	async me(@CurrentPrincipal() p: Principal) {
		return this.db
			.run(p.tenantId, async (tx) => {
				const [own] = await tx.select({ id: users.id, name: users.name, role: users.role }).from(users).where(eq(users.id, p.userId));
				const groups = await this.sessions.groupsOf(tx, p);
				const tenant = await this.sessions.profile(tx, p.tenantId);
				const permissions = await this.permissions.mine(tx, p);
				return { own, groups, tenant, permissions };
			})
			.then(async ({ own, groups, tenant, permissions }) => {
				// An operator who opened this tenant is not one of its users: their name comes from the platform tenant.
				const user =
					own ??
					(p.platformTenantId
						? await this.db.run(p.platformTenantId, async (tx) => {
								const [op] = await tx.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, p.userId));
								return op ? { ...op, role: p.role } : undefined;
							})
						: undefined);
				return {
					user,
					tenantId: p.tenantId,
					tenant,
					groups,
					groupIds: groups.map((g) => g.id),
					platform: !!p.platformTenantId,
					permissions,
				};
			});
	}
}
