// The order sets are logged in, and what is still to do. Pure and framework-free.
//
// One definition, two users:
//  - the workout store moves its active pointer with `nextUp` after every set;
//  - the Lock Screen "Done" button logs sets while the app is suspended, so it cannot
//    ask the store what comes next. The store hands it the whole remaining order up
//    front (`upcomingSets`), computed by replaying this same function — the two can
//    never disagree about which set a tap logs.
import type { Exercise, LoggedExercise, LoggedSet, TemplateExercise } from '$lib/types';
import { isSkippedWarmup, isWarmup, setNames, type SetKind } from '$lib/setKind';
import { nextOpenSet, plannedSetLabel } from '$lib/workoutNow';

/** Exercises in order, a superset being a run of them sharing a groupId. A workout's
 *  are; a template's are too, with `plannedSets` as `sets` (planShape). */
export type Rounds = readonly { groupId?: string | null; sets: readonly { kind?: SetKind }[] }[];

export function planShape(exercises: readonly TemplateExercise[]): Rounds {
	return exercises.map((te) => ({ groupId: te.groupId, sets: te.plannedSets }));
}

/** Bounds [start, end] of the superset group exIndex belongs to — a maximal run of
 *  consecutive exercises sharing a non-null groupId; a standalone exercise is itself. */
