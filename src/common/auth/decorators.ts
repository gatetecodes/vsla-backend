import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Principal, Role } from './principal.js';

export const IS_PUBLIC = 'vsla:public';
export const ROLES_KEY = 'vsla:roles';

/** No token needed (health, tenant directory). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Restricts a route to these roles; scope checks still apply inside the service. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
	return ctx.switchToHttp().getRequest<{ principal: Principal }>().principal;
});
