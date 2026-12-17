import type { tenants } from '../../database/schema/index.js';
import { tenantProfile } from './tenant-profile.js';

const tenant = (settings: object): typeof tenants.$inferSelect => ({
	id: '0193a000-0000-7000-8000-000000000001',
	code: 'ACME',
	name: 'Acme Savings',
	country: 'RW',
	currency: 'RWF',
	locales: ['rw', 'en'],
	methodologyPack: 'vsla-standard',
	settings,
	createdAt: new Date(),
});

describe('tenant profile', () => {
	it('names the dashboard in the tenant’s own words when it sets them', () => {
		const p = tenantProfile(tenant({ branding: { dashboardTitle: 'Adaptive Management' } }));
		expect(p.branding).toMatchObject({ displayName: 'Acme Savings', dashboardTitle: 'Adaptive Management' });
	});

	it('leaves the title out when the tenant has none, or a blank one', () => {
		expect(tenantProfile(tenant({})).branding).not.toHaveProperty('dashboardTitle');
		const blank = tenantProfile(tenant({ branding: { dashboardTitle: '  ', logoOnDarkUrl: 'data:image/svg+xml;base64,PHN2Zy8+' } }));
		expect(blank.branding).not.toHaveProperty('dashboardTitle');
		expect(blank.branding.logoOnDarkUrl).toBeDefined();
	});
});
