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
import type { Exercise, LoggedSet, PlannedSet, ProgressionIncrements } from '$lib/types';
import { weightStepFor } from '$lib/weightStep';

export type SetKind = 'warmup';

export function isWarmup(set: { kind?: SetKind } | undefined | null): boolean {
	return set?.kind === 'warmup';
}

/**
 * A warm-up passed over: still open, while a WORKING set after it in the same exercise
 * is already done. Going straight to the working weight is how a warm-up is skipped —
 * nobody comes back to ramp up after the first real set — so the order of what is
 * still to do ($lib/workoutOrder firstIncomplete, the Lock Screen queue, the row
 * highlight, the status-column timer) steps over it. Before this, a Lock Screen Done
 * after skipped warm-ups logged a warm-up.
 *
 * `isDone` is the caller's notion of done (the Lock Screen queue counts sets it has
 * already listed); default: ticked.
 */
export function isSkippedWarmup<S extends { kind?: SetKind; completed?: boolean }>(
	sets: readonly S[],
	row: number,
	isDone: (set: S, row: number) => boolean = (set) => set.completed === true
): boolean {
	const set = sets[row];
	if (!isWarmup(set)) return false;
	if (isDone(set, row)) return false;
	for (let r = row + 1; r < sets.length; r++) {
		if (isWarmup(sets[r])) continue;
		if (isDone(sets[r], r)) return true;
	}
	return false;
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

/**
 * Which logged set belongs to which planned row. Returns one entry per PLAN row (the
 * logged set, or undefined), and a logged set is only ever paired with a row of its
 * own kind — a warm-up's numbers never stand in for a working set's, or the reverse.
 *
 * Two ways to pair, and the data says which applies:
 *
 *  - BY INDEX. finish() drops unticked rows but keeps each survivor's `set.index`, so a
 *    workout run against this plan pairs exactly — and a skipped MIDDLE set leaves its
 *    row empty instead of shifting the next set's numbers up into it.
 *  - IN ORDER, within each kind: the k-th planned working row with the k-th logged
 *    working set (likewise warm-ups). For a session that was NOT run against this
 *    layout — the template gained a ladder since (its working rows moved from 0..2 to
 *    3..5), a set was marked or removed mid-workout, the session came from another
 *    template — the indices describe a different plan and pairing by them reads
 *    warm-ups as working sets and "you did 85" as "you did nothing".
 *
 * By index is used unless it visibly fails: some logged set finds no row of its kind
 * at its index WHILE a planned row of that kind is left empty. That set belongs in
 * that row; nothing else explains both.
 */
export function pairWithPlan<L extends { index: number; kind?: SetKind }>(
	plan: readonly { kind?: SetKind }[],
	logged: readonly L[]
): (L | undefined)[] {
	const byIndex: (L | undefined)[] = plan.map(() => undefined);
	const unique = new Set(logged.map((set) => set.index)).size === logged.length;
	// A record whose indices are not unique says nothing by index: pair by position.
	if (!unique) return plan.map((_, i) => logged[i]);
	const stray = { warmup: false, work: false };
	for (const set of logged) {
		const row = plan[set.index];
		if (row && isWarmup(row) === isWarmup(set)) byIndex[set.index] = set;
		else if (isWarmup(set)) stray.warmup = true;
		else stray.work = true;
	}
	const emptyRow = (warm: boolean) => plan.some((row, i) => isWarmup(row) === warm && !byIndex[i]);
	const misfit = (stray.warmup && emptyRow(true)) || (stray.work && emptyRow(false));
	if (!misfit) return byIndex;

	const inOrder = [...logged].sort((a, b) => a.index - b.index);
	const queues = { warmup: inOrder.filter((set) => isWarmup(set)), work: inOrder.filter((set) => !isWarmup(set)) };
	let w = 0;
	let k = 0;
	return plan.map((row) => (isWarmup(row) ? queues.warmup[w++] : queues.work[k++]));
}

/** The lightest load that can be put on: an empty Olympic bar, or one increment. */
const BAR_KG = 20;

export interface LadderRung {
	weight: number;
	reps: number;
}

/**
 * Warm-up sets leading up to a working weight: about half for 8, 70% for 5 and 85%
 * for 3, each rounded to what the exercise can actually be loaded in: whole steps
 * (weightStep.ts, so the user's own for a barbell, dumbbell or machine) up from the
 * lightest load. Rungs that collapse onto each other, or reach the working weight, are
 * dropped — a 30 kg bench gets one or two warm-ups, not three sets on the empty bar.
 * Nothing for a bodyweight or timed exercise, or when the working weight is at or below
 * the lightest load.
 */
export function warmupLadder(
	workWeight: number | undefined,
	ex: Pick<Exercise, 'equipment' | 'trackingType' | 'loadType' | 'weightStep'>,
	increments?: ProgressionIncrements
): LadderRung[] {
	if (ex.trackingType !== 'weight_reps' || ex.loadType === 'bodyweight') return [];
	if (workWeight == null || !Number.isFinite(workWeight) || workWeight <= 0) return [];
	const step = weightStepFor(ex, increments);
	const floor = ex.equipment === 'barbell' && ex.loadType === 'total' ? BAR_KG : step;
	if (workWeight <= floor) return [];
	const rungs: LadderRung[] = [];
	for (const [fraction, reps] of [[0.5, 8], [0.7, 5], [0.85, 3]] as const) {
		// Steps counted from the lightest load, not from zero: with a 3 kg step a bar goes
		// 20, 23, 26 and never 21. (The same thing whenever the step divides the bar.)
		const rounded = floor + Math.round((workWeight * fraction - floor) / step) * step;
		const weight = Math.round(Math.max(floor, rounded) * 1000) / 1000;
		// A coarse step can round a rung up to the working weight, or past it.
		if (weight >= workWeight) continue;
		// A light rung pushed UP to nearly the working weight is no warm-up either: the
		// empty bar is 89% of a 22.5 kg lift, and eight reps of it is a working set. Only
		// the last rung, three reps, may round up that close.
		const pushedUp = rounded < floor || fraction < 0.85;
		if (pushedUp && weight > workWeight * 0.87) continue;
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
	ex: Pick<Exercise, 'equipment' | 'trackingType' | 'loadType' | 'weightStep' | 'defaultRestSec'>,
	increments?: ProgressionIncrements
): PlannedSet[] | null {
	const work = plannedSets.filter((ps) => !isWarmup(ps));
	const first = work.find((ps) => ps.targetWeight != null);
	const rungs = warmupLadder(first?.targetWeight, ex, increments);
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
