// What the workout's "now" block says comes next — pure, so the two rules that were
// wrong in its first version are pinned by tests.
import type { LoggedExercise, LoggedSet } from '$lib/types';
import type { ExerciseKind } from '$lib/exerciseHistory';
import { countOf, kg, mmss } from '$lib/format';

/**
 * The next set to do. The store's active pointer when it rests on an open set;
 * otherwise the first open set anywhere. The pointer alone is not enough: adding an
 * exercise after everything else is logged leaves it on the last completed set, and
 * the block then announced "All sets logged" over three untouched ones.
 */
export function nextOpenSet(
	exercises: LoggedExercise[],
	activeEx: number,
	activeSet: number
): { ex: number; set: number } | null {
	const pointed = exercises[activeEx]?.sets[activeSet];
	if (pointed && !pointed.completed) return { ex: activeEx, set: activeSet };
	for (let e = 0; e < exercises.length; e++) {
		const s = exercises[e].sets.findIndex((x) => !x.completed);
		if (s >= 0) return { ex: e, set: s };
	}
	return null;
}

/**
 * A set that has NOT been done yet, as its target: "12×10", "10 reps", "01:30". Only
 * what is actually filled in — an open set legitimately has no weight (a quick-logged
 * or first-time exercise), and the logged-set formatter printed that as "0×10": a
 * target nobody set, in the largest type on the screen. Empty when nothing is planned.
 */
export function plannedSetLabel(set: LoggedSet, ex: ExerciseKind): string {
	if (ex.trackingType === 'time_hold') return set.durationSec ? mmss(set.durationSec) : '';
	if (ex.trackingType === 'cardio') {
		if (ex.cardioMetric === 'distance') {
			if (set.distanceMeters) return `${Math.round(set.distanceMeters)}m`;
		}
		return set.timeSec ? mmss(set.timeSec) : '';
	}
	const reps = set.reps != null ? `${set.reps}` : '';
	if (ex.loadType === 'bodyweight') return set.reps != null ? countOf(set.reps, 'rep') : '';
	const weight = set.weight != null ? kg(set.weight) : '';
	if (weight && reps) return `${weight}×${reps}`;
	if (weight) return `${weight} kg`;
	return set.reps != null ? countOf(set.reps, 'rep') : '';
}
