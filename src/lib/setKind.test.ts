import { describe, expect, it } from 'vitest';
import { isWarmup, lastWorkOrAny, pairWithPlan, setNames, setWarmup, warmupLadder, withWarmupLadder, workSets } from '$lib/setKind';
import { exerciseVolume, sessionSetCount, sessionVolume, templateDerived } from '$lib/compute';
import { applySuggestion, computeSuggestion, stampEditedTargets, suggestionTargetLabel, topCompletedLoad } from '$lib/progression';
import { exerciseHistory, nextTargetLabel } from '$lib/exerciseHistory';
import { applyFullSync, applyWeightsOnlySync, forkTemplateFromSession, templateDiff } from '$lib/templateSync';
import type { Exercise, LoggedSet, PlannedSet, Template, WorkoutSession } from '$lib/types';

const bench: Exercise = {
	id: 'bench', name: 'Bench Press', equipment: 'barbell', primaryMuscles: ['Chest'], secondaryMuscles: [],
	trackingType: 'weight_reps', loadType: 'total', defaultTargetReps: 8, weightStep: 2.5, defaultRestSec: 120
};
const W = (index: number, weight: number, reps: number): LoggedSet => ({ index, completed: true, weight, reps, kind: 'warmup' });
const S = (index: number, weight: number, reps: number, completed = true): LoggedSet => ({ index, completed, weight, reps });
const session = (sets: LoggedSet[]): WorkoutSession => ({
	id: 's', sourceTemplateId: 't', startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T11:00:00.000Z',
	exercises: [{ exerciseId: 'bench', sets }]
});
// 40 and 60 to warm up, then 3 × 8 at 80
const ramped = () => session([W(0, 40, 8), W(1, 60, 5), S(2, 80, 8), S(3, 80, 8), S(4, 80, 8)]);
const plan: PlannedSet[] = [
	{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, { targetWeight: 60, targetReps: 5, kind: 'warmup' },
	{ targetWeight: 80, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }
];

describe('what a warm-up is', () => {
	it('is marked on the set, and unmarking leaves no key behind', () => {
		const set: LoggedSet = { index: 0, completed: true };
		expect(isWarmup(set)).toBe(false);
		setWarmup(set, true);
		expect(set.kind).toBe('warmup');
		setWarmup(set, false);
		expect('kind' in set).toBe(false);
		expect(isWarmup(undefined)).toBe(false);
	});
	it('numbers working sets among themselves, so the first real set is Set 1', () => {
		expect(setNames(ramped().exercises[0].sets)).toEqual([
			{ mark: 'W', name: 'Warm-up 1' }, { mark: 'W', name: 'Warm-up 2' },
			{ mark: '1', name: 'Set 1' }, { mark: '2', name: 'Set 2' }, { mark: '3', name: 'Set 3' }
		]);
		// no warm-ups: exactly the numbering there always was
		expect(setNames([{}, {}, {}]).map((n) => n.name)).toEqual(['Set 1', 'Set 2', 'Set 3']);
	});
	it('finds the last working set to copy for "one more set"', () => {
		expect(lastWorkOrAny([{ kind: 'warmup' as const, n: 1 }, { n: 2 }, { kind: 'warmup' as const, n: 3 }])).toEqual({ n: 2 });
		expect(lastWorkOrAny([{ kind: 'warmup' as const, n: 1 }])).toEqual({ kind: 'warmup', n: 1 });
		expect(lastWorkOrAny([])).toBeUndefined();
	});
});

describe('what counts as training', () => {
	it('volume, set counts and the training sets leave warm-ups out', () => {
		const s = ramped();
		expect(workSets(s.exercises[0].sets).map((x) => x.index)).toEqual([2, 3, 4]);
		expect(exerciseVolume(s.exercises[0].sets)).toBe(3 * 80 * 8); // not + 40×8 + 60×5
		expect(sessionVolume(s)).toBe(1920);
		expect(sessionSetCount(s)).toBe(3);
	});
	it('a template counts its working sets but times all of them', () => {
		const tpl: Template = { id: 't', name: 'T', groups: [], createdAt: '', updatedAt: '', exercises: [{ exerciseId: 'bench', plannedSets: plan.map((ps) => ({ ...ps, targetRestSec: 60 })) }] };
		const d = templateDerived(tpl, new Map([['bench', bench]]));
		expect(d.setCount).toBe(3);
		expect(d.estDurationSec).toBe(5 * (35 + 60));
	});
	it('the exercise history shows working sets only', () => {
		const h = exerciseHistory([ramped()], 'bench');
		expect(h.entries[0].sets.map((x) => x.weight)).toEqual([80, 80, 80]);
		// a session where only the warm-ups were done is not a session of this exercise
		expect(exerciseHistory([session([W(0, 40, 8)])], 'bench').entries).toEqual([]);
	});
});

describe('progression with warm-ups', () => {
	it('without a plan: a light first set no longer reads as a miss, or as the load to build on', () => {
		// before: 40×8, 60×5, then 3×8 at 80 → "missed" (60×5 < 8 reps)
		const sg = computeSuggestion(bench, ramped())!;
		expect(sg.hit).toBe(true);
		expect(sg.nextWeight).toBe(82.5);
		expect(sg.last).toBe('8×80kg');
		expect(topCompletedLoad(bench, ramped())).toEqual({ weight: 80 });
		// the same sets with nothing marked: this is what marking fixes
		const unmarked = ramped();
		unmarked.exercises[0].sets.forEach((x) => delete x.kind);
		expect(computeSuggestion(bench, unmarked)!.hit).toBe(false);
	});
	it('only warm-ups logged says nothing about the exercise', () => {
		expect(computeSuggestion(bench, session([W(0, 40, 8), S(1, 80, 8, false)]))).toBeNull();
		expect(topCompletedLoad(bench, session([W(0, 40, 8)]))).toBeNull();
	});
	it('with a plan: warm-up rows keep their numbers, working rows take the step', () => {
		const sg = computeSuggestion(bench, ramped(), { plannedSets: plan })!;
		expect(sg.hit).toBe(true);
		expect(sg.nextSets).toEqual([
			{ weight: 40, warmup: true }, { weight: 60, warmup: true },
			{ weight: 82.5 }, { weight: 82.5 }, { weight: 82.5 }
		]);
		// the target shown is the training target, not the ladder
		expect(suggestionTargetLabel(sg)).toBe('82.5kg');
		expect(nextTargetLabel(sg)).toBe('82.5 kg');
		expect(sg.last).toBe('8×80kg');
	});
	it('a skipped or missed warm-up does not cost the step; a missed working set does', () => {
		const noWarmups = session([S(2, 80, 8), S(3, 80, 8), S(4, 80, 8)]); // went straight in
		expect(computeSuggestion(bench, noWarmups, { plannedSets: plan })!.hit).toBe(true);
		const lightWarmup = ramped();
		lightWarmup.exercises[0].sets[0].weight = 20;
		lightWarmup.exercises[0].sets[1].reps = 2;
		expect(computeSuggestion(bench, lightWarmup, { plannedSets: plan })!.hit).toBe(true);
		const missed = ramped();
		missed.exercises[0].sets[4].reps = 6;
		expect(computeSuggestion(bench, missed, { plannedSets: plan })!.hit).toBe(false);
	});
	it('a planned working set that was done as a warm-up: two of three working sets were done', () => {
		const flat: PlannedSet[] = [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8 }));
		const last = session([W(0, 40, 8), S(1, 82.5, 8), S(2, 82.5, 8)]); // set 1 re-marked mid-workout
		const sg = computeSuggestion(bench, last, { plannedSets: flat })!;
		expect(sg.hit).toBe(false); // the plan asks for three
		// sets 2 and 3 are still sets 2 and 3; row 1 was not done as a working set and holds
		// the plan — 40 is never a load to build on
		expect(sg.nextSets?.map((x) => x.weight)).toEqual([80, 82.5, 82.5]);
	});
	it('a template that has just gained a ladder keeps the step the last workout earned', () => {
		// last workout, before the ladder: 3 × 8 at 85 against a plan of 80 — rows 0..2
		const before = session([S(0, 85, 8), S(1, 85, 8), S(2, 85, 8)]);
		const sg = computeSuggestion(bench, before, { plannedSets: plan })!; // working rows are now 2..4
		expect(sg.hit).toBe(true);
		expect(sg.nextSets).toEqual([
			{ weight: 40, warmup: true }, { weight: 60, warmup: true },
			{ weight: 87.5 }, { weight: 87.5 }, { weight: 87.5 }
		]);
		// and adding the ladder is not "a new plan": the working targets did not change
		const flat: Template = { id: 't', name: 'T', groups: [], createdAt: '', updatedAt: '', exercises: [{ exerciseId: 'bench', plannedSets: plan.slice(2) }] };
		const laddered = structuredClone(flat);
		laddered.exercises[0].plannedSets = structuredClone(plan);
		laddered.exercises[0].plannedSets[0].targetWeight = 45; // ...nor is changing a ramp-up weight
		stampEditedTargets(laddered, flat, 'NOW');
		expect(laddered.exercises[0].targetsEditedAt).toBeUndefined();
	});
	it('the same exercise in a template with a ladder and one without still progresses', () => {
		const flat: PlannedSet[] = [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8 }));
		// last done WITH the ladder, now the flat template
		expect(computeSuggestion(bench, ramped(), { plannedSets: flat })!.nextSets?.map((x) => x.weight)).toEqual([82.5, 82.5, 82.5]);
		expect(computeSuggestion(bench, ramped(), { plannedSets: flat })!.hit).toBe(true);
	});
	it('a blank plan takes each row\'s weight from a set of its own kind', () => {
		const blank: PlannedSet[] = [{ targetReps: 8, kind: 'warmup' }, { targetReps: 8 }, { targetReps: 8 }];
		// last session was flat (no warm-ups): the warm-up row has nothing to copy — not 85
		const flatLast = session([S(0, 85, 8), S(1, 85, 8)]);
		expect(computeSuggestion(bench, flatLast, { plannedSets: blank, hold: true })!.nextSets).toEqual([{ weight: undefined, warmup: true }, { weight: 85 }, { weight: 85 }]);
		// last session had a ladder, the plan is flat and blank: working rows take 80, never 40 / 60
		const flatBlank: PlannedSet[] = [0, 1, 2].map(() => ({ targetReps: 8 }));
		expect(computeSuggestion(bench, ramped(), { plannedSets: flatBlank, hold: true })!.nextSets?.map((x) => x.weight)).toEqual([80, 80, 80]);
	});
	it('a plan of nothing but warm-ups has no target', () => {
		expect(computeSuggestion(bench, ramped(), { plannedSets: plan.slice(0, 2) })).toBeNull();
	});
	it('applies per-row targets to warm-up rows, but never one exercise-wide weight', () => {
		const rows: LoggedSet[] = [{ index: 0, completed: false, weight: 40, kind: 'warmup' }, { index: 1, completed: false, weight: 80 }];
		applySuggestion(rows, { last: '', stepLabel: '', hit: true, nextWeight: 82.5 });
		expect(rows.map((x) => x.weight)).toEqual([40, 82.5]);
		applySuggestion(rows, { last: '', stepLabel: '', hit: true, nextSets: [{ weight: 42.5, warmup: true }, { weight: 85 }] });
		expect(rows.map((x) => x.weight)).toEqual([42.5, 85]);
	});
	it('pairs by index when the layout matches, and in order within a kind when it does not', () => {
		const ids = (rows: ({ index: number } | undefined)[]) => rows.map((r) => r?.index);
		// run against this plan, middle working set skipped: its row stays empty
		expect(ids(pairWithPlan(plan, [W(0, 40, 8), W(1, 60, 5), S(2, 80, 8), S(4, 80, 8)]))).toEqual([0, 1, 2, undefined, 4]);
		// an extra set added at the end is nobody's row
		expect(ids(pairWithPlan(plan.slice(2), [S(0, 80, 8), S(1, 80, 8), S(2, 80, 8), S(3, 80, 8)]))).toEqual([0, 1, 2]);
		// logged before the ladder existed
		expect(ids(pairWithPlan(plan, [S(0, 85, 8), S(1, 85, 8), S(2, 85, 8)]))).toEqual([undefined, undefined, 0, 1, 2]);
		// warm-ups skipped, then the template was rebuilt from that workout
		expect(ids(pairWithPlan(plan.slice(2), [S(2, 80, 8), S(3, 80, 8), S(4, 80, 8)]))).toEqual([2, 3, 4]);
		// indices that are not unique say nothing: by position
		expect(ids(pairWithPlan(plan.slice(2), [S(0, 80, 8), S(0, 81, 8)]))).toEqual([0, 0, undefined]);
	});
	it('marking a working set as a warm-up IS a change of plan — there is one working set fewer', () => {
		const before: Template = { id: 't', name: 'T', groups: [], createdAt: '', updatedAt: '', exercises: [{ exerciseId: 'bench', plannedSets: [{ targetWeight: 40, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }] }] };
		const draft = structuredClone(before);
		draft.exercises[0].plannedSets[0].kind = 'warmup';
		stampEditedTargets(draft, before, 'NOW');
		expect(draft.exercises[0].targetsEditedAt).toBe('NOW');
	});
});

