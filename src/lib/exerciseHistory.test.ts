import { describe, it, expect } from 'vitest';
import {
	bestSet,
	entryTrendValue,
	exerciseHistory,
	nextTargetLabel,
	setLabel,
	shortDay,
	trendCaption,
	type ExerciseKind
} from '$lib/exerciseHistory';
import type { LoggedSet, WorkoutSession } from '$lib/types';

const set = (weight: number, reps: number, completed = true): LoggedSet => ({ index: 0, completed, weight, reps });

const sess = (
	id: string,
	tplId: string | null,
	day: number,
	exercises: WorkoutSession['exercises']
): WorkoutSession => ({
	id,
	startedAt: `2026-10-${String(day).padStart(2, '0')}T08:00:00.000Z`,
	endedAt: `2026-10-${String(day).padStart(2, '0')}T09:00:00.000Z`,
	sourceTemplateId: tplId,
	title: 'W',
	exercises
});

const press = (...sets: LoggedSet[]) => ({ exerciseId: 'press', sets });

const LOADED: ExerciseKind = { trackingType: 'weight_reps', loadType: 'total' };
const BODYWEIGHT: ExerciseKind = { trackingType: 'weight_reps', loadType: 'bodyweight' };
const HOLD: ExerciseKind = { trackingType: 'time_hold', loadType: 'total' };
const ROWER: ExerciseKind = { trackingType: 'cardio', loadType: 'total', cardioMetric: 'distance' };
const TREADMILL: ExerciseKind = { trackingType: 'cardio', loadType: 'total' };

describe('exerciseHistory', () => {
	it('returns the newest sessions oldest-first, capped at the limit', () => {
		// handed over newest-first, the way the repository lists them
		const sessions = [7, 6, 5, 4, 3, 2, 1].map((d) => sess(`s${d}`, 'a', d, [press(set(d, 10))]));
		const h = exerciseHistory(sessions, 'press', { templateId: 'a' });
		expect(h.entries.map((e) => e.sessionId)).toEqual(['s3', 's4', 's5', 's6', 's7']);
		expect(h.allCount).toBe(7);
		expect(h.templateCount).toBe(7);
	});

	it('keeps to this template by default, so another gym does not muddy the numbers', () => {
		const sessions = [
			sess('a1', 'gymA', 1, [press(set(40, 10))]),
			sess('b1', 'gymB', 2, [press(set(25, 10))]),
			sess('a2', 'gymA', 3, [press(set(42.5, 10))]),
			sess('q1', null, 4, [press(set(30, 10))])
		];
		const h = exerciseHistory(sessions, 'press', { templateId: 'gymA' });
		expect(h.scope).toBe('template');
		expect(h.entries.map((e) => e.sessionId)).toEqual(['a1', 'a2']);
		expect(h.templateCount).toBe(2);
		expect(h.allCount).toBe(4);
	});

	it('shows all workouts when asked, and when the template has no history of its own', () => {
		const sessions = [sess('a1', 'gymA', 1, [press(set(40, 10))]), sess('b1', 'gymB', 2, [press(set(25, 10))])];
		expect(exerciseHistory(sessions, 'press', { templateId: 'gymA', scope: 'all' }).entries).toHaveLength(2);

		// a freshly forked template: nothing logged under it yet
		const fresh = exerciseHistory(sessions, 'press', { templateId: 'gymC' });
		expect(fresh.scope).toBe('all');
		expect(fresh.entries).toHaveLength(2);
		expect(fresh.templateCount).toBe(0);

		// an explicit "This template" left over from another exercise must not blank it
		expect(exerciseHistory(sessions, 'press', { templateId: 'gymC', scope: 'template' }).scope).toBe('all');
		// no template at all (quick log)
		expect(exerciseHistory(sessions, 'press').scope).toBe('all');
	});

	it('counts only completed sets and skips sessions without any', () => {
		const sessions = [
			sess('s1', 'a', 1, [press(set(40, 10), set(40, 8, false))]),
			sess('s2', 'a', 2, [press(set(40, 10, false))]),
			sess('s3', 'a', 3, [{ exerciseId: 'row', sets: [set(60, 8)] }])
		];
		const h = exerciseHistory(sessions, 'press', { templateId: 'a' });
		expect(h.entries).toHaveLength(1);
		expect(h.entries[0].sets).toHaveLength(1);
	});

	it('joins two blocks of the same exercise and leaves out the excluded session', () => {
		const sessions = [
			sess('s1', 'a', 1, [press(set(40, 10)), { exerciseId: 'row', sets: [set(60, 8)] }, press(set(35, 12))]),
			sess('live', 'a', 2, [press(set(45, 5))])
		];
		const h = exerciseHistory(sessions, 'press', { templateId: 'a', excludeSessionId: 'live' });
		expect(h.entries).toHaveLength(1);
		expect(h.entries[0].sets.map((s) => s.weight)).toEqual([40, 35]);
	});
});

