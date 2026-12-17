import { AsyncLocalStorage } from 'node:async_hooks';
import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import type { Principal } from './auth/principal.js';

/** The caller of the current request, for code far from the controller (the audit log marks platform actions with it). */
const store = new AsyncLocalStorage<{ principal?: Principal | undefined }>();

export const currentPrincipal = (): Principal | undefined => store.getStore()?.principal;

/** Runs each handler inside the request context; the auth guard has already set `req.principal`. */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
	intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
		const principal = ctx.switchToHttp().getRequest<{ principal?: Principal }>()?.principal;
		return new Observable((subscriber) => store.run({ principal }, () => next.handle().subscribe(subscriber)));
	}
}
