import { describe, expect, it } from 'vitest';
import { planLabel, suggestionRow } from '$lib/planLabel';
import { computeSuggestion } from '$lib/progression';
import { plannedLine } from '$lib/templateLine';
import type { Exercise, LoggedSet, PlannedSet, WorkoutSession } from '$lib/types';

const ex = (o: Partial<Exercise> = {}): Exercise => ({
	id: 'x', name: 'X', equipment: 'barbell', primaryMuscles: [], secondaryMuscles: [],
	trackingType: 'weight_reps', loadType: 'total', defaultTargetReps: 8, weightStep: 2.5, ...o
});
const label = (plannedSets: PlannedSet[], o: Partial<Exercise> = {}) => planLabel({ plannedSets }, ex(o));
const W: PlannedSet = { targetWeight: 40, targetReps: 8, kind: 'warmup' };

describe('planLabel', () => {
	it('says a flat plan exactly as the template screen does', () => {
		const flat: [PlannedSet, Partial<Exercise>][] = [
			[{ targetReps: 8, targetWeight: 40 }, {}],
			[{ targetReps: 10, targetWeight: 12.5 }, { equipment: 'dumbbell', loadType: 'per_side' }],
			[{ targetReps: 10 }, {}], // no weight planned yet
			[{ targetReps: 10 }, { loadType: 'bodyweight' }],
			[{ targetDurationSec: 45 }, { trackingType: 'time_hold' }]
		];
		for (const [set, over] of flat) {
			for (const plannedSets of [[set, set, set], [W, W, set, set]]) {
				expect(label(plannedSets, over)).toBe(plannedLine({ exerciseId: 'x', plannedSets }, ex(over)));
			}
		}
		expect(label([{ targetReps: 8, targetWeight: 40 }, { targetReps: 8, targetWeight: 40 }])).toBe('2 × 8 · 40kg');
	});

	it('gives every set where they differ, not only the first', () => {
		expect(label([10, 12, 14].map((targetWeight) => ({ targetReps: 5, targetWeight })))).toBe('3 × 5 · 10kg / 12kg / 14kg');
		expect(label([{ targetReps: 12, targetWeight: 40 }, { targetReps: 8, targetWeight: 50 }])).toBe('12×40kg / 8×50kg');
		expect(label([{ targetReps: 12 }, { targetReps: 8 }], { loadType: 'bodyweight' })).toBe('12 reps / 8 reps');
		expect(label([{ targetDurationSec: 60 }, { targetDurationSec: 45 }], { trackingType: 'time_hold' })).toBe('01:00 / 00:45 hold');
	});

	it('leaves a blank blank: Start does not fill it in', () => {
		expect(label([{ targetReps: 5, targetWeight: 40 }, { targetReps: 5 }])).toBe('2 × 5 · 40kg / —');
		expect(label([{ targetReps: 12, targetWeight: 40 }, { targetReps: 8 }])).toBe('12×40kg / 8 reps');
		expect(label([{ targetWeight: 40 }, { targetWeight: 40 }])).toBe('2 sets · 40kg');
		expect(label([{}, {}])).toBe('2 sets');
		expect(label([])).toBe('');
	});

	it('gives a weight to the second decimal, as it will read in the row', () => {
		expect(label([{ targetReps: 8, targetWeight: 41.25 }])).toBe('1 × 8 · 41.25kg');
	});

	it('gives a cardio exercise its numbers', () => {
		const run: Partial<Exercise> = { trackingType: 'cardio', equipment: 'cardio' };
		expect(label([{ targetTimeSec: 600, targetIncline: 6, targetSpeed: 6.5 }], run)).toBe('10:00 · 6% · 6.5 km/h');
		const row: Partial<Exercise> = { ...run, cardioMetric: 'distance' };
		expect(label([{ targetTimeSec: 480, targetDistanceMeters: 2000 }], row)).toBe('2000 m · 08:00');
		expect(label([{ targetDistanceMeters: 500 }, { targetDistanceMeters: 500 }], row)).toBe('2 × 500 m');
		expect(label([{ targetRestSec: 60 }], run)).toBe('');
	});
});

