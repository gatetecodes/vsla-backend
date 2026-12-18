import { z } from 'zod';
import { PERMISSIONS } from '../../common/auth/permissions.js';

const uuid = z.uuid();
const sixDigits = z.string().regex(/^\d{6}$/);

/** The tenant layer the app and portal need before and after sign-in: names, logo, security settings. No personal data. */
export const tenantProfileSchema = z.object({
	id: uuid,
	code: z.string(),
	name: z.string(),
	country: z.string(),
	currency: z.string(),
	locales: z.array(z.string()),
	branding: z.object({
		displayName: z.string(),
		/** For the dark welcome screen. */
		logoOnDarkUrl: z.url().optional(),
		/** For the grey pages (PIN unlock, portal). */
		logoOnLightUrl: z.url().optional(),
		/** The portal dashboard's title in the organisation's own words (RDI: "Adaptive Management"); "Dashboard" without it. */
		dashboardTitle: z.string().optional(),
	}),
	security: z.object({
		/** How long the app may be unlocked with a PIN alone before it must reach the server once. */
		offlineGraceDays: z.number().int(),
		/** Lock the app after this long in the background. */
		autoLockMinutes: z.number().int(),
	}),
	/** Names of the location levels, top first, per locale (Rwanda: Province → Village; rw Intara → Umudugudu). */
	adminLevels: z.array(z.record(z.string(), z.string())),
});
export type TenantProfile = z.infer<typeof tenantProfileSchema>;

export const directorySchema = tenantProfileSchema.extend({ tenantId: uuid });

export const STAFF_ROLES = ['admin', 'programme_staff', 'field_officer', 'champion', 'platform_admin'] as const;
export const PORTAL_ROLES = ['admin', 'programme_staff', 'field_officer', 'platform_admin'] as const;

const userBrief = z.object({ id: uuid, name: z.string(), role: z.string() });
const groupBrief = z.object({ id: uuid, name: z.string() });

// --- App: activation and device tokens ---

export const activateRequestSchema = z.object({
	phone: z.string().min(6).max(20),
	code: sixDigits,
	/** One per app install; every user registered on a shared phone has the same one. */
	installId: uuid,
	/** Ed25519 public key, base64url (32 bytes). The private key never leaves the phone. */
	publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
	label: z.string().max(60).optional(),
	appVersion: z.string().max(20),
});
export const activateResponseSchema = z.object({
	deviceId: uuid,
	accessToken: z.string(),
	expiresIn: z.number().int(),
	serverTime: z.iso.datetime(),
	user: userBrief,
	tenant: tenantProfileSchema,
	groups: z.array(groupBrief),
});

/** A compact JWS (EdDSA) signed with the device key: header kid = deviceId; claims iss = deviceId, sub = userId, tid, aud, iat, exp, jti. */
export const tokenRequestSchema = z.object({ assertion: z.string().max(2000) });
export const tokenResponseSchema = z.object({ accessToken: z.string(), expiresIn: z.number().int(), serverTime: z.iso.datetime() });

// --- Portal: sign-in, account setup, TOTP ---

export const loginRequestSchema = z.object({
	tenantCode: z.string().min(2).max(20),
	email: z.string().max(200),
	password: z.string().max(200),
	totp: sixDigits.optional(),
});
export const setupRequestSchema = z.object({
	tenantCode: z.string().min(2).max(20),
	email: z.string().max(200),
	code: z.string().regex(/^\d{8}$/),
	password: z.string().min(12, 'at least 12 characters').max(200),
});
export const totpConfirmRequestSchema = z.object({ enrolToken: z.string(), totp: sixDigits });

export const loginResponseSchema = z.discriminatedUnion('status', [
	z.object({
		status: z.literal('ok'),
		accessToken: z.string(),
		expiresIn: z.number().int(),
		user: userBrief,
		tenant: tenantProfileSchema,
	}),
	/** Password accepted; ask for the authenticator code and send it again with `totp`. */
	z.object({ status: z.literal('totp_required') }),
	/** Password accepted, no authenticator yet: show the QR code, then confirm with /v1/auth/totp/confirm. */
	z.object({ status: z.literal('totp_enrolment'), enrolToken: z.string(), otpauthUri: z.string(), secret: z.string() }),
]);

