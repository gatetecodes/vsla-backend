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
});
