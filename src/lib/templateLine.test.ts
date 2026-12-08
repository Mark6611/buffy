import { describe, it, expect } from 'vitest';
import { plannedLine } from '$lib/templateLine';
import type { Exercise, TemplateExercise } from '$lib/types';

const ex = (over: Partial<Exercise>): Exercise => ({
	id: 'e',
	name: 'E',
	equipment: 'dumbbell',
	primaryMuscles: [],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'total',
	...over
});
const te = (...plannedSets: TemplateExercise['plannedSets']): TemplateExercise => ({ exerciseId: 'e', plannedSets });

describe('plannedLine', () => {
	it('prints sets × reps and the weight when there is one', () => {
		expect(plannedLine(te({ targetReps: 10, targetWeight: 12 }, { targetReps: 10, targetWeight: 12 }), ex({}))).toBe('2 × 10 · 12kg');
		expect(plannedLine(te({ targetReps: 10, targetWeight: 12.5 }), ex({ loadType: 'per_side' }))).toBe('1 × 10 · 12.5kg ×2');
		// no target weight: reps alone, never a bare "· kg"
		expect(plannedLine(te({ targetReps: 8 }), ex({}))).toBe('1 × 8');
	});
	it('prints holds and cardio their own way', () => {
		expect(plannedLine(te({ targetDurationSec: 45 }, { targetDurationSec: 45 }), ex({ trackingType: 'time_hold' }))).toBe('2 × 00:45 hold');
		expect(plannedLine(te({ targetTimeSec: 600 }), ex({ trackingType: 'cardio' }))).toBe('cardio · log-only');
	});
	it('is empty for an exercise that no longer exists', () => {
		expect(plannedLine(te({ targetReps: 8 }), undefined)).toBe('');
	});
	it('describes the working sets, and notes the warm-ups instead of reading them as set 1', () => {
		const ramped = te({ targetReps: 8, targetWeight: 40, kind: 'warmup' }, { targetReps: 5, targetWeight: 60, kind: 'warmup' }, { targetReps: 8, targetWeight: 80 }, { targetReps: 8, targetWeight: 80 });
		expect(plannedLine(ramped, ex({}))).toBe('2 × 8 · 80kg + 2 warm-ups');
		expect(plannedLine(te({ targetReps: 8, targetWeight: 40, kind: 'warmup' }), ex({}))).toBe('1 warm-up');
	});
});
