import { describe, expect, it } from 'vitest';
import { loadTypeFor, logsWeight, shouldBeRepsOnly, trackingOptions } from './customExercise';
import type { Equipment } from './types';

const LOADED: Equipment[] = ['barbell', 'dumbbell', 'cable', 'machine', 'kettlebell', 'cardio'];

describe('custom exercise: bodyweight never asks for a weight', () => {
	it('bodyweight reps are saved reps-only, even with Per-side left on from other equipment', () => {
		expect(loadTypeFor('bodyweight', 'weight_reps', false)).toBe('bodyweight');
		expect(loadTypeFor('bodyweight', 'weight_reps', true)).toBe('bodyweight');
	});
	it('says so: no option mentions logging a weight', () => {
		const reps = trackingOptions('bodyweight')[0];
		expect(reps.t).toBe('Reps only');
		expect(reps.s).toContain('no weight');
		expect(reps.v).toBe('weight_reps');
	});
	it('the Per-side row is offered only where a kg is logged', () => {
		expect(logsWeight('bodyweight', 'weight_reps')).toBe(false);
		for (const e of LOADED) {
			expect(logsWeight(e, 'weight_reps')).toBe(true);
			expect(logsWeight(e, 'time_hold')).toBe(false);
			expect(logsWeight(e, 'cardio')).toBe(false);
		}
	});
	it('everything else is unchanged', () => {
		for (const e of LOADED) {
			expect(loadTypeFor(e, 'weight_reps', false)).toBe('total');
			expect(loadTypeFor(e, 'weight_reps', true)).toBe('per_side');
			expect(trackingOptions(e)[0].t).toBe('Weight × reps');
		}
		expect(loadTypeFor('dumbbell', 'time_hold', true)).toBe('total');
		expect(loadTypeFor('bodyweight', 'time_hold', false)).toBe('total');
	});
});

describe('shouldBeRepsOnly — the bodyweight exercises the old form saved as weighted', () => {
	const old = { equipment: 'bodyweight', trackingType: 'weight_reps', loadType: 'per_side' } as const;
	it('puts right one that never carried a weight', () => {
		expect(shouldBeRepsOnly(old, false)).toBe(true);
	});
	it('leaves one that has: a weighted pull-up keeps its kg', () => {
		expect(shouldBeRepsOnly(old, true)).toBe(false);
	});
	it('touches nothing else', () => {
		expect(shouldBeRepsOnly({ ...old, loadType: 'bodyweight' }, false)).toBe(false);
		expect(shouldBeRepsOnly({ ...old, trackingType: 'time_hold' }, false)).toBe(false);
		expect(shouldBeRepsOnly({ ...old, equipment: 'dumbbell' }, false)).toBe(false);
	});
});
