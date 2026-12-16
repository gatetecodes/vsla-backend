import { z } from 'zod';

const base64Key = z
	.string()
	.refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded (openssl rand -base64 32)');

export const envSchema = z.object({
	NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
	PORT: z.coerce.number().int().default(3000),
	/** The app's login role; a member of vsla_app, so row-level security applies. */
	DATABASE_URL: z.url(),
	REDIS_URL: z.url().default('redis://localhost:6379'),
	/** HS256 secret for access tokens in development. Production uses device-bound keys (see README, Identity). */
	JWT_SECRET: z.string().min(32),
	JWT_ISSUER: z.string().default('vsla-api'),
	/** Data key for personal fields until OpenBao is wired in. Never reuse across tenants in production. */
	PII_KEY: base64Key,
	CORS_ORIGINS: z
		.string()
		.default('http://localhost:5173')
		.transform((v) => v.split(',').map((s) => s.trim())),
	/** Lowest app version allowed to sync; older devices get a clear upgrade message. */
	MIN_APP_VERSION: z.string().default('0.1.0'),
	/** Your existing Cloudflare Worker in front of R2. Non-personal files only (audio packs, branding). */
	R2_WORKER_URL: z.url().optional(),
	R2_WORKER_SECRET: z.string().optional(),
	R2_KEY_PREFIX: z.string().default('vsla'),
	/** dry_run records what would have been sent; a provider adapter is added when RDI funds SMS. */
	SMS_ADAPTER: z.enum(['dry_run']).default('dry_run'),
	ENABLE_DEV_AUTH: z
		.enum(['true', 'false'])
		.default('false')
		.transform((v) => v === 'true'),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
	const parsed = envSchema.safeParse(raw);
	if (!parsed.success) {
		const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
		throw new Error(`Invalid environment:\n${lines}`);
	}
	if (parsed.data.NODE_ENV === 'production' && parsed.data.ENABLE_DEV_AUTH) {
		throw new Error('ENABLE_DEV_AUTH must be false in production');
	}
	return parsed.data;
}
