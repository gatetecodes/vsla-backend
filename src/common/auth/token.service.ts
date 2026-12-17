import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type JWTPayload, jwtVerify, SignJWT } from 'jose';
import type { Env } from '../../config/env.js';
import { type Principal, ROLES, type Role } from './principal.js';

/** Lifetimes: the app refreshes with a device-key assertion; portal staff sign in again after a working day. */
export const ACCESS_TTL = { device: '15m', portal: '8h', enrol: '10m' } as const;

/**
 * Access tokens (HS256, server-only secret). App tokens carry the device registration (`did`) and are minted only from
 * an assertion signed with that device's key (SessionService); portal tokens follow password and TOTP. Enrolment
 * tokens are scoped to setting up TOTP and are refused everywhere else.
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
		return new SignJWT({
			tid: p.tenantId,
			role: p.role,
			...(p.deviceId ? { did: p.deviceId } : {}),
			...(p.platformTenantId ? { plt: p.platformTenantId } : {}),
		})
			.setProtectedHeader({ alg: 'HS256' })
			.setSubject(p.userId)
			.setIssuer(this.issuer)
			.setIssuedAt()
			.setExpirationTime(ttl)
			.sign(this.key);
	}

	/** Proves password (or setup code) was checked, for the TOTP enrolment step only. */
	signEnrol(p: Principal): Promise<string> {
		return new SignJWT({ tid: p.tenantId, role: p.role, scope: 'totp_enrol' })
			.setProtectedHeader({ alg: 'HS256' })
			.setSubject(p.userId)
			.setIssuer(this.issuer)
			.setIssuedAt()
			.setExpirationTime(ACCESS_TTL.enrol)
			.sign(this.key);
	}

	async verifyEnrol(token: string): Promise<Principal> {
		const { payload } = await jwtVerify(token, this.key, { issuer: this.issuer, algorithms: ['HS256'] });
		if (payload.scope !== 'totp_enrol') throw new Error('not an enrolment token');
		return this.principal(payload);
	}

	async verify(token: string): Promise<Principal> {
		const { payload } = await jwtVerify(token, this.key, { issuer: this.issuer, algorithms: ['HS256'] });
		if (payload.scope !== undefined) throw new Error('scoped token');
		return this.principal(payload);
	}

	private principal(payload: JWTPayload): Principal {
		const role = payload.role as Role;
		if (!payload.sub || typeof payload.tid !== 'string' || !ROLES.includes(role)) throw new Error('malformed token');
		return {
			userId: payload.sub,
			tenantId: payload.tid,
			role,
			...(typeof payload.did === 'string' ? { deviceId: payload.did } : {}),
			...(typeof payload.plt === 'string' ? { platformTenantId: payload.plt } : {}),
		};
	}
}
