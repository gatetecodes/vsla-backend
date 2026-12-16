import { validateEnv } from './env.js';

const base = { DATABASE_URL: 'postgres://u@localhost/db', JWT_SECRET: 's'.repeat(32), PII_KEY: Buffer.alloc(32).toString('base64') };

describe('validateEnv', () => {
	it('fills defaults', () => {
		expect(validateEnv(base)).toMatchObject({ PORT: 3000, SMS_ADAPTER: 'dry_run', ENABLE_DEV_AUTH: false });
	});

	it('refuses dev auth in production', () => {
		expect(() => validateEnv({ ...base, NODE_ENV: 'production', ENABLE_DEV_AUTH: 'true' })).toThrow(/ENABLE_DEV_AUTH/);
	});

	it('refuses a short PII key', () => {
		expect(() => validateEnv({ ...base, PII_KEY: 'c2hvcnQ=' })).toThrow(/PII_KEY/);
	});

	it('treats empty variables as unset, as Coolify passes them', () => {
		expect(validateEnv({ ...base, R2_WORKER_URL: '', R2_KEY_PREFIX: '', ENABLE_DEV_AUTH: '' })).toMatchObject({
			R2_KEY_PREFIX: 'vsla',
			ENABLE_DEV_AUTH: false,
		});
	});

	it('allows the Vite dev server by default in development and no browser origin in production', () => {
		expect(validateEnv(base).CORS_ORIGINS).toEqual(['http://localhost:5173']);
		expect(validateEnv({ ...base, NODE_ENV: 'production', CORS_ORIGINS: '' }).CORS_ORIGINS).toEqual([]);
		expect(validateEnv({ ...base, CORS_ORIGINS: 'https://a.rw, https://b.rw' }).CORS_ORIGINS).toEqual(['https://a.rw', 'https://b.rw']);
	});
});
