import { describe, expect, it } from 'vitest';
import { RAIL_ICON, RAIL_MIN_INSET, railFits, railSection, railShownOn } from './statusRail';

const duo = { native: true, foldable: true, left: 0, right: 84 };

describe('railFits: the status column, read from the insets', () => {
	it('fits the Duo folded and unfolded (84pt on the right, nothing on the left)', () => {
		expect(railFits(duo)).toBe(true);
		expect(railFits({ ...duo, native: false })).toBe(true); // the faked shell (gates, e2e)
	});
	it('not on the Duo with its status area at the top', () => {
		expect(railFits({ ...duo, right: 0 })).toBe(false);
	});
	it('not in iPhone landscape: both sides are inset, the notch and its mirror', () => {
		expect(railFits({ native: true, foldable: false, left: 62, right: 62 })).toBe(false);
		expect(railFits({ native: true, foldable: false, left: 59, right: 59 })).toBe(false);
	});
	it('not when the column is on the LEFT (a Duo turned the other way)', () => {
		expect(railFits({ ...duo, left: 84, right: 0 })).toBe(false);
	});
	it('not in a browser, and not for a narrow right inset', () => {
		expect(railFits({ ...duo, native: false, foldable: false })).toBe(false);
		expect(railFits({ ...duo, right: RAIL_MIN_INSET - 1 })).toBe(false);
		expect(railFits({ ...duo, right: RAIL_MIN_INSET })).toBe(true);
	});
	it('a sliver on the left (rounding) still counts as nothing', () => {
		expect(railFits({ ...duo, left: 0.5 })).toBe(true);
		expect(railFits({ ...duo, left: 1 })).toBe(false);
	});
});

describe('railShownOn: it steps aside for tasks', () => {
	it('shows on the section screens and their details', () => {
		for (const p of ['/', '', '/trends', '/trends/muscles', '/trends/progression', '/trends/backup', '/history', '/history/abc', '/settings', '/privacy', '/template/abc', '/template/abc/progression'])
			expect(railShownOn(p), p).toBe(true);
	});
	it('hides in the live workout and every form', () => {
		for (const p of ['/workout', '/workout/', '/quick', '/picker', '/exercise/new', '/template/abc/edit', '/template/new/edit', '/history/abc/edit', '/whoop/callback'])
			expect(railShownOn(p), p).toBe(false);
	});
});

describe('railSection: where you are', () => {
	it('Home and the templates are Workouts — the iOS app starts at an empty path', () => {
		expect(railSection('/')).toBe('workouts');
		expect(railSection('')).toBe('workouts');
		expect(railSection('/template/abc')).toBe('workouts');
		expect(railSection('/template/abc/progression')).toBe('workouts');
	});
	it('Trends, History and Settings, trailing slashes or not', () => {
		expect(railSection('/trends')).toBe('trends');
		expect(railSection('/trends/')).toBe('trends');
		expect(railSection('/trends/muscles')).toBe('trends');
		expect(railSection('/history')).toBe('history');
		expect(railSection('/history/abc')).toBe('history');
		expect(railSection('/settings')).toBe('settings');
	});
	it('Backup & restore and Privacy belong to Settings, where they are opened', () => {
		expect(railSection('/trends/backup')).toBe('settings');
		expect(railSection('/privacy')).toBe('settings');
	});
	it('look-alike paths and screens of no section mark nothing', () => {
		for (const p of ['/templates', '/trendsy', '/historyx', '/settingsx', '/exercise/abc', '/unknown'])
			expect(railSection(p), p).toBeNull();
	});
	it('every section has its glyph', () => {
		expect(Object.keys(RAIL_ICON).sort()).toEqual(['history', 'settings', 'trends', 'workouts']);
	});
});
