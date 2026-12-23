import { describe, expect, it } from 'vitest';
import { stepsInForce, weightStepFor } from '$lib/weightStep';
import { DEFAULT_SETTINGS } from '$lib/db/seed';
import type { Equipment, Exercise, LoadType, ProgressionIncrements } from '$lib/types';

const ex = (equipment: Equipment, weightStep: number | undefined, loadType: LoadType = 'total'): Pick<Exercise, 'equipment' | 'loadType' | 'weightStep'> => ({ equipment, loadType, weightStep });
const mine: ProgressionIncrements = { barbell: 1.25, dumbbellPerSide: 2, machinePin: 7 };

describe('weightStepFor', () => {
	it('takes the setting for a barbell, a dumbbell and a machine, over the exercise\'s own step', () => {
		expect(weightStepFor(ex('barbell', 2.5), mine)).toBe(1.25);
		expect(weightStepFor(ex('machine', 5), mine)).toBe(7);
		expect(weightStepFor(ex('dumbbell', 1, 'per_side'), mine)).toBe(2);
		// a dumbbell logged as one number (a goblet squat) moves by one dumbbell's step too
		expect(weightStepFor(ex('dumbbell', 1, 'total'), mine)).toBe(2);
	});

	it('leaves cables, kettlebells and weighted bodyweight exercises their own', () => {
		expect(weightStepFor(ex('cable', 2.5), mine)).toBe(2.5);
		expect(weightStepFor(ex('cable', 1, 'per_side'), mine)).toBe(1);
		expect(weightStepFor(ex('kettlebell', 2), mine)).toBe(2);
		expect(weightStepFor(ex('bodyweight', 1), mine)).toBe(1);
	});

	it('uses the exercise\'s own step when no settings are given', () => {
		expect(weightStepFor(ex('barbell', 5))).toBe(5);
		expect(weightStepFor(ex('machine', undefined))).toBe(2.5);
		expect(weightStepFor(ex('dumbbell', undefined, 'per_side'))).toBe(1);
	});

	it('ignores a setting that is zero, negative, missing or not a number', () => {
		for (const bad of [0, -2.5, NaN, Infinity, undefined, null, '5']) {
			const stored = { barbell: bad, dumbbellPerSide: bad, machinePin: bad } as unknown as ProgressionIncrements;
			expect(weightStepFor(ex('barbell', 2.5), stored), `barbell with ${String(bad)}`).toBe(2.5);
			expect(weightStepFor(ex('dumbbell', undefined, 'per_side'), stored), `dumbbell with ${String(bad)}`).toBe(1);
			expect(weightStepFor(ex('machine', undefined), stored), `machine with ${String(bad)}`).toBe(2.5);
		}
		expect(weightStepFor(ex('barbell', 5), {} as ProgressionIncrements)).toBe(5);
		expect(weightStepFor(ex('barbell', 5), null as unknown as ProgressionIncrements)).toBe(5);
	});

	it('is never zero, even when the exercise\'s own step is', () => {
		expect(weightStepFor(ex('cable', 0))).toBe(2.5);
		expect(weightStepFor(ex('cable', -1, 'per_side'))).toBe(1);
	});
});

describe('stepsInForce', () => {
	it('shows what is stored, and the default in place of what cannot be used', () => {
		const defaults = DEFAULT_SETTINGS.increments;
		expect(stepsInForce(mine, defaults)).toEqual(mine);
		expect(stepsInForce({ barbell: 0, dumbbellPerSide: 2 }, defaults)).toEqual({ barbell: 2.5, dumbbellPerSide: 2, machinePin: 5 });
		expect(stepsInForce(undefined, defaults)).toEqual(defaults);
	});
	it('stands in the step the exercise really uses: untouched settings change nobody\'s step', () => {
		// what the custom-exercise form and the catalog give each kind
		const own: [Equipment, number][] = [['barbell', 2.5], ['dumbbell', 1], ['machine', 5]];
		for (const [equipment, step] of own) {
			expect(weightStepFor(ex(equipment, step), DEFAULT_SETTINGS.increments)).toBe(weightStepFor(ex(equipment, step)));
		}
	});
});