describe('history formatting', () => {
	it('labels a set by how the exercise is tracked', () => {
		expect(setLabel(set(17.5, 10), LOADED)).toBe('17.5×10');
		expect(setLabel(set(0, 12), BODYWEIGHT)).toBe('12');
		expect(setLabel({ index: 0, completed: true, durationSec: 95 }, HOLD)).toBe('01:35');
		expect(setLabel({ index: 0, completed: true, distanceMeters: 2000 }, ROWER)).toBe('2000m');
		expect(setLabel({ index: 0, completed: true, timeSec: 600 }, TREADMILL)).toBe('10:00');
	});

	it('trends a loaded lift by its heaviest weight, everything else by its best set', () => {
		const entry = { sessionId: 's', startedAt: '', sets: [set(40, 12), set(45, 6), set(42.5, 8)] };
		expect(entryTrendValue(entry, LOADED)).toBe(45);
		expect(entryTrendValue(entry, BODYWEIGHT)).toBe(12);
		expect(entryTrendValue({ sessionId: 's', startedAt: '', sets: [{ index: 0, completed: true, timeSec: 630 }] }, TREADMILL)).toBe(10.5);
		expect(trendCaption(LOADED)).toBe('Top weight, kg');
		expect(trendCaption(HOLD)).toBe('Longest hold, seconds');
	});

	it('picks the best set by estimated 1RM for a loaded lift', () => {
		const entries = [
			{ sessionId: 'a', startedAt: '2026-10-01T08:00:00.000Z', sets: [set(40, 10)] },
			{ sessionId: 'b', startedAt: '2026-10-08T08:00:00.000Z', sets: [set(45, 3), set(42.5, 9)] }
		];
		// 42.5×9 → 55.25 beats 40×10 → 53.3 and 45×3 → 49.5
		expect(bestSet(entries, LOADED)).toEqual({ label: '42.5 kg × 9', startedAt: '2026-10-08T08:00:00.000Z' });
		expect(bestSet(entries, BODYWEIGHT)?.label).toBe('10 reps');
		expect(bestSet([], LOADED)).toBeNull();
		// a tie goes to the most recent session
		const tied = [
			{ sessionId: 'a', startedAt: '2026-10-01T08:00:00.000Z', sets: [set(40, 10)] },
			{ sessionId: 'b', startedAt: '2026-10-08T08:00:00.000Z', sets: [set(40, 10)] }
		];
		expect(bestSet(tied, LOADED)?.startedAt).toBe('2026-10-08T08:00:00.000Z');
	});

	it('spells out the next target, or nothing when there is none', () => {
		expect(nextTargetLabel({ last: '', stepLabel: '', hit: true, nextWeight: 17.5 })).toBe('17.5 kg');
		expect(nextTargetLabel({ last: '', stepLabel: '', hit: true, nextReps: 11 })).toBe('11 reps');
		expect(nextTargetLabel({ last: '', stepLabel: '', hit: true, nextDurationSec: 95 })).toBe('01:35');
		expect(nextTargetLabel({ last: '', stepLabel: '', hit: false })).toBe('');
		expect(nextTargetLabel(null)).toBe('');
	});

	it('reads the per-set targets a template exercise carries', () => {
		const sg = (nextSets: { weight?: number; reps?: number; durationSec?: number }[]) => ({ last: '', stepLabel: '', hit: true, nextSets });
		// every set the same → one value, exactly like the exercise-wide form
		expect(nextTargetLabel(sg([{ weight: 87.5 }, { weight: 87.5 }, { weight: 87.5 }]))).toBe('87.5 kg');
		expect(nextTargetLabel(sg([{ reps: 9 }, { reps: 9 }]))).toBe('9 reps');
		expect(nextTargetLabel(sg([{ durationSec: 65 }]))).toBe('01:05');
		// a pyramid → each set, in order, the unit once
		expect(nextTargetLabel(sg([{ weight: 100 }, { weight: 90 }, { weight: 80 }]))).toBe('100 / 90 / 80 kg');
		expect(nextTargetLabel(sg([{ reps: 13 }, { reps: 9 }]))).toBe('13 / 9 reps');
		// a single rep reads "1 rep" on its own — its unit still comes off in the list
		expect(nextTargetLabel(sg([{ reps: 5 }, { reps: 3 }, { reps: 1 }]))).toBe('5 / 3 / 1 reps');
		expect(nextTargetLabel(sg([{ durationSec: 65 }, { durationSec: 50 }]))).toBe('01:05 / 00:50');
		expect(nextTargetLabel(sg([{ weight: 80 }, { weight: undefined }]))).toBe('80 / — kg');
		expect(nextTargetLabel(sg([{ weight: undefined }]))).toBe('');
		expect(nextTargetLabel(sg([]))).toBe('');
	});

	it('heads a column with the day, adding the year once it is not this one', () => {
		const now = new Date('2026-11-14T12:00:00');
		expect(shortDay('2026-10-07T12:00:00', now)).toBe('7 Oct');
		expect(shortDay('2025-12-30T12:00:00', now)).toBe('30 Dec 25');
		expect(shortDay('nonsense', now)).toBe('');
	});
});

