import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Redis } from 'ioredis';
import { REDIS } from '../../modules/health/redis.provider.js';
import { IS_PUBLIC, ROLES_KEY } from './decorators.js';
import type { Principal, Role } from './principal.js';
import { TokenService } from './token.service.js';

/** Set on revocation for longer than any access token lives, so a revoked device is refused on its next request. */
export const revokedDeviceKey = (deviceId: string) => `vsla:revoked-device:${deviceId}`;

/** Global guard: every route needs a valid token unless marked @Public(); tokens from revoked devices are refused. */
@Injectable()
export class AuthGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly tokens: TokenService,
		@Inject(REDIS) private readonly redis: Redis,
	) {}

	async canActivate(ctx: ExecutionContext): Promise<boolean> {
		const targets = [ctx.getHandler(), ctx.getClass()];
		if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

		const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; principal?: Principal }>();
		const header = req.headers.authorization ?? '';
		if (!header.startsWith('Bearer ')) throw new UnauthorizedException();
		try {
			req.principal = await this.tokens.verify(header.slice(7));
		} catch {
			throw new UnauthorizedException();
		}
		if (req.principal.deviceId && (await this.redis.exists(revokedDeviceKey(req.principal.deviceId)))) {
			throw new UnauthorizedException({ code: 'device_revoked', message: 'This device was signed out by staff.' });
		}

		const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets);
		if (roles && !roles.includes(req.principal.role)) throw new ForbiddenException();
		return true;
	}
}
