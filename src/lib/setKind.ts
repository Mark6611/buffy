// Warm-up sets. Pure and framework-free.
//
// A lifter ramps up to the working weight — 40 and 60 kg before benching 80 — and
// logs those sets too. They are real sets but they are not TRAINING: counted as such,
// a light first set reads as "missed the target", drags the exercise's volume and
// set counts up, and can even show as the session's best. So a set, planned or
// logged, can be marked `kind: 'warmup'`, and everything that measures training goes
// through this module to leave it out:
//   progression (hit / next target / "last time"), volume, set counts, records and
//   estimated max, the exercise history.
// It is still shown where the workout itself is shown (the logger, a finished
// workout, the template), marked "W", and it still takes time (estimated duration).
//
// `kind` is a union on purpose: a drop set or a set to failure would be further
// members. Only the warm-up exists today — nothing else changes what is counted.
import type { Exercise, LoggedSet, PlannedSet } from '$lib/types';

export type SetKind = 'warmup';

export function isWarmup(set: { kind?: SetKind } | undefined | null): boolean {
	return set?.kind === 'warmup';
}

/** The sets that count as training: completed, and not a warm-up. */
export function workSets(sets: readonly LoggedSet[]): LoggedSet[] {
	return sets.filter((set) => set.completed && !isWarmup(set));
}

/** The last set that is not a warm-up, else the last set of any kind. (A loop, not
 *  Array.findLast: that needs Safari 15.4 and the app still launches on iOS 15.0.) */
export function lastWorkOrAny<T extends { kind?: SetKind }>(sets: readonly T[]): T | undefined {
	for (let i = sets.length - 1; i >= 0; i--) if (!isWarmup(sets[i])) return sets[i];
	return sets[sets.length - 1];
}

/** Mark or unmark a set. Unmarked sets carry NO `kind` key (absent, not undefined). */
export function setWarmup(set: { kind?: SetKind }, on: boolean): void {
	if (on) set.kind = 'warmup';
	else delete set.kind;
}

export interface SetName {
	/** what the set column shows: "W" for a warm-up, else the working set's number */
	mark: string;
	/** how the set is spoken and labelled: "Warm-up 1", "Set 2" */
	name: string;
}

/**
 * Names for a list of sets, in order. Working sets are numbered among themselves, so
 * the first real set is "Set 1" however many warm-ups precede it — and a list with no
 * warm-ups is numbered exactly as it always was.
 */
export function setNames(sets: readonly { kind?: SetKind }[]): SetName[] {
	let work = 0;
	let warm = 0;
	return sets.map((set) => {
		if (isWarmup(set)) {
			warm++;
			return { mark: 'W', name: `Warm-up ${warm}` };
		}
		work++;
		return { mark: String(work), name: `Set ${work}` };
	});
}

/** The lightest load that can be put on: an empty Olympic bar, or one increment. */
const BAR_KG = 20;

export interface LadderRung {
	weight: number;
	reps: number;
}

/**
 * Warm-up sets leading up to a working weight: about half for 8, 70% for 5 and 85%
 * for 3, each rounded to what the exercise can actually be loaded in. Rungs that
 * collapse onto each other, or reach the working weight, are dropped — a 30 kg bench
 * gets one or two warm-ups, not three sets on the empty bar. Nothing for a bodyweight
 * or timed exercise, or when the working weight is at or below the lightest load.
 */
export function warmupLadder(
	workWeight: number | undefined,
	ex: Pick<Exercise, 'equipment' | 'trackingType' | 'loadType' | 'weightStep'>
): LadderRung[] {
	if (ex.trackingType !== 'weight_reps' || ex.loadType === 'bodyweight') return [];
	if (workWeight == null || !Number.isFinite(workWeight) || workWeight <= 0) return [];
	const step = ex.weightStep && ex.weightStep > 0 ? ex.weightStep : ex.loadType === 'per_side' ? 1 : 2.5;
	const floor = ex.equipment === 'barbell' && ex.loadType === 'total' ? BAR_KG : step;
	if (workWeight <= floor) return [];
	const rungs: LadderRung[] = [];
	for (const [fraction, reps] of [[0.5, 8], [0.7, 5], [0.85, 3]] as const) {
		const rounded = Math.round((workWeight * fraction) / step) * step;
		const weight = Math.round(Math.max(floor, rounded) * 1000) / 1000;
		if (weight >= workWeight) continue;
		const previous = rungs[rungs.length - 1];
		if (previous && weight <= previous.weight) continue;
		rungs.push({ weight, reps });
	}
	return rungs;
}

/**
 * Replace a template exercise's warm-up sets with a ladder up to its first working
 * set. Returns the new planned sets (warm-ups first, then every working set untouched,
 * in order), or null when there is nothing to build from — no working set with a
 * weight, or an exercise that takes no ladder.
 */
export function withWarmupLadder(
	plannedSets: readonly PlannedSet[],
	ex: Pick<Exercise, 'equipment' | 'trackingType' | 'loadType' | 'weightStep' | 'defaultRestSec'>
): PlannedSet[] | null {
	const work = plannedSets.filter((ps) => !isWarmup(ps));
	const first = work.find((ps) => ps.targetWeight != null);
	const rungs = warmupLadder(first?.targetWeight, ex);
	if (!rungs.length) return null;
	// a warm-up needs less rest than a working set; never more than the exercise's own
	const rest = Math.min(60, first?.targetRestSec ?? ex.defaultRestSec ?? 60);
	const warmups: PlannedSet[] = rungs.map((rung) => ({
		targetWeight: rung.weight,
		targetReps: rung.reps,
		targetRestSec: rest,
		kind: 'warmup'
	}));
	return [...warmups, ...work.map((ps) => ({ ...ps }))];
}