describe('history at a gym', () => {
	const at = (id: string, tplId: string | null, day: number, gym: string | undefined): WorkoutSession => ({
		...sess(id, tplId, day, [{ exerciseId: 'row', sets: [set(40, 8)] }]),
		gym
	});
	const all = [at('h1', 'tpl-a', 1, 'Home'), at('j1', 'tpl-a', 2, 'Jetts'), at('h2', 'tpl-b', 3, 'home'), at('u1', 'tpl-a', 4, undefined), at('j2', null, 5, 'Jetts')];

	it('with a gym, the narrow scope is that gym across every template', () => {
		const h = exerciseHistory(all, 'row', { templateId: 'tpl-a', gym: 'Home' });
		expect(h.narrow).toBe('gym');
		expect(h.scope).toBe('gym');
		// tpl-b counts (same gym), and so does the session that names no gym: unknown is not elsewhere
		expect(h.entries.map((e) => e.sessionId)).toEqual(['h1', 'h2', 'u1']);
		expect(h.narrowCount).toBe(3);
		expect(h.allCount).toBe(5);
		expect(exerciseHistory(all, 'row', { templateId: 'tpl-a', gym: 'Home', scope: 'all' }).entries).toHaveLength(5);
		// a choice made on a template-scoped exercise carries over as "the narrow one"
		expect(exerciseHistory(all, 'row', { templateId: 'tpl-a', gym: 'Jetts', scope: 'template' }).scope).toBe('gym');
	});

	it('falls back to all gyms when this one has no history, and says so', () => {
		const tagged = all.filter((s) => s.gym);
		const h = exerciseHistory(tagged, 'row', { templateId: 'tpl-a', gym: 'Hotel Gym', scope: 'gym' });
		expect(h.scope).toBe('all');
		expect(h.narrowCount).toBe(0);
		expect(h.entries).toHaveLength(4);
	});

	it('without a gym nothing changes: the narrow scope is the template', () => {
		const h = exerciseHistory(all, 'row', { templateId: 'tpl-a' });
		expect(h.narrow).toBe('template');
		expect(h.scope).toBe('template');
		expect(h.entries.map((e) => e.sessionId)).toEqual(['h1', 'j1', 'u1']);
		expect(h.narrowCount).toBe(h.templateCount);
	});
});

