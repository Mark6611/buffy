// The order sets are logged in, and what is still to do. Pure and framework-free.
//
// One definition, two users:
//  - the workout store moves its active pointer with `firstIncomplete` after every set;
//  - the Lock Screen "Done" button logs sets while the app is suspended, so it cannot
//    ask the store what comes next. The store hands it the whole remaining order up
//    front (`upcomingSets`), computed by replaying this same function — the two can
//    never disagree about which set a tap logs.
import type { Exercise, LoggedExercise, LoggedSet } from '$lib/types';
import { isWarmup, setNames } from '$lib/setKind';
import { nextOpenSet, plannedSetLabel } from '$lib/workoutNow';

/** Bounds [start, end] of the superset group exIndex belongs to — a maximal run of
 *  consecutive exercises sharing a non-null groupId; a standalone exercise is itself. */
export function groupBounds(exercises: readonly LoggedExercise[], exIndex: number): { start: number; end: number } {
	const g = exercises[exIndex]?.groupId ?? null;
	if (g == null) return { start: exIndex, end: exIndex };
	let start = exIndex;
	let end = exIndex;
	while (start - 1 >= 0 && exercises[start - 1]?.groupId === g) start--;
	while (end + 1 < exercises.length && exercises[end + 1]?.groupId === g) end++;
	return { start, end };
}

type IsDone = (set: LoggedSet, ex: number, row: number) => boolean;
const completed: IsDone = (set) => set.completed;

/**
 * The first set still to do, in logging order. Exercises run top to bottom. A superset
 * runs in ROUNDS — set 1 of each member, then set 2 of each — and rounds are of WORKING
 * sets: with a warm-up ladder on one member, going by row position paired its warm-ups
 * with the other member's working sets and left its real sets to be done alone at the
 * end. So in a group every member's warm-ups come first (member by member), then the
 * rounds. A lone exercise simply runs top to bottom, warm-ups wherever they sit.
 *
 * `isDone` lets a caller pretend some sets are already logged (see upcomingSets).
 */
export function firstIncomplete(
	exercises: readonly LoggedExercise[],
	isDone: IsDone = completed
): { ex: number; set: number } | null {
	let e = 0;
	while (e < exercises.length) {
		const { start, end } = groupBounds(exercises, e);
		const rows: number[][] = [];
		for (let g = start; g <= end; g++) {
			const sets = exercises[g].sets;
			const all = sets.map((_, r) => r);
			if (start === end) {
				rows.push(all);
				continue;
			}
			for (const r of all) {
				if (!isWarmup(sets[r])) continue;
				if (isDone(sets[r], g, r)) continue;
				return { ex: g, set: r };
			}
			rows.push(all.filter((r) => !isWarmup(sets[r])));
		}
		let maxSets = 0;
		for (const list of rows) maxSets = Math.max(maxSets, list.length);
		for (let k = 0; k < maxSets; k++) {
			for (let g = start; g <= end; g++) {
				const r = rows[g - start][k];
				if (r === undefined) continue;
				if (isDone(exercises[g].sets[r], g, r)) continue;
				return { ex: g, set: r };
			}
		}
		e = end + 1;
	}
	return null;
}

/** "set 2/3" or "warm-up 1" — working sets are counted among themselves (setKind.ts). */
export function setCaption(sets: readonly LoggedSet[], index: number): string {
	const names = setNames(sets);
	const name = names[index];
	if (!name) return '';
	if (isWarmup(sets[index])) return name.name.toLowerCase();
	const of = sets.filter((set) => !isWarmup(set)).length;
	return `set ${name.mark}/${of}`;
}

/** One set still to do, as the Lock Screen shows and logs it. */
export interface UpcomingSet {
	/** position in session.exercises / its sets — what a "done" event names */
	ex: number;
	set: number;
	/** the exercise at `ex` when this was listed: a tap replayed after the workout's
	 *  exercises moved must not log whatever now sits at that position */
	exerciseId: string;
	/** the exercise's name */
	title: string;
	/** "set 2/3 · 82.5×8": which set, and its target when one is filled in */
	detail: string;
	/** the rest that follows it, seconds; 0 = none */
	restSec: number;
}

/**
 * Every set still to do, in the order the store would reach them: the one the active
 * pointer rests on (when it is open), then whatever `firstIncomplete` says next, with
 * each set counted as logged once it has been listed.
 */
export function upcomingSets(
	exercises: readonly LoggedExercise[],
	meta: readonly (Exercise | undefined)[],
	plannedRest: readonly (readonly number[])[],
	defaultRestSec: number,
	activeEx: number,
	activeSet: number,
	// a guard, not a cut: a workout runs out of sets long before this. A short queue
	// would end the Lock Screen's workout early ("All sets logged" with sets to go).
	limit = 1000
): UpcomingSet[] {
	const listed = new Set<string>();
	const isDone: IsDone = (set, ex, row) => set.completed || listed.has(`${ex}:${row}`);
	const out: UpcomingSet[] = [];
	let at = nextOpenSet(exercises as LoggedExercise[], activeEx, activeSet);
	while (at && out.length < limit) {
		const sets = exercises[at.ex].sets;
		const ex = meta[at.ex];
		const caption = setCaption(sets, at.set);
		const target = ex ? plannedSetLabel(sets[at.set], ex) : '';
		const rest = plannedRest[at.ex]?.[at.set] ?? defaultRestSec;
		out.push({
			ex: at.ex,
			set: at.set,
			exerciseId: exercises[at.ex].exerciseId,
			title: ex?.name ?? 'Exercise',
			detail: target ? `${caption} · ${target}` : caption,
			restSec: rest > 0 ? rest : 0
		});
		listed.add(`${at.ex}:${at.set}`);
		at = firstIncomplete(exercises, isDone);
	}
	return out;
}
