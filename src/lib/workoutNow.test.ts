import { describe, it, expect } from 'vitest';
import { defaultSetCount, nextOpenSet, plannedSetLabel, repsLabel } from '$lib/workoutNow';
import type { ExerciseKind } from '$lib/exerciseHistory';
import type { LoggedExercise, LoggedSet } from '$lib/types';

const s = (completed: boolean, over: Partial<LoggedSet> = {}): LoggedSet => ({ index: 0, completed, ...over });
const ex = (...sets: LoggedSet[]): LoggedExercise => ({ exerciseId: 'e', sets });

describe('nextOpenSet', () => {
	it('is the active pointer while it rests on an open set', () => {
		expect(nextOpenSet([ex(s(true), s(false)), ex(s(false))], 0, 1)).toEqual({ ex: 0, set: 1 });
		// a superset's pointer may sit on a later exercise with earlier ones still open
		expect(nextOpenSet([ex(s(false)), ex(s(false))], 1, 0)).toEqual({ ex: 1, set: 0 });
	});
	it('finds the first open set when the pointer is stale', () => {
		// everything logged, then an exercise was added: the pointer still names A's last set
		expect(nextOpenSet([ex(s(true), s(true)), ex(s(false), s(false))], 0, 1)).toEqual({ ex: 1, set: 0 });
		expect(nextOpenSet([ex(s(true)), ex(s(true), s(false))], 5, 9)).toEqual({ ex: 1, set: 1 });
	});
	it('is null only when nothing is left', () => {
		expect(nextOpenSet([ex(s(true)), ex(s(true))], 0, 0)).toBeNull();
		expect(nextOpenSet([], 0, 0)).toBeNull();
	});
});

describe('plannedSetLabel', () => {
	const LOADED: ExerciseKind = { trackingType: 'weight_reps', loadType: 'total' };
	const BODY: ExerciseKind = { trackingType: 'weight_reps', loadType: 'bodyweight' };
	const HOLD: ExerciseKind = { trackingType: 'time_hold', loadType: 'total' };
	const ROWER: ExerciseKind = { trackingType: 'cardio', loadType: 'total', cardioMetric: 'distance' };
	const TREADMILL: ExerciseKind = { trackingType: 'cardio', loadType: 'total' };

	it('prints only what is filled in, never an invented zero', () => {
		expect(plannedSetLabel(s(false, { weight: 12.5, reps: 10 }), LOADED)).toBe('12.5×10');
		expect(plannedSetLabel(s(false, { reps: 10 }), LOADED)).toBe('10 reps'); // no weight yet
		expect(plannedSetLabel(s(false, { weight: 40 }), LOADED)).toBe('40 kg');
		expect(plannedSetLabel(s(false), LOADED)).toBe('');
		expect(plannedSetLabel(s(false, { reps: 12 }), BODY)).toBe('12 reps');
	});
	it('handles holds and both kinds of cardio, blank when unplanned', () => {
		expect(plannedSetLabel(s(false, { durationSec: 90 }), HOLD)).toBe('01:30');
		expect(plannedSetLabel(s(false), HOLD)).toBe('');
		expect(plannedSetLabel(s(false, { distanceMeters: 2000 }), ROWER)).toBe('2000m');
		expect(plannedSetLabel(s(false, { timeSec: 600 }), TREADMILL)).toBe('10:00');
		expect(plannedSetLabel(s(false), TREADMILL)).toBe('');
		expect(plannedSetLabel(s(false), ROWER)).toBe('');
	});
});

describe('repsLabel', () => {
	it('is one number, or the range the plan covers', () => {
		expect(repsLabel([8, 8, 8])).toBe('8');
		expect(repsLabel([12, 8, 10])).toBe('8–12');
	});
	it('says nothing where nothing was planned', () => {
		expect(repsLabel([])).toBe('');
	});
});

describe('defaultSetCount', () => {
	it('is one run on the treadmill, three sets of anything else', () => {
		expect(defaultSetCount({ trackingType: 'cardio' })).toBe(1);
		expect(defaultSetCount({ trackingType: 'weight_reps' })).toBe(3);
		expect(defaultSetCount({ trackingType: 'time_hold' })).toBe(3);
	});
});
