import { Global, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { RequestContextInterceptor } from '../request-context.js';
import { AuthGuard } from './auth.guard.js';
import { ScopeService } from './scope.service.js';
import { TokenService } from './token.service.js';

@Global()
@Module({
	providers: [
		TokenService,
		ScopeService,
		{ provide: APP_GUARD, useClass: AuthGuard },
		{ provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
	],
	exports: [TokenService, ScopeService],
})
export class AuthModule {}
