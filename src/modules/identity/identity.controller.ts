import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { CurrentPrincipal, Public } from '../../common/auth/decorators.js';
import type { Principal } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { TokenService } from '../../common/auth/token.service.js';
import type { Env } from '../../config/env.js';
import { TenantDb } from '../../database/database.module.js';
import { tenants, users } from '../../database/schema/index.js';
import { devTokenRequestSchema, devTokenResponseSchema, directorySchema, meSchema } from './identity.schemas.js';

@ApiTags('identity')
@Controller('v1')
export class IdentityController {
	constructor(
		private readonly db: TenantDb,
		private readonly tokens: TokenService,
		private readonly scope: ScopeService,
		private readonly config: ConfigService<Env, true>,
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
		return { tenantId: t.id, name: t.name, currency: t.currency, locales: t.locales, country: t.country };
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
		return this.db.run(p.tenantId, async (tx) => {
			const [user] = await tx.select({ id: users.id, name: users.name, role: users.role }).from(users).where(eq(users.id, p.userId));
			return { user, tenantId: p.tenantId, groupIds: await this.scope.groupIds(tx, p) };
		});
	}
}
