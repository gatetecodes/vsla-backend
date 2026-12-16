import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { IdentityController } from './identity.controller.js';
import { SessionService } from './session.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

/** Identity and access: phone activation with device keys, portal sign-in with TOTP, users and devices. */
@Module({ controllers: [IdentityController, AuthController, UsersController], providers: [SessionService, UsersService] })
export class IdentityModule {}
