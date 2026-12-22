// What the Custom Exercise form offers and saves, by equipment. Plain .ts on purpose: a
// mixed ||/&& in a .svelte file ships with its parentheses stripped (CLAUDE.md,
// "Svelte gotchas") — and so tests can pin it.
//
// A bodyweight exercise logs REPS ONLY. create() always saved it that way, but the form
// went on saying "Weight × reps — logs weight + reps" with Bodyweight picked (the user's
// Duo, 2026-12-22: "we should not be forced to add weight"), and its Per-side switch,
// left on, really did save a weighted exercise with a kg column.
import type { Equipment, Exercise, LoadType, TrackingType } from './types';

export interface TrackingOption {
	v: TrackingType;
	t: string;
	s: string;
}

/** Whether this exercise's sets carry a kg number at all. */
export function logsWeight(equipment: Equipment, trackingType: TrackingType): boolean {
	return trackingType === 'weight_reps' && equipment !== 'bodyweight';
}

/** The three ways to track, worded for the equipment picked. */
export function trackingOptions(equipment: Equipment): TrackingOption[] {
	const reps: TrackingOption =
		equipment === 'bodyweight'
			? { v: 'weight_reps', t: 'Reps only', s: 'logs reps, no weight · progress by adding reps' }
			: { v: 'weight_reps', t: 'Weight × reps', s: 'logs weight + reps · auto-progression' };
	return [
		reps,
		{ v: 'time_hold', t: 'Time-hold', s: 'logs duration · progress by adding seconds' },
		{ v: 'cardio', t: 'Cardio', s: 'rowing, run, bike — distance or speed + time' }
	];
}

/** The load type to save. The Per-side switch counts only while its row is on screen
 *  (logsWeight): switched on for a dumbbell and then left behind by picking Bodyweight,
 *  it must not turn the exercise back into a weighted one. */
export function loadTypeFor(equipment: Equipment, trackingType: TrackingType, perSide: boolean): LoadType {
	if (logsWeight(equipment, trackingType)) return perSide ? 'per_side' : 'total';
	return trackingType === 'weight_reps' ? 'bodyweight' : 'total';
}

/**
 * Whether an exercise already in the catalog should become reps-only: a Bodyweight one
 * saved as weighted by the old form's Per-side switch. There is no screen to edit or
 * delete a custom exercise, so nothing else could ever put it right (dexie.ts v9).
 *
 * Never one that has carried a kg (`everLoaded`: any session or template set above 0):
 * weighted pull-ups are a real thing, and that weight is the user's record.
 */
export function shouldBeRepsOnly(ex: Pick<Exercise, 'equipment' | 'trackingType' | 'loadType'>, everLoaded: boolean): boolean {
	if (everLoaded) return false;
	if (ex.equipment !== 'bodyweight') return false;
	if (ex.trackingType !== 'weight_reps') return false;
	return ex.loadType !== 'bodyweight';
}