describe('the warm-up ladder', () => {
	it('ramps to the working weight in loadable steps', () => {
		expect(warmupLadder(80, bench)).toEqual([{ weight: 40, reps: 8 }, { weight: 55, reps: 5 }, { weight: 67.5, reps: 3 }]);
		expect(warmupLadder(100, bench)).toEqual([{ weight: 50, reps: 8 }, { weight: 70, reps: 5 }, { weight: 85, reps: 3 }]);
	});
	it('never goes under the bar, repeats a rung, or reaches the working weight', () => {
		expect(warmupLadder(30, bench)).toEqual([{ weight: 20, reps: 8 }, { weight: 25, reps: 3 }]);
		// the bar is 89% of 22.5: not eight reps of it — only the 85% rung, which IS the bar
		expect(warmupLadder(22.5, bench)).toEqual([{ weight: 20, reps: 3 }]);
		expect(warmupLadder(25, bench)).toEqual([{ weight: 20, reps: 8 }, { weight: 22.5, reps: 3 }]);
		expect(warmupLadder(20, bench)).toEqual([]);
		// a dumbbell has no bar: it steps from one increment
		expect(warmupLadder(10, { ...bench, equipment: 'dumbbell', loadType: 'per_side', weightStep: 1 })).toEqual([{ weight: 5, reps: 8 }, { weight: 7, reps: 5 }, { weight: 9, reps: 3 }]);
	});
	it('rounds to the user\'s own step for a barbell, dumbbell or machine', () => {
		const steps = { barbell: 1.25, dumbbellPerSide: 2, machinePin: 10 };
		const weights = (w: number, over: Partial<Exercise> = {}) => warmupLadder(w, { ...bench, ...over }, steps).map((r) => r.weight);
		expect(weights(80)).toEqual([40, 56.25, 67.5]); // 55 and 67.5 in steps of 2.5
		expect(weights(82.5)).toEqual([41.25, 57.5, 70]);
		expect(weights(20, { equipment: 'dumbbell', loadType: 'per_side', weightStep: 1 })).toEqual([10, 14, 18]);
		expect(weights(60, { equipment: 'machine', weightStep: 5 })).toEqual([30, 40, 50]);
		// a cable keeps its own
		expect(weights(80, { equipment: 'cable', weightStep: 2.5 })).toEqual([40, 55, 67.5]);
		// a stored zero is not a step
		expect(warmupLadder(80, bench, { ...steps, barbell: 0 })).toEqual(warmupLadder(80, bench));
	});
	it('counts a bar\'s steps from the bar: 20, 23, 26 …', () => {
		const three = { barbell: 3, dumbbellPerSide: 1, machinePin: 5 };
		expect(warmupLadder(80, bench, three).map((r) => r.weight)).toEqual([41, 56, 68]);
		for (const rung of warmupLadder(95, bench, three)) expect((rung.weight - 20) % 3).toBe(0);
	});
	it('rises strictly and stays under the working weight, whatever the step', () => {
		// it did not: a 15 kg machine lift "warmed up" with three reps at 15
		expect(warmupLadder(15, { ...bench, equipment: 'machine', weightStep: 5 })).toEqual([{ weight: 10, reps: 8 }]);
		// counted by hand: an expect() for each of 60,000 rungs took over 5 s on a busy Mac
		const wrong: string[] = [];
		let rungsSeen = 0;
		for (const equipment of ['barbell', 'machine', 'dumbbell'] as const) {
			for (const step of [0.5, 1, 1.25, 2, 2.5, 3, 5, 7, 10, 20]) {
				const steps = { barbell: step, dumbbellPerSide: step, machinePin: step };
				for (let w = 1; w <= 200; w += 0.25) {
					const rungs = warmupLadder(w, { ...bench, equipment }, steps);
					let previous = 0;
					for (const { weight, reps } of rungs) {
						rungsSeen++;
						// eight or five reps right under the working weight is a working set
						const light = reps <= 3 || weight <= w * 0.87;
						if (!(weight > previous && weight < w && light)) wrong.push(`${equipment}, step ${step}, working ${w}: ${JSON.stringify(rungs)}`);
						previous = weight;
					}
				}
			}
		}
		expect(wrong.slice(0, 5)).toEqual([]);
		expect(rungsSeen).toBeGreaterThan(30_000);
	});
	it('offers nothing for bodyweight or timed exercises, or without a weight', () => {
		expect(warmupLadder(80, { ...bench, loadType: 'bodyweight' })).toEqual([]);
		expect(warmupLadder(80, { ...bench, trackingType: 'time_hold' })).toEqual([]);
		expect(warmupLadder(undefined, bench)).toEqual([]);
		expect(warmupLadder(0, bench)).toEqual([]);
	});
	it('puts the ladder ahead of the working sets and replaces an old one', () => {
		const work: PlannedSet[] = [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8, targetRestSec: 120 }));
		const built = withWarmupLadder(work, bench)!;
		expect(built.map((ps) => [ps.kind ?? 'work', ps.targetWeight, ps.targetReps, ps.targetRestSec])).toEqual([
			['warmup', 40, 8, 60], ['warmup', 55, 5, 60], ['warmup', 67.5, 3, 60],
			['work', 80, 8, 120], ['work', 80, 8, 120], ['work', 80, 8, 120]
		]);
		expect(built[3]).not.toBe(work[0]); // copies, never the caller's objects
		// the working weight went up: regenerate rather than stack a second ladder
		const heavier = built.map((ps) => (ps.kind ? ps : { ...ps, targetWeight: 100 }));
		expect(withWarmupLadder(heavier, bench)!.map((ps) => ps.targetWeight)).toEqual([50, 70, 85, 100, 100, 100]);
		expect(withWarmupLadder([{ targetReps: 8 }], bench)).toBeNull(); // no weight to build from
		expect(withWarmupLadder(work, bench, { barbell: 10, dumbbellPerSide: 1, machinePin: 5 })!.map((ps) => ps.targetWeight)).toEqual([40, 60, 70, 80, 80, 80]);
	});
});

