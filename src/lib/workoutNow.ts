// What the workout's "now" block says comes next — pure, so the two rules that were
// wrong in its first version are pinned by tests.
import type { LoggedExercise, LoggedSet } from '$lib/types';
import type { ExerciseKind } from '$lib/exerciseHistory';
import { countOf, exactKg, mmss } from '$lib/format';
import { isSkippedWarmup } from '$lib/setKind';

/**
 * The next set to do. The store's active pointer when it rests on an open set;
 * otherwise the first open set anywhere. The pointer alone is not enough: adding an
 * exercise after everything else is logged leaves it on the last completed set, and
 * the block then announced "All sets logged" over three untouched ones. Neither
 * answer is a warm-up skipped for the working weight (`isSkippedWarmup`).
 */
export function nextOpenSet(
	exercises: LoggedExercise[],
	activeEx: number,
	activeSet: number
): { ex: number; set: number } | null {
	const sets = exercises[activeEx]?.sets;
	const pointed = sets?.[activeSet];
	if (sets && pointed && !pointed.completed && !isSkippedWarmup(sets, activeSet)) return { ex: activeEx, set: activeSet };
	for (let e = 0; e < exercises.length; e++) {
		const list = exercises[e].sets;
		// a warm-up passed over for the working weight is not "next" (setKind.ts)
		const s = list.findIndex((x, r) => !x.completed && !isSkippedWarmup(list, r));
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
	const weight = set.weight != null ? exactKg(set.weight) : '';
	if (weight && reps) return `${weight}×${reps}`;
	if (weight) return `${weight} kg`;
	return set.reps != null ? countOf(set.reps, 'rep') : '';
}

/** How many rows a freshly added exercise starts with: three sets, but one run or row. */
export function defaultSetCount(ex: Pick<ExerciseKind, 'trackingType'>): number {
	return ex.trackingType === 'cardio' ? 1 : 3;
}

/** The reps planned for a list of sets: "8", or "8–12" when they differ; '' for none. */
export function repsLabel(reps: readonly (number | undefined)[]): string {
	const known = reps.filter((n): n is number => n != null && n > 0);
	if (!known.length) return '';
	const low = Math.min(...known);
	const high = Math.max(...known);
	return low === high ? `${low}` : `${low}–${high}`;
}
