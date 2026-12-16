import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { jwtVerify, SignJWT } from 'jose';
import type { Env } from '../../config/env.js';
import { type Principal, ROLES, type Role } from './principal.js';

/**
 * Short-lived access tokens. Production adds device-bound refresh tokens and request signing
 * with the device key (design: Security controls); this service is where they plug in.
 */
@Injectable()
export class TokenService {
	private readonly key: Uint8Array;
	private readonly issuer: string;

	constructor(config: ConfigService<Env, true>) {
		this.key = new TextEncoder().encode(config.get('JWT_SECRET'));
		this.issuer = config.get('JWT_ISSUER');
	}

	sign(p: Principal, ttl = '15m'): Promise<string> {
		return new SignJWT({ tid: p.tenantId, role: p.role, ...(p.deviceId ? { did: p.deviceId } : {}) })
			.setProtectedHeader({ alg: 'HS256' })
			.setSubject(p.userId)
			.setIssuer(this.issuer)
			.setIssuedAt()
			.setExpirationTime(ttl)
			.sign(this.key);
	}

	async verify(token: string): Promise<Principal> {
		const { payload } = await jwtVerify(token, this.key, { issuer: this.issuer, algorithms: ['HS256'] });
		const role = payload.role as Role;
		if (!payload.sub || typeof payload.tid !== 'string' || !ROLES.includes(role)) throw new Error('malformed token');
		return { userId: payload.sub, tenantId: payload.tid, role, ...(typeof payload.did === 'string' ? { deviceId: payload.did } : {}) };
	}
}
