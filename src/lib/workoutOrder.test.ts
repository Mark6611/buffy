import { describe, expect, it } from 'vitest';
import {
	continuesRound,
	firstIncomplete,
	groupBounds,
	holdsRest,
	nextUp,
	planShape,
	roundMates,
	restSource,
	restsMidRound,
	setCaption,
	upcomingSets
} from '$lib/workoutOrder';
import type { Exercise, LoggedExercise, LoggedSet } from '$lib/types';
import { nextOpenSet } from '$lib/workoutNow';
import { isSkippedWarmup } from '$lib/setKind';

const S = (weight: number, reps = 8, completed = false): LoggedSet => ({ index: 0, completed, weight, reps });
const W = (weight: number, reps = 8, completed = false): LoggedSet => ({ ...S(weight, reps, completed), kind: 'warmup' });
const le = (exerciseId: string, sets: LoggedSet[], groupId: string | null = null): LoggedExercise => ({
	exerciseId, groupId, sets: sets.map((s, index) => ({ ...s, index }))
});
const ex = (id: string, name: string, over: Partial<Exercise> = {}): Exercise => ({
	id, name, equipment: 'barbell', primaryMuscles: [], secondaryMuscles: [], trackingType: 'weight_reps', loadType: 'total', ...over
});
/** Log sets in the order firstIncomplete gives them, the way the store does. */
function logAll(exercises: LoggedExercise[]): string[] {
	const order: string[] = [];
	for (let at = firstIncomplete(exercises); at; at = firstIncomplete(exercises)) {
		exercises[at.ex].sets[at.set].completed = true;
		order.push(`${exercises[at.ex].exerciseId}${at.set}`);
	}
	return order;
}

describe('firstIncomplete', () => {
	it('runs a lone exercise top to bottom, and exercises in order', () => {
		expect(logAll([le('a', [S(80), S(80)]), le('b', [S(40)])])).toEqual(['a0', 'a1', 'b0']);
	});
	it('runs a superset in rounds, and picks up straight sets afterwards', () => {
		const rows = [le('a', [S(80), S(80), S(80)], 'g'), le('b', [S(40), S(40)], 'g'), le('c', [S(10)])];
		expect(logAll(rows)).toEqual(['a0', 'b0', 'a1', 'b1', 'a2', 'c0']);
		expect(groupBounds(rows, 1)).toEqual({ start: 0, end: 1 });
		expect(groupBounds(rows, 2)).toEqual({ start: 2, end: 2 });
	});
	it('in a superset, warm-ups come first and the rounds are of working sets', () => {
		const rows = [le('a', [W(40), W(55), S(80), S(80)], 'g'), le('b', [S(60), S(60)], 'g')];
		expect(logAll(rows)).toEqual(['a0', 'a1', 'a2', 'b0', 'a3', 'b1']);
	});
	it('skips what is done, returns null when nothing is left, and can pretend', () => {
		const rows = [le('a', [S(80, 8, true), S(80)]), le('b', [S(40)])];
		expect(firstIncomplete(rows)).toEqual({ ex: 0, set: 1 });
		expect(firstIncomplete(rows, (set, e, r) => set.completed || (e === 0 && r === 1))).toEqual({ ex: 1, set: 0 });
		expect(firstIncomplete([le('a', [S(80, 8, true)])])).toBeNull();
		expect(firstIncomplete([])).toBeNull();
	});
});