export function groupBounds(exercises: readonly { groupId?: string | null }[], exIndex: number): { start: number; end: number } {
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

/** The rows of an exercise's working sets, in order. Round k of a superset is each
 *  member's k-th of these; warm-ups belong to no round. */
export function workRows(sets: readonly { kind?: SetKind }[]): number[] {
	const out: number[] = [];
	sets.forEach((set, r) => {
		if (!isWarmup(set)) out.push(r);
	});
	return out;
}

// A superset RESTS AFTER EACH ROUND, not between its exercises: A1 → B1 → rest →
// A2 → B2 → rest. The rest after a round is the one planned on the round's LAST
// exercise that has a Rest field (cardio has none — a lift + rower superset rests as
// planned on the lift); what is planned on the others goes unused (the editor and the
// logger show "—" there). Nothing to set up: grouping two exercises is enough.

/** Whether an exercise has a Rest field to plan a rest in: everything but cardio. */
export function holdsRest(ex: Exercise | undefined): boolean {
	return ex?.trackingType !== 'cardio';
}

/** Position `i` in the list → whether that exercise has a Rest field. */
export type HoldsRestAt = (i: number) => boolean;
const anyHoldsRest: HoldsRestAt = () => true;

/** Every member's set in the same round as this one, this one included (a warm-up, or
 *  a set outside a superset, is a round of its own). */
export function roundMates(exercises: Rounds, ex: number, row: number): { ex: number; set: number }[] {
	const sets = exercises[ex]?.sets;
	if (!sets?.[row] || isWarmup(sets[row])) return [{ ex, set: row }];
	const { start, end } = groupBounds(exercises, ex);
	const k = workRows(sets).indexOf(row);
	const out: { ex: number; set: number }[] = [];
	for (let g = start; g <= end; g++) {
		const r = workRows(exercises[g].sets)[k];
		if (r !== undefined) out.push({ ex: g, set: r });
	}
	return out;
}

/**
 * Where the rest after this set is planned: in a superset, on the set of the last
 * member that has one in the same round and has a Rest field; anywhere else (a
 * warm-up, a set outside a superset, a round of cardio only) on the set itself.
 */
export function restSource(
	exercises: Rounds,
	ex: number,
	row: number,
	holds: HoldsRestAt = anyHoldsRest
): { ex: number; set: number } {
	const mates = roundMates(exercises, ex, row);
	for (let m = mates.length - 1; m >= 0; m--) {
		if (holds(mates[m].ex)) return mates[m];
	}
	return { ex, set: row };
}

/** Whether the rest planned on this set goes unused: the round's rest is planned on
 *  another exercise of its superset. */
export function restsMidRound(exercises: Rounds, ex: number, row: number, holds: HoldsRestAt = anyHoldsRest): boolean {
	return restSource(exercises, ex, row, holds).ex !== ex;
}

/**
 * Whether logging this set leaves its round to finish — a working set in a superset,
 * with a partner still owing its set of the same round, and no earlier round still
 * open. Then the workout goes straight on: no rest. Ask with the set counted as done.
 *
 * The earlier-round condition keeps straight sets resting. Build 12 stopped skipping
 * the rest mid-round because doing A1, A2, A3 before any B used to time no rest at
 * all. Now only A1 goes straight on (the app was pointing at B1 next); A2 and A3 are
 * ahead of the round being worked, so each gets the round's rest.
 */
export function continuesRound(
	exercises: readonly LoggedExercise[],
	ex: number,
	row: number,
	isDone: IsDone = completed
): boolean {
	const sets = exercises[ex]?.sets;
	if (!sets?.[row] || isWarmup(sets[row])) return false;
	const { start, end } = groupBounds(exercises, ex);
	if (start === end) return false;
	const k = workRows(sets).indexOf(row);
	let partnerOwes = false;
	for (let g = start; g <= end; g++) {
		const member = exercises[g].sets;
		const work = workRows(member);
		for (let j = 0; j < k && j < work.length; j++) {
			if (!isDone(member[work[j]], g, work[j])) return false; // an earlier round is still open
		}
		const r = work[k];
		if (g !== ex && r !== undefined && !isDone(member[r], g, r)) partnerOwes = true;
	}
	return partnerOwes;
}

/**
 * The first set still to do in one block: a lone exercise, or a whole superset
 * ([start, end], from groupBounds). A lone exercise runs top to bottom, warm-ups
 * wherever they sit. A superset runs in ROUNDS — set 1 of each member, then set 2 of
 * each — and rounds are of WORKING sets: with a warm-up ladder on one member, going by
 * row position paired its warm-ups with the other member's working sets and left its
 * real sets to be done alone at the end. So in a group every member's warm-ups come
 * first (member by member), then the rounds.
 * A warm-up that a later working set of its exercise has gone past is SKIPPED, in
 * either kind of block (`isSkippedWarmup`): it is never "next" again.
 */
function firstOpenIn(
	exercises: readonly LoggedExercise[],
	start: number,
	end: number,
	isDone: IsDone
): { ex: number; set: number } | null {
	const rows: number[][] = [];
	for (let g = start; g <= end; g++) {
		const sets = exercises[g].sets;
		// a warm-up passed over for the working weight is not to do (setKind.ts)
		const skipped = (r: number) => isSkippedWarmup(sets, r, (set, row) => isDone(set, g, row));
		const all = sets.map((_, r) => r).filter((r) => !skipped(r));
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
	return null;
}

/**
 * The first set still to do in the whole workout, block by block from the top.
 * `isDone` lets a caller pretend some sets are already logged (see upcomingSets).
 */
export function firstIncomplete(
	exercises: readonly LoggedExercise[],
	isDone: IsDone = completed
): { ex: number; set: number } | null {
	let e = 0;
	while (e < exercises.length) {
		const { start, end } = groupBounds(exercises, e);
		const at = firstOpenIn(exercises, start, end, isDone);
		if (at) return at;
		e = end + 1;
	}
	return null;
}

/**
 * What comes next: the rest of what you are ON — the exercise (or superset) a set was
 * last logged in, `on` — and only when that is done, the first set still open anywhere.
 *
 * Skip a busy machine and go on to the next one, and Done, the highlight and the Lock
 * Screen all used to go back to the skipped machine after every set: one tap then logged
 * a set nobody had done. Now they stay, and come back to the machine once this exercise
 * is finished (the user's choice, 2026-12-23). `on` null (nothing logged yet) is the
 * plain order from the top.
 */
export function nextUp(
	exercises: readonly LoggedExercise[],
	on: number | null,
	isDone: IsDone = completed
): { ex: number; set: number } | null {
	if (on != null && exercises[on]) {
		const { start, end } = groupBounds(exercises, on);
		const here = firstOpenIn(exercises, start, end, isDone);
		if (here) return here;
	}
	return firstIncomplete(exercises, isDone);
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
 * pointer rests on (when it is open), then whatever `nextUp` says after logging it, with
 * each set counted as logged once it has been listed.
 *
 * `restAfterLast` false: no rest follows the very last set (a workout from a template is
 * over then; in a quick log there may be another exercise to add).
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
	limit = 1000,
	restAfterLast = true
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
		// the rest the store will time when this set is logged, with everything listed
		// before it (and it) counted as done — the same questions completeSetAt asks
		listed.add(`${at.ex}:${at.set}`);
		const from = restSource(exercises, at.ex, at.set, (i) => holdsRest(meta[i]));
		const then = nextUp(exercises, at.ex, isDone);
		let rest = plannedRest[from.ex]?.[from.set] ?? defaultRestSec;
		if (continuesRound(exercises, at.ex, at.set, isDone)) rest = 0;
		if (!then && !restAfterLast) rest = 0;
		out.push({
			ex: at.ex,
			set: at.set,
			exerciseId: exercises[at.ex].exerciseId,
			title: ex?.name ?? 'Exercise',
			detail: target ? `${caption} · ${target}` : caption,
			restSec: rest > 0 ? rest : 0
		});
		at = then;
	}
	return out;
}