// --- Development only ---

export const devTokenRequestSchema = z.object({ tenantCode: z.string(), userId: uuid, deviceId: uuid.optional() });
export const devTokenResponseSchema = z.object({ accessToken: z.string() });

export const meSchema = z.object({
	user: userBrief.optional(),
	tenantId: uuid,
	tenant: tenantProfileSchema,
	groups: z.array(groupBrief),
	groupIds: z.array(uuid),
	/** A platform operator has opened this tenant: `user` is the operator, acting as its administrator. */
	platform: z.boolean(),
	/** What this person may do beyond their role's fixed rights: every permission for administrators, the tenant's grants otherwise. */
	permissions: z.array(z.enum(PERMISSIONS)),
});

// --- Users and devices (portal) ---

export const userSchema = z.object({
	id: uuid,
	name: z.string(),
	role: z.string(),
	email: z.string().nullable(),
	hasPhone: z.boolean(),
	/** The full number (`+250 788 123 456`), for administrators only: they give the codes and help people sign in. */
	phone: z.string().nullable(),
	/** The phone as everyone else sees it, `078 *** 3456`. */
	phoneHint: z.string().nullable(),
	status: z.string(),
	/** A champion's one group; a field officer's portfolio (the groups naming them); empty for everyone else. */
	groupIds: z.array(uuid),
	groups: z.array(groupBrief),
	portal: z.object({ passwordSet: z.boolean(), totpEnabled: z.boolean() }),
	activeDevices: z.number().int(),
	lastLoginAt: z.iso.datetime().nullable(),
	createdAt: z.iso.datetime(),
});
export const usersResponseSchema = z.object({ users: z.array(userSchema) });

export const createUserRequestSchema = z
	.object({
		name: z.string().trim().min(2).max(120),
		role: z.enum(STAFF_ROLES),
		phone: z.string().min(6).max(20).optional(),
		email: z.email().max(200).optional(),
		/** The group a champion runs. Other roles have none here: a field officer is named on each group instead. */
		groupId: uuid.optional(),
	})
	.refine((u) => u.role !== 'champion' || (u.phone && u.groupId), {
		message: 'a champion needs a phone and their group',
		path: ['phone'],
	})
	.refine((u) => u.role === 'champion' || !u.groupId, {
		message: 'only a champion is given a group here; name a field officer on the group',
		path: ['groupId'],
	})
	.refine((u) => !['admin', 'programme_staff', 'platform_admin'].includes(u.role) || u.email, {
		message: 'portal staff need an email',
		path: ['email'],
	})
	.refine((u) => u.role !== 'field_officer' || u.phone || u.email, {
		message: 'a field officer needs a phone or an email',
		path: ['phone'],
	});

export const issueCodeRequestSchema = z.object({ purpose: z.enum(['device', 'portal']) });
export const issueCodeResponseSchema = z.object({
	purpose: z.enum(['device', 'portal']),
	code: z.string(),
	expiresAt: z.iso.datetime(),
	/** Where the code works: the phone (in full for administrators, else `078 *** 3456`) or the work email for a portal code. */
	sentTo: z.string().nullable(),
});

export const deviceSchema = z.object({
	id: uuid,
	userId: uuid,
	userName: z.string(),
	label: z.string().nullable(),
	appVersion: z.string().nullable(),
	status: z.string(),
	lastSeenAt: z.iso.datetime().nullable(),
	lastSyncAt: z.iso.datetime().nullable(),
	pendingRecords: z.number().int().nullable(),
	createdAt: z.iso.datetime(),
	revokedAt: z.iso.datetime().nullable(),
});
export const devicesQuerySchema = z.object({ userId: uuid.optional() });
export const devicesResponseSchema = z.object({ devices: z.array(deviceSchema) });