describe('nextUp — the rest of what you are on, then the first set still open', () => {
	it('with nothing logged yet it is the plain order', () => {
		expect(nextUp([le('a', [S(80)]), le('b', [S(40)])], null)).toEqual({ ex: 0, set: 0 });
	});
	it('stays in the exercise after skipping ahead, then comes back for the skipped one', () => {
		const rows = [le('a', [S(80), S(80)]), le('b', [S(40, 8, true), S(40)]), le('c', [S(10)])];
		expect(nextUp(rows, 1)).toEqual({ ex: 1, set: 1 });
		rows[1].sets[1].completed = true;
		expect(nextUp(rows, 1)).toEqual({ ex: 0, set: 0 });
	});
	it('stays in the whole superset, round by round', () => {
		const rows = [le('a', [S(80)]), le('b', [S(40, 8, true), S(40)], 'g'), le('c', [S(10), S(10)], 'g')];
		expect(nextUp(rows, 1)).toEqual({ ex: 2, set: 0 });
		rows[2].sets[0].completed = true;
		expect(nextUp(rows, 2)).toEqual({ ex: 1, set: 1 });
	});
	it('leaves an exercise whose only open set is a warm-up passed over', () => {
		const rows = [le('a', [S(80)]), le('b', [W(20), S(40, 8, true)])];
		expect(nextUp(rows, 1)).toEqual({ ex: 0, set: 0 });
	});
	it('an exercise that is no longer there is the plain order again', () => {
		expect(nextUp([le('a', [S(80)])], 4)).toEqual({ ex: 0, set: 0 });
	});
});

describe('superset rest: after each round, not between exercises', () => {
	// a: warm-up + 3 working sets, b: 2 working sets — round 3 is a's alone
	const rows = () => [le('a', [W(40), S(80), S(80), S(80)], 'g'), le('b', [S(60), S(60)], 'g'), le('c', [S(10)])];
	const tick = (exs: LoggedExercise[], ...at: [number, number][]) => {
		for (const [e, r] of at) exs[e].sets[r].completed = true;
		return exs;
	};

	it('plans the round\'s rest on its last exercise; the others rest nowhere', () => {
		const exs = rows();
		const mid = exs.map((e, i) => e.sets.map((_, r) => restsMidRound(exs, i, r)));
		expect(mid).toEqual([[false, true, true, false], [false, false], [false]]);
		expect(restSource(exs, 0, 1)).toEqual({ ex: 1, set: 0 }); // a's round 1 → b's first set
		expect(restSource(exs, 0, 2)).toEqual({ ex: 1, set: 1 });
		expect(restSource(exs, 0, 3)).toEqual({ ex: 0, set: 3 }); // a's round alone: its own
		expect(restSource(exs, 0, 0)).toEqual({ ex: 0, set: 0 }); // a warm-up: its own
		expect(restSource(exs, 2, 0)).toEqual({ ex: 2, set: 0 }); // not a superset
	});

	it('reads a template the same way', () => {
		const shape = planShape([
			{ exerciseId: 'a', groupId: 'g', plannedSets: [{ kind: 'warmup' }, {}, {}] },
			{ exerciseId: 'b', groupId: 'g', plannedSets: [{}, {}] },
			{ exerciseId: 'c', groupId: null, plannedSets: [{}] }
		]);
		expect(shape.map((e, i) => e.sets.map((_, r) => restsMidRound(shape, i, r)))).toEqual([[false, true, true], [false, false], [false]]);
	});

	it('goes straight on mid-round, and rests once the round is done — in either order', () => {
		const exs = rows();
		expect(continuesRound(tick(exs, [0, 0]), 0, 0)).toBe(false); // a warm-up rests as planned
		expect(continuesRound(tick(exs, [0, 1]), 0, 1)).toBe(true); // a1 → b1, no rest
		expect(continuesRound(tick(exs, [1, 0]), 1, 0)).toBe(false); // b1 ends the round
		// b first this time: a still owes round 2
		expect(continuesRound(tick(exs, [1, 1]), 1, 1)).toBe(true);
		expect(continuesRound(tick(exs, [0, 2]), 0, 2)).toBe(false);
		// round 3 is a's alone, and c is not in a superset
		expect(continuesRound(tick(exs, [0, 3]), 0, 3)).toBe(false);
		expect(continuesRound(tick(exs, [2, 0]), 2, 0)).toBe(false);
	});

	it('straight sets on one exercise still rest: only the first goes straight on', () => {
		const exs = tick(rows(), [0, 0], [0, 1]);
		expect(continuesRound(exs, 0, 1)).toBe(true); // the app points at b1 next
		tick(exs, [0, 2]);
		expect(continuesRound(exs, 0, 2)).toBe(false); // b1 still open: ahead of the round
		tick(exs, [0, 3]);
		expect(continuesRound(exs, 0, 3)).toBe(false);
	});

	it('plans the round\'s rest on the last exercise with a Rest field — never on cardio', () => {
		const exs = [le('a', [S(80), S(80)], 'g'), le('erg', [S(0), S(0)], 'g')];
		const meta = [ex('a', 'Bench'), ex('erg', 'Rower', { trackingType: 'cardio' })];
		const holds = (i: number) => holdsRest(meta[i]);
		expect(restSource(exs, 0, 0, holds)).toEqual({ ex: 0, set: 0 }); // the bench holds it
		expect(restSource(exs, 1, 0, holds)).toEqual({ ex: 0, set: 0 }); // and the rower ends the round with it
		expect(restsMidRound(exs, 0, 0, holds)).toBe(false);
		expect(restsMidRound(exs, 1, 0, holds)).toBe(true);
		expect(roundMates(exs, 1, 1)).toEqual([{ ex: 0, set: 1 }, { ex: 1, set: 1 }]);
		const queue = upcomingSets(exs, meta, [[150, 150], [0, 0]], 75, 0, 0);
		expect(queue.map((q) => `${q.ex}:${q.set} ${q.restSec}`)).toEqual(['0:0 0', '1:0 150', '0:1 0', '1:1 150']);
		// cardio only: each set rests as planned on itself
		const both = [le('x', [S(0)], 'h'), le('y', [S(0)], 'h')];
		const cardio = () => false;
		expect(restSource(both, 0, 0, cardio)).toEqual({ ex: 0, set: 0 });
		expect(restSource(both, 1, 0, cardio)).toEqual({ ex: 1, set: 0 });
	});

	it('the Lock Screen queue times the same rests: none mid-round, the last exercise\'s after it', () => {
		const exs = rows();
		const meta = [ex('a', 'Bench'), ex('b', 'Row'), ex('c', 'Curl')];
		const queue = upcomingSets(exs, meta, [[45, 30, 30, 30], [90, 100], [60]], 75, 0, 0);
		expect(queue.map((q) => `${q.ex}:${q.set} ${q.restSec}`)).toEqual([
			'0:0 45', // warm-up
			'0:1 0', '1:0 90', // round 1
			'0:2 0', '1:1 100', // round 2
			'0:3 30', // a alone
			'2:0 60'
		]);
	});
});

