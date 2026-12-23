// The day turning while the app stays in memory: iOS keeps it there for days, with its
// timers frozen, so the store is driven here by moving the clock and by the events the app
// gets when it comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDayKey, msToNextDay, nightIsOver } from '$lib/today';

const HOUR = 3_600_000;
const originalTz = process.env.TZ;
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
	if (originalTz === undefined) delete process.env.TZ;
	else process.env.TZ = originalTz;
});

describe('the local day', () => {
	it('is the phone’s day, not the UTC one', () => {
		process.env.TZ = 'Asia/Bangkok';
		expect(localDayKey(new Date('2026-12-23T16:59:59Z'))).toBe('2026-12-23'); // 23:59:59
		expect(localDayKey(new Date('2026-12-23T17:00:00Z'))).toBe('2026-12-24'); // midnight
		expect(localDayKey(new Date('2026-12-23T23:00:00Z'))).toBe('2026-12-24'); // 06:00
	});
	it('pads, so that keys compare', () => {
		expect(localDayKey(new Date(2026, 0, 5, 9))).toBe('2026-01-05');
	});
	it('counts to the next local midnight, also on the nights the clocks change', () => {
		process.env.TZ = 'America/New_York';
		expect(msToNextDay(new Date(2026, 11, 23, 22, 30))).toBe(1.5 * HOUR);
		expect(msToNextDay(new Date(2026, 11, 31, 0, 0))).toBe(24 * HOUR); // over the year's end
		expect(msToNextDay(new Date(2026, 2, 8, 0, 0))).toBe(23 * HOUR); // forward
		expect(msToNextDay(new Date(2026, 10, 1, 0, 0))).toBe(25 * HOUR); // back
	});
});

describe('the day store', () => {
	let doc: EventTarget & { visibilityState: string };
	let win: EventTarget;
	async function load() {
		vi.resetModules();
		return (await import('$lib/stores/today.svelte')).today;
	}
	/** Time passes with the app frozen: the clock moves on and no timer fires. */
	const frozenUntil = (at: Date) => vi.setSystemTime(at);
	function show(state: 'visible' | 'hidden') {
		doc.visibilityState = state;
		doc.dispatchEvent(new Event('visibilitychange'));
	}
	beforeEach(() => {
		doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
		win = new EventTarget();
		vi.stubGlobal('document', doc);
		vi.stubGlobal('window', win);
		vi.useFakeTimers({ now: new Date(2026, 11, 23, 22, 0) });
	});

	it('turns at midnight with the app open, and again the night after', async () => {
		const today = await load();
		expect(today.key).toBe('2026-12-23');
		vi.advanceTimersByTime(2 * HOUR - 1);
		expect(today.key).toBe('2026-12-23');
		vi.advanceTimersByTime(1);
		expect(today.key).toBe('2026-12-24');
		expect(localDayKey(today.date)).toBe('2026-12-24');
		vi.advanceTimersByTime(24 * HOUR);
		expect(today.key).toBe('2026-12-25');
	});

	it('turns when the app is opened in the morning after a night in memory', async () => {
		const today = await load();
		show('hidden');
		frozenUntil(new Date(2026, 11, 24, 7, 15));
		show('visible');
		expect(today.key).toBe('2026-12-24');
		expect(today.date.getHours()).toBe(7);
		// the midnight timer is set again from the real time, not left where it froze
		vi.advanceTimersByTime(16.75 * HOUR);
		expect(today.key).toBe('2026-12-25');
	});

	it('turns when the page is brought back from the browser’s cache', async () => {
		const today = await load();
		frozenUntil(new Date(2026, 11, 24, 7, 15));
		win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
		expect(today.key).toBe('2026-12-24');
	});

	it('keeps the same Date object all day, so nothing is worked out again for nothing', async () => {
		const today = await load();
		const before = today.date;
		show('hidden');
		frozenUntil(new Date(2026, 11, 23, 23, 0));
		show('visible');
		expect(today.date).toBe(before);
	});

	it('is() answers from the clock, before the store has heard of the new day', async () => {
		const today = await load();
		expect(today.is('2026-12-23')).toBe(true);
		frozenUntil(new Date(2026, 11, 24, 7, 15)); // opened, but the event has yet to come
		expect(today.is('2026-12-23')).toBe(false);
		expect(today.is('2026-12-24')).toBe(true);
		expect(today.is('')).toBe(false);
	});

	it('loads where there is no page, and leaves no timer running', async () => {
		vi.stubGlobal('document', undefined);
		vi.stubGlobal('window', undefined);
		const today = await load();
		expect(today.key).toBe('2026-12-23');
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('nightIsOver', () => {
	const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);
	it('what was read in the small hours is last night’s from four on', () => {
		expect(nightIsOver(at(24, 0, 10).getTime(), at(24, 3, 59))).toBe(false);
		expect(nightIsOver(at(24, 0, 10).getTime(), at(24, 4))).toBe(true);
		expect(nightIsOver(at(24, 0, 10).getTime(), at(24, 23))).toBe(true);
	});
	it('what was read this morning is this morning’s all day', () => {
		expect(nightIsOver(at(24, 4).getTime(), at(24, 23, 59))).toBe(false);
		expect(nightIsOver(at(24, 7).getTime(), at(24, 9))).toBe(false);
	});
});
