import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC, ROLES_KEY } from './decorators.js';
import type { Principal, Role } from './principal.js';
import { TokenService } from './token.service.js';

/** Global guard: every route needs a valid token unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly tokens: TokenService,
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

		const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets);
		if (roles && !roles.includes(req.principal.role)) throw new ForbiddenException();
		return true;
	}
}