describe('setCaption', () => {
	it('counts working sets among themselves and names warm-ups', () => {
		const sets = le('a', [W(40), W(55), S(80), S(80), S(80)]).sets;
		expect(sets.map((_, i) => setCaption(sets, i))).toEqual(['warm-up 1', 'warm-up 2', 'set 1/3', 'set 2/3', 'set 3/3']);
		expect(setCaption(sets, 9)).toBe('');
	});
});

describe('upcomingSets', () => {
	const meta = [ex('a', 'Bench Press'), ex('b', 'Cable Row'), ex('c', 'Plank', { trackingType: 'time_hold', loadType: 'bodyweight' })];
	const rows = () => [
		le('a', [W(40), S(80), S(82.5)], 'g'),
		le('b', [S(60), S(60)], 'g'),
		le('c', [{ index: 0, completed: false, durationSec: 45 }])
	];
	const rest = [[60, 120, 120], [90, 0], [30]];

	it('lists every open set in the order they will be logged, with its target and its rest', () => {
		const queue = upcomingSets(rows(), meta, rest, 75, 0, 0);
		// the superset rests after each round, as planned on the row; the bench's 120 is unused
		expect(queue.map((q) => `${q.title} · ${q.detail} · rest ${q.restSec}`)).toEqual([
			'Bench Press · warm-up 1 · 40×8 · rest 60',
			'Bench Press · set 1/2 · 80×8 · rest 0',
			'Cable Row · set 1/2 · 60×8 · rest 90',
			'Bench Press · set 2/2 · 82.5×8 · rest 0',
			'Cable Row · set 2/2 · 60×8 · rest 0',
			'Plank · set 1/1 · 00:45 · rest 30'
		]);
		expect(queue.map((q) => [q.ex, q.set])).toEqual([[0, 0], [0, 1], [1, 0], [0, 2], [1, 1], [2, 0]]);
	});

	it('is exactly the order the pointer walks when each listed set is then logged', () => {
		const exercises = rows();
		const queue = upcomingSets(exercises, meta, rest, 75, 0, 0).map((q) => `${exercises[q.ex].exerciseId}${q.set}`);
		expect(queue).toEqual(logAll(exercises));
	});

	it('starts at the active pointer when it rests on an open set, then falls back to the order', () => {
		// the user jumped ahead to the plank; after it, back to the first open set
		const queue = upcomingSets(rows(), meta, rest, 75, 2, 0);
		expect(queue.map((q) => [q.ex, q.set])).toEqual([[2, 0], [0, 0], [0, 1], [1, 0], [0, 2], [1, 1]]);
	});

	it('stays with the exercise its first set is in, as the pointer will', () => {
		const rows = [le('a', [S(80), S(80)]), le('b', [S(40, 8, true), S(40), S(40)])];
		const queue = upcomingSets(rows, [ex('a', 'A'), ex('b', 'B')], [[60, 60], [30, 30, 30]], 90, 1, 1);
		expect(queue.map((q) => [q.ex, q.set])).toEqual([[1, 1], [1, 2], [0, 0], [0, 1]]);
	});
	it('plans no rest after the last set when the workout ends with it', () => {
		const rows = [le('a', [S(80), S(80)])];
		const rests = (after: boolean) => upcomingSets(rows, [ex('a', 'A')], [[60, 60]], 90, 0, 0, undefined, after).map((q) => q.restSec);
		expect(rests(true)).toEqual([60, 60]);
		expect(rests(false)).toEqual([60, 0]);
	});
	it('leaves out logged sets, falls back to the default rest, and survives missing metadata', () => {
		const exercises = rows();
		exercises[0].sets[0].completed = true;
		exercises[0].sets[1].completed = true;
		const queue = upcomingSets(exercises, [undefined, meta[1], meta[2]], [[], [90, 40], []], 75, 0, 2);
		// the pointer sits on the bench's second set while the row's first is still open:
		// ahead of the round being worked, so it rests — the round's rest, the row's 40
		expect(queue[0]).toEqual({ ex: 0, set: 2, exerciseId: exercises[0].exerciseId, title: 'Exercise', detail: 'set 2/2', restSec: 40 });
		// nothing planned for the plank: the default
		expect(queue[queue.length - 1]).toMatchObject({ ex: 2, set: 0, restSec: 75 });
		// every item says which exercise it was listed for, so a tap can be checked on replay
		expect(queue.every((q) => q.exerciseId === exercises[q.ex].exerciseId)).toBe(true);
		expect(queue).toHaveLength(4);
		expect(upcomingSets([], [], [], 75, 0, 0)).toEqual([]);
		expect(upcomingSets(rows(), meta, rest, 75, 0, 0, 2)).toHaveLength(2);
	});

	it('shows an open set with nothing filled in as just its place', () => {
		const blank = [le('a', [{ index: 0, completed: false }])];
		expect(upcomingSets(blank, meta, [[60]], 75, 0, 0)[0].detail).toBe('set 1/1');
	});
});

