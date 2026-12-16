import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Public } from '../../common/auth/decorators.js';
import {
	activateRequestSchema,
	activateResponseSchema,
	loginRequestSchema,
	loginResponseSchema,
	setupRequestSchema,
	tokenRequestSchema,
	tokenResponseSchema,
	totpConfirmRequestSchema,
} from './identity.schemas.js';
import { SessionService } from './session.service.js';

/** Brute-force guard on top of the per-code attempt limit and the password hash cost. */
const STRICT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('v1/auth')
@Public()
export class AuthController {
	constructor(private readonly sessions: SessionService) {}

	/** App, screen 02: phone number and the 6-digit code from staff register this phone for the user. */
	@Post('activate')
	@HttpCode(200)
	@Throttle(STRICT)
	@ApiOkResponse({ standardSchema: activateResponseSchema })
	activate(@Body({ schema: activateRequestSchema }) body: z.infer<typeof activateRequestSchema>) {
		return this.sessions.activate(body);
	}

	/** App: a new 15-minute access token from an assertion signed with the device key (no stored refresh token). */
	@Post('token')
	@HttpCode(200)
	@Throttle({ default: { limit: 60, ttl: 60_000 } })
	@ApiOkResponse({ standardSchema: tokenResponseSchema })
	token(@Body({ schema: tokenRequestSchema }) body: z.infer<typeof tokenRequestSchema>) {
		return this.sessions.deviceToken(body.assertion);
	}

	/** Portal: email and password, then the authenticator code. */
	@Post('login')
	@HttpCode(200)
	@Throttle(STRICT)
	@ApiOkResponse({ standardSchema: loginResponseSchema })
	login(@Body({ schema: loginRequestSchema }) body: z.infer<typeof loginRequestSchema>) {
		return this.sessions.login(body);
	}

	/** Portal: the 8-digit code from an admin sets (or resets) the password; authenticator enrolment follows. */
	@Post('setup')
	@HttpCode(200)
	@Throttle(STRICT)
	@ApiOkResponse({ standardSchema: loginResponseSchema })
	setup(@Body({ schema: setupRequestSchema }) body: z.infer<typeof setupRequestSchema>) {
		return this.sessions.setup(body);
	}

	@Post('totp/confirm')
	@HttpCode(200)
	@Throttle(STRICT)
	@ApiOkResponse({ standardSchema: loginResponseSchema })
	confirmTotp(@Body({ schema: totpConfirmRequestSchema }) body: z.infer<typeof totpConfirmRequestSchema>) {
		return this.sessions.confirmTotp(body.enrolToken, body.totp);
	}
}
