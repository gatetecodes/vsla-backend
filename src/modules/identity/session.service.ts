import { BadRequestException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { decodeJwt, decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import type { z } from 'zod';
import { DUMMY_PASSWORD_HASH, hashPassword, normaliseEmail, verifyPassword } from '../../common/auth/credentials.js';
import type { Principal, Role } from '../../common/auth/principal.js';
import { ScopeService } from '../../common/auth/scope.service.js';
import { ACCESS_TTL, TokenService } from '../../common/auth/token.service.js';
import { matchTotp, newTotpSecret, otpauthUri } from '../../common/auth/totp.js';
import { newId } from '../../common/ids.js';
import { normalisePhone } from '../../common/phone.js';
import { PiiService } from '../../common/pii.service.js';
import type { Env } from '../../config/env.js';
import { TenantDb, type Tx } from '../../database/database.module.js';
import { devices, groups, tenants, users } from '../../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { REDIS } from '../health/redis.provider.js';
import { type CodeKeys, codeKeys, consumeCode } from './codes.js';
import {
	type activateRequestSchema,
	type activateResponseSchema,
	type loginRequestSchema,
	type loginResponseSchema,
	PORTAL_ROLES,
	type setupRequestSchema,
	type tokenResponseSchema,
} from './identity.schemas.js';
import { tenantProfile } from './tenant-profile.js';

type LoginResponse = z.infer<typeof loginResponseSchema>;

const SECONDS = { '15m': 900, '8h': 28_800 } as const;
/** Device clocks are often wrong; assertions may be this far off, and their ids are remembered twice as long. */
const ASSERTION_CLOCK_TOLERANCE_S = 12 * 3600;
const ASSERTION_MAX_LIFETIME_S = 600;
export const TOKEN_AUDIENCE = 'vsla-api:token';

const fail = (code: string, message: string) => new UnauthorizedException({ code, message });

@Injectable()
export class SessionService {
	private readonly keys: CodeKeys;

	constructor(
		private readonly db: TenantDb,
		private readonly tokens: TokenService,
		private readonly scope: ScopeService,
		private readonly audit: AuditService,
		private readonly pii: PiiService,
		@Inject(REDIS) private readonly redis: Redis,
		config: ConfigService<Env, true>,
	) {
		this.keys = codeKeys(Buffer.from(String(config.get('PII_KEY')), 'base64'));
	}

	/** First sign-in on a phone (screen 02): phone + code from staff, and the public half of a key made on the phone. */
	async activate(req: z.infer<typeof activateRequestSchema>): Promise<z.infer<typeof activateResponseSchema>> {
		if (Buffer.from(req.publicKey, 'base64url').length !== 32) throw new BadRequestException({ code: 'invalid_key' });
		const used = await this.db.directory.transaction(async (tx) => {
			// The app sends the full number; a local one ("0788…") is read in each tenant's country.
			const countries = (await tx.selectDistinct({ country: tenants.country }).from(tenants)).map((t) => t.country);
			const readings = [normalisePhone(req.phone), ...countries.map((c) => normalisePhone(req.phone, c))];
			return consumeCode(tx, this.keys, 'device', [...new Set(readings.filter((r): r is string => r !== null))], req.code);
		});
		if (!used.ok)
			throw new BadRequestException({ code: used.reason, message: 'The code is wrong, used or expired. Ask staff for a new one.' });

		return this.db.run(used.tenantId, async (tx) => {
			const [user] = await tx
				.select()
				.from(users)
				.where(and(eq(users.id, used.userId), eq(users.status, 'active')));
			if (!user) throw new BadRequestException({ code: 'invalid_code' });
			// Re-activating on the same phone (a forgotten PIN, a reinstall) replaces the earlier registration.
			await tx
				.update(devices)
				.set({ status: 'replaced', revokedAt: new Date() })
				.where(and(eq(devices.userId, user.id), eq(devices.installId, req.installId), eq(devices.status, 'active')));
			const deviceId = newId();
			await tx.insert(devices).values({
				id: deviceId,
				tenantId: used.tenantId,
				userId: user.id,
				installId: req.installId,
				label: req.label,
				publicKey: req.publicKey,
				appVersion: req.appVersion,
				lastSeenAt: new Date(),
			});
			await this.audit.record(tx, {
				tenantId: used.tenantId,
				actorUserId: user.id,
				action: 'device.activate',
				entity: 'device',
				entityId: deviceId,
			});
			const principal: Principal = { userId: user.id, tenantId: used.tenantId, role: user.role as Role, deviceId };
			return {
				deviceId,
				accessToken: await this.tokens.sign(principal, ACCESS_TTL.device),
				expiresIn: SECONDS[ACCESS_TTL.device],
				serverTime: new Date().toISOString(),
				user: { id: user.id, name: user.name, role: user.role },
				tenant: await this.profile(tx, used.tenantId),
				groups: await this.groupsOf(tx, principal),
			};
		});
	}

	/** A fresh access token for a registered device, from an assertion signed with its key. Works for any user on a shared phone. */
	async deviceToken(assertion: string): Promise<z.infer<typeof tokenResponseSchema>> {
		let deviceId: string;
		let tenantId: string;
		try {
			deviceId = String(decodeProtectedHeader(assertion).kid ?? '');
			tenantId = String(decodeJwt(assertion).tid ?? '');
		} catch {
			throw fail('invalid_assertion', 'Malformed assertion.');
		}
		const isUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);
		if (!isUuid(deviceId) || !isUuid(tenantId)) throw fail('invalid_assertion', 'Malformed assertion.');

		return this.db.run(tenantId, async (tx) => {
			const [row] = await tx
				.select({ device: devices, user: users })
				.from(devices)
				.innerJoin(users, eq(users.id, devices.userId))
				.where(eq(devices.id, deviceId));
			if (!row?.device.publicKey) throw fail('invalid_assertion', 'Unknown device.');
			if (row.device.status !== 'active' || row.user.status !== 'active')
				throw fail('device_revoked', 'This device was signed out by staff.');

			const key = await importJWK({ kty: 'OKP', crv: 'Ed25519', x: row.device.publicKey }, 'EdDSA');
			let claims: { iat?: number; exp?: number; jti?: string };
			try {
				({ payload: claims } = await jwtVerify(assertion, key, {
					algorithms: ['EdDSA', 'Ed25519'],
					audience: TOKEN_AUDIENCE,
					issuer: deviceId,
					subject: row.user.id,
					clockTolerance: ASSERTION_CLOCK_TOLERANCE_S,
					requiredClaims: ['iat', 'exp', 'jti'],
				}));
			} catch {
				throw fail('invalid_assertion', 'The device signature did not verify.');
			}
			if ((claims.exp ?? 0) - (claims.iat ?? 0) > ASSERTION_MAX_LIFETIME_S) throw fail('invalid_assertion', 'Assertion lives too long.');
			const fresh = await this.redis.set(`vsla:assertion:${deviceId}:${claims.jti}`, '1', 'EX', ASSERTION_CLOCK_TOLERANCE_S * 2, 'NX');
			if (fresh !== 'OK') throw fail('invalid_assertion', 'Assertion already used.');

			await tx.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.id, deviceId));
			const principal: Principal = { userId: row.user.id, tenantId, role: row.user.role as Role, deviceId };
			return {
				accessToken: await this.tokens.sign(principal, ACCESS_TTL.device),
				expiresIn: SECONDS[ACCESS_TTL.device],
				serverTime: new Date().toISOString(),
			};
		});
	}

	/** Portal sign-in: email and password, then the authenticator code (enrolled on first sign-in). */
	async login(req: z.infer<typeof loginRequestSchema>): Promise<LoginResponse> {
		const tenant = await this.tenantByCode(req.tenantCode);
		const result = await this.db.run(tenant.id, async (tx): Promise<LoginResponse | 'failed'> => {
			const user = await this.portalUser(tx, req.email);
			const ok = await verifyPassword(req.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
			if (!user || !ok) {
				// Committed before the error is thrown, so failed attempts stay in the audit log.
				if (user)
					await this.audit.record(tx, {
						tenantId: tenant.id,
						actorUserId: user.id,
						action: 'auth.login_failed',
						entity: 'user',
						entityId: user.id,
					});
				return 'failed';
			}
			if (!user.totpEnabledAt || !user.totpSecret) return this.startEnrolment(tx, tenant, user);
			if (!req.totp) return { status: 'totp_required' };
			await this.checkTotp(tx, user, req.totp);
			return this.signedIn(tx, tenant, user);
		});
		if (result === 'failed') throw fail('invalid_credentials', 'Wrong email or password.');
		return result;
	}

	/** First portal visit: the code from an admin sets the password; TOTP enrolment follows. */
	async setup(req: z.infer<typeof setupRequestSchema>): Promise<LoginResponse> {
		const tenant = await this.tenantByCode(req.tenantCode);
		const used = await this.db.directory.transaction((tx) => consumeCode(tx, this.keys, 'portal', [req.email], req.code));
		if (!used.ok || used.tenantId !== tenant.id) {
			throw new BadRequestException({ code: used.ok ? 'invalid_code' : used.reason, message: 'The code is wrong, used or expired.' });
		}
		return this.db.run(tenant.id, async (tx) => {
			const [user] = await tx
				.select()
				.from(users)
				.where(and(eq(users.id, used.userId), eq(users.status, 'active')));
			if (!user || !PORTAL_ROLES.includes(user.role as never)) throw new BadRequestException({ code: 'invalid_code' });
			// A new password also resets the authenticator: setup is the recovery path for a lost phone too.
			const fresh = { ...user, passwordHash: await hashPassword(req.password), totpEnabledAt: null, totpSecret: null };
			await tx
				.update(users)
				.set({ passwordHash: fresh.passwordHash, totpEnabledAt: null, totpSecret: null, totpLastStep: null })
				.where(eq(users.id, user.id));
			await this.audit.record(tx, {
				tenantId: tenant.id,
				actorUserId: user.id,
				action: 'auth.password_set',
				entity: 'user',
				entityId: user.id,
			});
			return this.startEnrolment(tx, tenant, fresh);
		});
	}

	async confirmTotp(enrolToken: string, totp: string): Promise<LoginResponse> {
		let p: Principal;
		try {
			p = await this.tokens.verifyEnrol(enrolToken);
		} catch {
			throw fail('invalid_enrolment', 'Start again from sign-in.');
		}
		return this.db.run(p.tenantId, async (tx) => {
			const [user] = await tx
				.select()
				.from(users)
				.where(and(eq(users.id, p.userId), eq(users.status, 'active')));
			if (!user?.totpSecret) throw fail('invalid_enrolment', 'Start again from sign-in.');
			await this.checkTotp(tx, user, totp);
			await tx.update(users).set({ totpEnabledAt: new Date() }).where(eq(users.id, user.id));
			await this.audit.record(tx, {
				tenantId: p.tenantId,
				actorUserId: user.id,
				action: 'auth.totp_enrolled',
				entity: 'user',
				entityId: user.id,
			});
			const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, p.tenantId));
			if (!tenant) throw fail('invalid_enrolment', 'Start again from sign-in.');
			return this.signedIn(tx, tenant, user);
		});
	}

	async profile(tx: Tx, tenantId: string) {
		const [t] = await tx.select().from(tenants).where(eq(tenants.id, tenantId));
		if (!t) throw new UnauthorizedException();
		return tenantProfile(t);
	}

	async groupsOf(tx: Tx, p: Principal) {
		const ids = await this.scope.groupIds(tx, p);
		if (!ids.length) return [];
		return tx.select({ id: groups.id, name: groups.name }).from(groups).where(inArray(groups.id, ids)).orderBy(groups.name);
	}

	private async tenantByCode(code: string) {
		const [t] = await this.db.directory.select().from(tenants).where(eq(tenants.code, code.trim().toUpperCase()));
		if (!t) throw fail('invalid_credentials', 'Wrong organisation, email or password.');
		return t;
	}

	private async portalUser(tx: Tx, email: string) {
		const [user] = await tx
			.select()
			.from(users)
			.where(
				and(
					eq(users.email, normaliseEmail(email)),
					eq(users.status, 'active'),
					inArray(users.role, [...PORTAL_ROLES]),
					sql`${users.passwordHash} is not null`,
				),
			);
		return user;
	}

	private async startEnrolment(tx: Tx, tenant: typeof tenants.$inferSelect, user: typeof users.$inferSelect): Promise<LoginResponse> {
		const secret = newTotpSecret();
		await tx
			.update(users)
			.set({ totpSecret: this.pii.encrypt(secret), totpEnabledAt: null, totpLastStep: null })
			.where(eq(users.id, user.id));
		return {
			status: 'totp_enrolment',
			enrolToken: await this.tokens.signEnrol({ userId: user.id, tenantId: tenant.id, role: user.role as Role }),
			otpauthUri: otpauthUri(secret, tenantProfile(tenant).branding.displayName, user.email ?? user.name),
			secret,
		};
	}

	private async checkTotp(tx: Tx, user: typeof users.$inferSelect, code: string) {
		const secret = user.totpSecret ? this.pii.decrypt(user.totpSecret) : null;
		const step = secret ? matchTotp(secret, code) : null;
		if (step === null || (user.totpLastStep !== null && step <= user.totpLastStep)) {
			throw fail('invalid_totp', 'The authenticator code is wrong or already used.');
		}
		await tx.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id));
	}

	private async signedIn(tx: Tx, tenant: typeof tenants.$inferSelect, user: typeof users.$inferSelect): Promise<LoginResponse> {
		await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
		await this.audit.record(tx, { tenantId: tenant.id, actorUserId: user.id, action: 'auth.login', entity: 'user', entityId: user.id });
		return {
			status: 'ok',
			accessToken: await this.tokens.sign({ userId: user.id, tenantId: tenant.id, role: user.role as Role }, ACCESS_TTL.portal),
			expiresIn: SECONDS[ACCESS_TTL.portal],
			user: { id: user.id, name: user.name, role: user.role },
			tenant: tenantProfile(tenant),
		};
	}
}
