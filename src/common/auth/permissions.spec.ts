import { describe, expect, it } from 'vitest';
import { ELIGIBLE, GUIDE, holds, outside, permissionsOf, resolvePermissions } from './permissions.js';

describe('permissions', () => {
	it('follows FG §3 until a tenant changes it, with the whole catalogue as the limit', () => {
		expect(resolvePermissions(undefined)).toEqual({ limits: ELIGIBLE, grants: GUIDE });
		expect(GUIDE['users.view']).toEqual(['field_officer']);
		expect(GUIDE['users.add']).toEqual([]);
	});

	it('keeps grants inside limits and limits inside the catalogue, whatever was stored', () => {
		const r = resolvePermissions({
			limits: { 'users.add': [], 'users.view': ['programme_staff', 'field_officer'], 'codes.issue': ['programme_staff'] },
			grants: { 'users.add': ['field_officer'], 'users.view': ['programme_staff'] },
		});
		expect(r.limits['users.add']).toEqual([]);
		expect(r.grants['users.add']).toEqual([]);
		// Programme staff were never eligible to give codes: a stored limit cannot widen the catalogue.
		expect(r.limits['codes.issue']).toEqual([]);
		expect(r.grants['users.view']).toEqual(['programme_staff']);
	});

	it('survives a damaged setting by falling back to the guide', () => {
		expect(resolvePermissions({ grants: 'nonsense', limits: 3 })).toEqual({ limits: ELIGIBLE, grants: GUIDE });
		expect(resolvePermissions({ grants: { 'users.add': ['champion'] } }).grants).toEqual(GUIDE);
	});

	it('names what falls outside the bounds', () => {
		expect(outside({ 'users.add': ['field_officer', 'programme_staff'] }, ELIGIBLE)).toEqual(['users.add: programme_staff']);
		expect(outside({ 'users.view': ['programme_staff'] }, ELIGIBLE)).toEqual([]);
	});

	it('gives administrators everything and others what is granted', () => {
		expect(holds({ role: 'admin' }, 'users.add', GUIDE)).toBe(true);
		expect(holds({ role: 'platform_admin' }, 'groups.assign_officer', GUIDE)).toBe(true);
		expect(holds({ role: 'champion' }, 'users.view', GUIDE)).toBe(false);
		expect(permissionsOf({ role: 'field_officer' }, GUIDE)).toEqual(['users.view']);
		expect(permissionsOf({ role: 'programme_staff' }, GUIDE)).toEqual([]);
	});
});