describe('warm-ups skipped for the working weight', () => {
	// going straight to the working weight skips the ramp-up: a warm-up with a working set
	// AFTER it already done is never "next" again — for the pointer, the row highlight,
	// the Lock Screen's Done, and the status-column timer alike
	it('isSkippedWarmup: only an open warm-up with a later working set done', () => {
		const sets = le('a', [W(40), W(55), S(80, 8, true), W(30), S(80)]).sets;
		expect(sets.map((_, r) => isSkippedWarmup(sets, r))).toEqual([true, true, false, false, false]);
		// a done warm-up is not skipped; nor one whose later working sets are all open
		const open = le('a', [W(40, 8, true), W(55), S(80), S(80)]).sets;
		expect(open.map((_, r) => isSkippedWarmup(open, r))).toEqual([false, false, false, false]);
		// the caller's notion of done counts (the queue pretends listed sets are done)
		expect(isSkippedWarmup(open, 1, (set, r) => set.completed || r === 3)).toBe(true);
	});
	it('a lone exercise: the pointer goes past the skipped warm-ups', () => {
		const rows = [le('a', [W(40), W(55), S(80, 8, true), S(80)]), le('b', [S(40)])];
		expect(firstIncomplete(rows)).toEqual({ ex: 0, set: 3 });
		// a warm-up AFTER the done working set is not skipped by it
		const late = [le('a', [S(80, 8, true), W(40), S(80)])];
		expect(firstIncomplete(late)).toEqual({ ex: 0, set: 1 });
	});
	it('a superset: a member\'s skipped warm-ups are not done first', () => {
		const rows = [le('a', [W(40), S(80, 8, true), S(80)], 'g'), le('b', [W(20), S(60), S(60)], 'g')];
		// a's warm-up is skipped (its set 1 is done); b's is not — it still comes first
		expect(firstIncomplete(rows)).toEqual({ ex: 1, set: 0 });
		rows[1].sets[0].completed = true;
		expect(firstIncomplete(rows)).toEqual({ ex: 1, set: 1 });
		// b goes straight to its working set too: its warm-up is skipped, round 1 goes on
		const skippedBoth = [le('a', [W(40), S(80, 8, true), S(80)], 'g'), le('b', [W(20), S(60, 8, true), S(60)], 'g')];
		expect(firstIncomplete(skippedBoth)).toEqual({ ex: 0, set: 2 });
	});
	it('nextOpenSet: neither the pointer nor the fallback lands on a skipped warm-up', () => {
		const rows = [le('a', [W(40), S(80, 8, true), S(80)])];
		expect(nextOpenSet(rows, 0, 0)).toEqual({ ex: 0, set: 2 });
		expect(nextOpenSet(rows, 0, 1)).toEqual({ ex: 0, set: 2 });
	});
	it('upcomingSets: the Lock Screen queue leaves the skipped warm-ups out, so Done logs the working set', () => {
		const meta = [ex('a', 'Bench Press')];
		const rows = [le('a', [W(40), W(55), S(80, 8, true), S(80), S(80)])];
		// a stale pointer on the first warm-up changes nothing
		const queue = upcomingSets(rows, meta, [[60, 60, 120, 120, 120]], 75, 0, 0);
		expect(queue.map((q) => `${q.set} ${q.detail}`)).toEqual(['3 set 2/3 · 80×8', '4 set 3/3 · 80×8']);
		// and the queue still agrees with the order the store walks
		const walked = logAll(rows);
		expect(walked).toEqual(['a3', 'a4']);
	});
	it('upcomingSets: a queue that starts at an open working set skips the warm-ups before it', () => {
		const meta = [ex('a', 'Bench Press')];
		const rows = [le('a', [W(40), S(80), S(80)])];
		// pointer on set 1 (ahead of the open warm-up): once it is listed, the warm-up is skipped
		const queue = upcomingSets(rows, meta, [[60, 120, 120]], 75, 0, 1);
		expect(queue.map((q) => q.set)).toEqual([1, 2]);
	});
});
