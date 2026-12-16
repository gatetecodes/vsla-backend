import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './auth.guard.js';
import { ScopeService } from './scope.service.js';
import { TokenService } from './token.service.js';

@Global()
@Module({
	providers: [TokenService, ScopeService, { provide: APP_GUARD, useClass: AuthGuard }],
	exports: [TokenService, ScopeService],
})
export class AuthModule {}
