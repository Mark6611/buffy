// The step an exercise's weight moves in: what auto-progression adds, and what a warm-up
// ladder rounds to. Pure and framework-free.
//
// Settings → Auto-progression has had a barbell, a dumbbell and a machine step since the
// first build, saved and read by nothing: every exercise used the step written on it in the
// catalog. Now those three kinds take the setting. Cables, kettlebells and the rest have no
// setting and keep the exercise's own step.
import type { Exercise, ProgressionIncrements } from '$lib/types';

/** A step that can be used: a real number above zero. An older build saved a typed 0, and a
 *  backup file can hold anything; both would freeze every weight, or take load off. */
export function isUsableStep(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** The setting that covers this kind of equipment, if there is one. A dumbbell takes the
 *  dumbbell step whether it is logged per side or as one number: the step is one dumbbell's. */
function settingFor(ex: Pick<Exercise, 'equipment'>, increments: Partial<ProgressionIncrements> | null | undefined): unknown {
	if (ex.equipment === 'barbell') return increments?.barbell;
	if (ex.equipment === 'dumbbell') return increments?.dumbbellPerSide;
	if (ex.equipment === 'machine') return increments?.machinePin;
	return undefined;
}

/**
 * The step for this exercise, in kg — always above zero. A setting that cannot be used is
 * passed over for the exercise's own step, and that one for 1 kg a side or 2.5 kg in all.
 */
export function weightStepFor(
	ex: Pick<Exercise, 'equipment' | 'loadType' | 'weightStep'>,
	increments?: ProgressionIncrements
): number {
	const setting = settingFor(ex, increments);
	if (isUsableStep(setting)) return setting;
	if (isUsableStep(ex.weightStep)) return ex.weightStep;
	return ex.loadType === 'per_side' ? 1 : 2.5;
}

/**
 * The three steps as Settings shows them. One that is stored but cannot be used is not in
 * force, so showing its "0" would be untrue: the default stands in, which is also the step
 * every catalog and custom exercise of that kind carries, and so the one being used.
 */
export function stepsInForce(
	stored: Partial<ProgressionIncrements> | null | undefined,
	defaults: ProgressionIncrements
): ProgressionIncrements {
	const pick = (key: keyof ProgressionIncrements): number => {
		const value = stored?.[key];
		return isUsableStep(value) ? value : defaults[key];
	};
	return { barbell: pick('barbell'), dumbbellPerSide: pick('dumbbellPerSide'), machinePin: pick('machinePin') };
}