describe('template sync keeps the mark', () => {
	const catalog = new Map([['bench', bench]]);
	const tpl = (plannedSets: PlannedSet[]): Template => ({ id: 't', name: 'T', groups: [], createdAt: '', updatedAt: '', exercises: [{ exerciseId: 'bench', groupId: null, plannedSets }] });
	const flat: PlannedSet[] = [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8, targetRestSec: 120 }));

	it('"update whole template" carries warm-ups into the plan', () => {
		const out = applyFullSync(tpl(flat), ramped(), catalog);
		expect(out.exercises[0].plannedSets.map((ps) => ps.kind ?? 'work')).toEqual(['warmup', 'warmup', 'work', 'work', 'work']);
		expect('kind' in out.exercises[0].plannedSets[2]).toBe(false);
	});
	it('"weights only" never changes which sets are warm-ups, or how many there are', () => {
		// set 1 was re-marked as a warm-up mid-workout: rows 2 and 3 take their own sets'
		// numbers, row 1 keeps the plan's, and the 40 goes nowhere
		const last = session([W(0, 40, 8), S(1, 80, 8), S(2, 82.5, 8)]);
		const out = applyWeightsOnlySync(tpl(flat), last, catalog).exercises[0].plannedSets;
		expect(out.map((ps) => [ps.kind ?? 'work', ps.targetWeight])).toEqual([['work', 80], ['work', 80], ['work', 82.5]]);
		// a warm-up row swiped away mid-workout renumbers the rest; nothing changes kind
		const laddered: PlannedSet[] = [{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, { targetWeight: 55, targetReps: 5, kind: 'warmup' }, ...flat];
		const removed = session([W(0, 57.5, 5), S(1, 82.5, 8), S(2, 82.5, 8), S(3, 82.5, 8)]);
		const kept = applyWeightsOnlySync(tpl(laddered), removed, catalog).exercises[0].plannedSets;
		expect(kept.map((ps) => [ps.kind ?? 'work', ps.targetWeight])).toEqual([['warmup', 57.5], ['warmup', 55], ['work', 82.5], ['work', 82.5], ['work', 82.5]]);
	});
	it('a skipped warm-up is not a difference; a missing working set or an added warm-up is', () => {
		const laddered: PlannedSet[] = [{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, ...flat];
		const skippedWarmup = session([S(1, 80, 8), S(2, 80, 8), S(3, 80, 8)]); // went straight in
		expect(templateDiff(tpl(laddered), skippedWarmup, catalog).changed).toBe(false);
		expect(templateDiff(tpl(laddered), session([W(0, 40, 8), S(1, 80, 8), S(2, 80, 8)]), catalog).changed).toBe(true);
		expect(templateDiff(tpl(flat), session([W(0, 40, 8), S(1, 80, 8), S(2, 80, 8), S(3, 80, 8)]), catalog).changed).toBe(true);
	});
	it('a fork after skipped warm-ups keeps each working set\'s own rest', () => {
		const laddered: PlannedSet[] = [{ targetWeight: 40, targetReps: 8, targetRestSec: 60, kind: 'warmup' }, ...flat.map((ps) => ({ ...ps, targetRestSec: 180 }))];
		const fork = forkTemplateFromSession(tpl(laddered), session([S(1, 82.5, 8), S(2, 82.5, 8), S(3, 82.5, 8)]), catalog, 'Fork');
		expect(fork.exercises[0].plannedSets.map((ps) => ps.targetRestSec)).toEqual([180, 180, 180]);
	});
	it('re-marking a set is a difference worth offering to sync', () => {
		const same = session([S(0, 80, 8), S(1, 80, 8), S(2, 80, 8)]);
		expect(templateDiff(tpl(flat), same, catalog).changed).toBe(false);
		const remarked = session([{ ...S(0, 80, 8), kind: 'warmup' }, S(1, 80, 8), S(2, 80, 8)]);
		expect(templateDiff(tpl(flat), remarked, catalog).changed).toBe(true);
	});
});
