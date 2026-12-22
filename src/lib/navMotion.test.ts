import { describe, it, expect } from 'vitest';
import { navDirection, navMotion, shouldAnimateNav, wantsLightHaptic } from '$lib/navMotion';

describe('navDirection', () => {
	it('moves back only for a history step backwards', () => {
		expect(navDirection('popstate', -1)).toBe('back');
		expect(navDirection('popstate', -3)).toBe('back');
		expect(navDirection('popstate', 1)).toBe('forward');
		expect(navDirection('popstate', undefined)).toBe('forward');
		expect(navDirection('link', undefined)).toBe('forward');
		expect(navDirection('goto', -1)).toBe('forward');
	});
});

describe('shouldAnimateNav', () => {
	it('skips same-screen changes and leaving the app', () => {
		expect(shouldAnimateNav('/', '/history')).toBe(true);
		expect(shouldAnimateNav(null, '/')).toBe(true);
		expect(shouldAnimateNav('/picker', '/picker')).toBe(false);
		expect(shouldAnimateNav('/', null)).toBe(false);
	});
});

describe('wantsLightHaptic', () => {
	const el = (matches: boolean) => ({ closest: () => (matches ? {} : null) });
	it('asks the element whether it sits inside a ticking control', () => {
		expect(wantsLightHaptic(el(true) as unknown as EventTarget)).toBe(true);
		expect(wantsLightHaptic(el(false) as unknown as EventTarget)).toBe(false);
	});
	it('ticks for the status-column timer\'s small controls (not for its Done and Stop, which log a set)', () => {
		const inside = (cls: string) => ({ closest: (sel: string) => (sel.split(',').map((x) => x.trim()).includes(cls) ? {} : null) });
		expect(wantsLightHaptic(inside('.workout-timer-tick') as unknown as EventTarget)).toBe(true);
		expect(wantsLightHaptic(inside('.workout-timer-main') as unknown as EventTarget)).toBe(false);
	});
	it('ignores targets that are not elements', () => {
		expect(wantsLightHaptic(null)).toBe(false);
		expect(wantsLightHaptic({} as EventTarget)).toBe(false);
	});
});

describe('navMotion', () => {
	it('comes in from the right going forward and from the left going back', () => {
		expect(navMotion('forward', false).keyframes[0]).toEqual({ opacity: 0, transform: 'translateX(24px)' });
		expect(navMotion('back', false).keyframes[0]).toEqual({ opacity: 0, transform: 'translateX(-24px)' });
		expect(navMotion('forward', false).keyframes[1]).toEqual({ opacity: 1, transform: 'translateX(0)' });
	});
	it('only fades with Reduce Motion on, and leaves nothing behind either way', () => {
		const reduced = navMotion('forward', true);
		expect(reduced.keyframes.some((k) => 'transform' in k)).toBe(false);
		expect(reduced.options.fill).toBeUndefined();
		expect(navMotion('back', false).options.fill).toBeUndefined();
	});
});
