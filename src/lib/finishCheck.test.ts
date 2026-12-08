import { describe, expect, it } from 'vitest';
import { endQuestion, leftRunning, untickedInStarted, IDLE_AFTER_LAST_SET_MS } from '$lib/finishCheck';
import type { LoggedExercise } from '$lib/types';

const ex = (sets: { completed: boolean; kind?: 'warmup' }[]): LoggedExercise => ({
	exerciseId: 'x',
	sets: sets.map((s, index) => ({ index, ...s }))
});

describe('untickedInStarted', () => {
	it('counts working sets left unticked in exercises that were started', () => {
		expect(untickedInStarted([ex([{ completed: true }, { completed: true }, { completed: false }])])).toBe(1);
	});
	it('ignores exercises never started, and skipped warm-ups', () => {
		expect(
			untickedInStarted([
				ex([{ completed: false }, { completed: false }]),
				ex([{ completed: false, kind: 'warmup' }, { completed: true }, { completed: true }])
			])
		).toBe(0);
	});
	it('is zero for an empty or fully logged workout', () => {
		expect(untickedInStarted([])).toBe(0);
		expect(untickedInStarted([ex([{ completed: true }])])).toBe(0);
	});
});

describe('leftRunning', () => {
	const now = Date.UTC(2026, 11, 6, 12);
	it('is true only well after the last set', () => {
		expect(leftRunning(now - IDLE_AFTER_LAST_SET_MS - 1, now)).toBe(true);
		expect(leftRunning(now - 30 * 60_000, now)).toBe(false);
	});
	it('is false when no set was logged', () => {
		expect(leftRunning(0, now)).toBe(false);
	});
});

describe('endQuestion', () => {
	const now = Date.UTC(2026, 11, 8, 12);
	const h = 3600 * 1000;
	const m = 60 * 1000;
	const w = (o: Partial<Parameters<typeof endQuestion>[0]>) => ({ lastSetAtMs: 0, startedAtMs: now - 3 * h, anySetLogged: true, ...o });
	it('offers the last set when it is known and long ago', () => {
		expect(endQuestion(w({ lastSetAtMs: now - 3 * h, startedAtMs: now - 4 * h }), now)).toEqual({ kind: 'lastSet', at: now - 3 * h, afterBreak: false });
		expect(endQuestion(w({ lastSetAtMs: now - 10 * m, startedAtMs: now - 2 * h }), now)).toBeNull();
	});
	it('still offers the last set before the gap when the forgotten one was just ticked', () => {
		// last real set 19:00, app reopened 22:30, the forgotten set ticked, then Finish
		const q = endQuestion(w({ lastSetAtMs: now - 2 * m, idleFromMs: now - 3.5 * h, resumedAtMs: now - 2 * m, startedAtMs: now - 4.5 * h }), now);
		expect(q).toEqual({ kind: 'lastSet', at: now - 3.5 * h, afterBreak: true });
	});
	it('does not ask after a long break that the workout then carried on from', () => {
		expect(endQuestion(w({ lastSetAtMs: now - 5 * m, idleFromMs: now - 4 * h, resumedAtMs: now - 50 * m, startedAtMs: now - 5 * h }), now)).toBeNull();
	});
	it('warns about a long-open workout whose last set time is unknown (an older build)', () => {
		expect(endQuestion(w({ startedAtMs: now - 59 * h }), now)).toEqual({ kind: 'longOpen' });
		expect(endQuestion(w({ startedAtMs: now - 2 * h }), now)).toBeNull();
	});
	it('still warns about an older workout after its forgotten set is ticked', () => {
		expect(endQuestion(w({ lastSetAtMs: now - m, lastSetUnknown: true, startedAtMs: now - 20 * h }), now)).toEqual({ kind: 'longOpen' });
		expect(endQuestion(w({ lastSetAtMs: now - m, lastSetUnknown: false, startedAtMs: now - 20 * h }), now)).toBeNull();
	});
	it('the 15-minute catch-up window is inclusive, and an old last set wins over it', () => {
		const base = { idleFromMs: now - 4 * h, startedAtMs: now - 5 * h };
		expect(endQuestion(w({ ...base, lastSetAtMs: now - 15 * m, resumedAtMs: now - 15 * m }), now)).toEqual({ kind: 'lastSet', at: now - 4 * h, afterBreak: true });
		expect(endQuestion(w({ ...base, lastSetAtMs: now - 15 * m - 1, resumedAtMs: now - 15 * m - 1 }), now)).toBeNull();
		expect(endQuestion(w({ ...base, lastSetAtMs: now - 3 * h, resumedAtMs: now - 3 * h }), now)).toEqual({ kind: 'lastSet', at: now - 3 * h, afterBreak: false });
	});
	it('asks nothing when no set is ticked — Finish offers to discard instead', () => {
		expect(endQuestion(w({ startedAtMs: now - 59 * h, anySetLogged: false }), now)).toBeNull();
		expect(endQuestion(w({ lastSetAtMs: now - 3 * h, anySetLogged: false }), now)).toBeNull();
		expect(endQuestion(w({ lastSetAtMs: now - 2 * m, idleFromMs: now - 3 * h, resumedAtMs: now - 2 * m, anySetLogged: false }), now)).toBeNull();
	});
});