describe('suggestionRow', () => {
	const plannedSets: PlannedSet[] = [0, 1].map(() => ({ targetWeight: 40, targetReps: 8 }));
	const session = (sets: Partial<LoggedSet>[]): WorkoutSession => ({
		id: 's', startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T11:00:00.000Z',
		exercises: [{ exerciseId: 'x', sets: sets.map((o, index) => ({ index, completed: true, ...o })) }]
	});
	const hit = session([{ weight: 45, reps: 8 }, { weight: 45, reps: 8 }]);
	const row = (last: WorkoutSession | undefined, opts: { auto: boolean; bandKnown?: boolean; occurrence?: number }, over: Partial<Exercise> = {}, plan = plannedSets) => {
		const e = ex(over);
		return suggestionRow({ plannedSets: plan }, e, computeSuggestion(e, last, { plannedSets: plan }), last, { bandKnown: true, ...opts });
	};

	it('proposes the next target with auto-progression on', () => {
		expect(row(hit, { auto: true })).toEqual({ last: 'last: 8×45kg · hit target', hit: true, target: '47.5kg', note: '+2.5', pending: false });
		const missed = session([{ weight: 45, reps: 8 }, { weight: 45, reps: 6 }]);
		expect(row(missed, { auto: true })).toEqual({ last: 'last: 6×45kg · missed — aim again', hit: false, target: '45kg', note: 'hold weight', pending: false });
	});

	it('shows the plan as written with it off: no step, no tick, and last time as a plain fact', () => {
		expect(row(hit, { auto: false })).toEqual({ last: 'last: 8×45kg', hit: false, target: '2 × 8 · 40kg', note: '', pending: false });
	});

	it('does not fill a blank plan from last time with it off — Start leaves it blank', () => {
		const blank: PlannedSet[] = [{ targetReps: 8 }, { targetReps: 8 }];
		expect(row(hit, { auto: false }, {}, blank).target).toBe('2 × 8');
		expect(row(hit, { auto: true }, {}, blank).target).toBe('47.5kg');
	});

	it('shows the plan for an exercise never done, either way', () => {
		expect(row(undefined, { auto: true })).toEqual({ last: 'no history yet', hit: false, target: '2 × 8 · 40kg', note: 'as planned', pending: false });
		expect(row(undefined, { auto: false })).toEqual({ last: 'no history yet', hit: false, target: '2 × 8 · 40kg', note: '', pending: false });
	});

	it('does not call a cardio exercise that has been done "no history yet"', () => {
		const run: Partial<Exercise> = { trackingType: 'cardio', equipment: 'cardio' };
		const plan: PlannedSet[] = [{ targetTimeSec: 600, targetIncline: 6 }];
		expect(row(session([{ timeSec: 720 }]), { auto: true }, run, plan)).toMatchObject({ last: 'last: 12:00', target: '10:00 · 6%', note: 'as planned' });
		expect(row(undefined, { auto: true }, run, plan).last).toBe('no history yet');
	});

	it('gives each of two treadmill blocks its own last time', () => {
		const run: Partial<Exercise> = { trackingType: 'cardio', equipment: 'cardio' };
		const plan: PlannedSet[] = [{ targetTimeSec: 1200 }];
		const both = session([{ timeSec: 300 }]);
		both.exercises.push({ ...session([{ timeSec: 1200 }]).exercises[0] });
		expect(row(both, { auto: true, occurrence: 0 }, run, plan).last).toBe('last: 05:00');
		expect(row(both, { auto: true, occurrence: 1 }, run, plan).last).toBe('last: 20:00');
	});

	it('holds back only a target that today\'s recovery could still change', () => {
		expect(row(hit, { auto: true, bandKnown: false }).pending).toBe(true);
		const missed = session([{ weight: 45, reps: 5 }, { weight: 45, reps: 5 }]);
		expect(row(missed, { auto: true, bandKnown: false }).pending).toBe(false);
		expect(row(undefined, { auto: true, bandKnown: false }).pending).toBe(false);
		expect(row(hit, { auto: false, bandKnown: false }).pending).toBe(false); // the plan is the plan
	});
});
