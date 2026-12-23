import { describe, it, expect } from 'vitest';
import { applySuggestion, computeSuggestion, stampEditedTargets, suggestionTargetLabel } from '$lib/progression';
import type { Exercise, WorkoutSession, LoggedSet, PlannedSet, Template } from '$lib/types';

const exercise = (o: Partial<Exercise>): Exercise => ({
	id: 'inc',
	name: 'Incline',
	equipment: 'barbell',
	primaryMuscles: [],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'total',
	defaultTargetReps: 8,
	weightStep: 2.5,
	...o
});
const set = (o: Partial<LoggedSet>): LoggedSet => ({ index: 0, completed: true, ...o });
const session = (exerciseId: string, sets: LoggedSet[]): WorkoutSession => ({
	id: 's',
	startedAt: '',
	endedAt: '2026-01-01T00:00:00Z',
	sourceTemplateId: 't',
	exercises: [{ exerciseId, sets }]
});

describe('computeSuggestion', () => {
	it('null with no history', () => {
		expect(computeSuggestion(exercise({}), undefined)).toBeNull();
	});
	it('null if exercise absent from last session', () => {
		expect(computeSuggestion(exercise({ id: 'inc' }), session('other', [set({ reps: 8, weight: 40 })]))).toBeNull();
	});
	it('hit target on all working sets → bumps weight by step', () => {
		const sg = computeSuggestion(
			exercise({ defaultTargetReps: 8, weightStep: 2.5 }),
			session('inc', [set({ reps: 8, weight: 40 }), set({ reps: 9, weight: 40 })])
		);
		expect(sg?.hit).toBe(true);
		expect(sg?.nextWeight).toBe(42.5);
		expect(sg?.stepLabel).toBe('+2.5');
	});
	it('missed target → holds weight', () => {
		const sg = computeSuggestion(
			exercise({ defaultTargetReps: 8 }),
			session('inc', [set({ reps: 8, weight: 40 }), set({ reps: 6, weight: 40 })])
		);
		expect(sg?.hit).toBe(false);
		expect(sg?.nextWeight).toBe(40);
		expect(sg?.stepLabel).toBe('hold');
	});
	it('per-side shows ×2 and uses per-side step', () => {
		const sg = computeSuggestion(
			exercise({ loadType: 'per_side', weightStep: 1, defaultTargetReps: 12 }),
			session('inc', [set({ reps: 12, weight: 12.5, perSide: true })])
		);
		expect(sg?.nextWeight).toBe(13.5);
		expect(sg?.last).toContain('×2');
	});
	it('bodyweight hit → +1 rep', () => {
		const sg = computeSuggestion(
			exercise({ id: 'pu', loadType: 'bodyweight', defaultTargetReps: 10 }),
			session('pu', [set({ reps: 10 }), set({ reps: 11 })])
		);
		expect(sg?.nextReps).toBe(11);
		expect(sg?.stepLabel).toBe('+1 rep');
	});
	it('time-hold → +5s', () => {
		const sg = computeSuggestion(
			exercise({ id: 'pl', trackingType: 'time_hold', loadType: 'bodyweight' }),
			session('pl', [set({ durationSec: 45 })])
		);
		expect(sg?.stepLabel).toBe('+5s');
		expect(sg?.last).toBe('0:45 hold');
		expect(sg?.nextDurationSec).toBe(50);
	});
	it('time-hold target hit → +5s', () => {
		const sg = computeSuggestion(
			exercise({ id: 'pl', trackingType: 'time_hold', loadType: 'bodyweight', defaultTargetDurationSec: 45 }),
			session('pl', [set({ durationSec: 45 })])
		);
		expect(sg?.hit).toBe(true);
		expect(sg?.stepLabel).toBe('+5s');
		expect(sg?.nextDurationSec).toBe(50);
	});
	it('time-hold target missed → hold, keeps duration', () => {
		const sg = computeSuggestion(
			exercise({ id: 'pl', trackingType: 'time_hold', loadType: 'bodyweight', defaultTargetDurationSec: 60 }),
			session('pl', [set({ durationSec: 30 })])
		);
		expect(sg?.hit).toBe(false);
		expect(sg?.stepLabel).toBe('hold');
		expect(sg?.nextDurationSec).toBe(30);
		expect(sg?.heldForRecovery).toBe(false);
		expect(sg?.last).toBe('0:30 hold');
	});
	it('time-hold target hit while strained → held for recovery', () => {
		const sg = computeSuggestion(
			exercise({ id: 'pl', trackingType: 'time_hold', loadType: 'bodyweight', defaultTargetDurationSec: 45 }),
			session('pl', [set({ durationSec: 50 })]),
			{ readiness: 'strained' }
		);
		expect(sg?.hit).toBe(true);
		expect(sg?.stepLabel).toBe('hold (recovery)');
		expect(sg?.heldForRecovery).toBe(true);
	});
	it('cardio → null (log-only)', () => {
		const sg = computeSuggestion(
			exercise({ id: 'tm', trackingType: 'cardio', loadType: 'total' }),
			session('tm', [set({ timeSec: 600, incline: 6, speed: 6 })])
		);
		expect(sg).toBeNull();
	});

	describe('readiness nudge', () => {
		const hitSession = () => session('inc', [set({ reps: 8, weight: 40 }), set({ reps: 9, weight: 40 })]);

		it("strained holds the load even on a hit, and flags heldForRecovery", () => {
			const sg = computeSuggestion(exercise({ defaultTargetReps: 8, weightStep: 2.5 }), hitSession(), {
				readiness: 'strained'
			})!;
			expect(sg.hit).toBe(true);
			expect(sg.nextWeight).toBe(40); // held, not 42.5
			expect(sg.stepLabel).toBe('hold (recovery)');
			expect(sg.heldForRecovery).toBe(true);
		});

		it('fresh/moderate progress normally (recovery-agnostic)', () => {
			for (const readiness of ['fresh', 'moderate'] as const) {
				const sg = computeSuggestion(exercise({ defaultTargetReps: 8, weightStep: 2.5 }), hitSession(), { readiness })!;
				expect(sg.nextWeight).toBe(42.5);
				expect(sg.heldForRecovery).toBe(false);
			}
		});

		it('no opts ⇒ unchanged behavior (no heldForRecovery)', () => {
			const sg = computeSuggestion(exercise({ defaultTargetReps: 8, weightStep: 2.5 }), hitSession())!;
			expect(sg.nextWeight).toBe(42.5);
			expect(sg.heldForRecovery).toBe(false);
		});

		it('strained does not rescue a miss — still a plain hold', () => {
			const sg = computeSuggestion(
				exercise({ defaultTargetReps: 8 }),
				session('inc', [set({ reps: 8, weight: 40 }), set({ reps: 6, weight: 40 })]),
				{ readiness: 'strained' }
			)!;
			expect(sg.hit).toBe(false);
			expect(sg.nextWeight).toBe(40);
			expect(sg.stepLabel).toBe('hold'); // not "hold · recovery" — the miss, not recovery, held it
			expect(sg.heldForRecovery).toBe(false);
		});

		it('bodyweight strained holds reps', () => {
			const sg = computeSuggestion(
				exercise({ id: 'pu', loadType: 'bodyweight', defaultTargetReps: 10 }),
				session('pu', [set({ reps: 10 }), set({ reps: 11 })]),
				{ readiness: 'strained' }
			)!;
			expect(sg.nextReps).toBe(10);
			expect(sg.stepLabel).toBe('hold (recovery)');
		});
	});
});

describe('the user\'s own steps (Settings → Auto-progression)', () => {
	const increments = { barbell: 1.25, dumbbellPerSide: 2, machinePin: 10 };
	const flat: PlannedSet[] = [0, 1].map(() => ({ targetWeight: 40, targetReps: 8 }));
	const lifted = () => session('inc', [0, 1].map((index) => set({ index, weight: 40, reps: 8 })));

	it('adds the setting for that kind of equipment, not the exercise\'s own step', () => {
		const next = (over: Partial<Exercise>) => {
			const sg = computeSuggestion(exercise(over), lifted(), { plannedSets: flat, increments })!;
			return [sg.nextSets?.[0].weight, sg.stepLabel, suggestionTargetLabel(sg)];
		};
		// said to the second decimal: "+1.3" and "41.3kg" would not be what goes in the row
		expect(next({ equipment: 'barbell', weightStep: 2.5 })).toEqual([41.25, '+1.25', '41.25kg']);
		expect(next({ equipment: 'dumbbell', loadType: 'per_side', weightStep: 1 })).toEqual([42, '+2', '42kg']);
		expect(next({ equipment: 'machine', weightStep: 5 })).toEqual([50, '+10', '50kg']);
		expect(next({ equipment: 'cable', weightStep: 2.5 })).toEqual([42.5, '+2.5', '42.5kg']);
	});

	it('does the same for an exercise with no plan of its own', () => {
		const sg = computeSuggestion(exercise({ equipment: 'machine', weightStep: 5 }), lifted(), { increments })!;
		expect(sg.nextWeight).toBe(50);
		expect(sg.stepLabel).toBe('+10');
	});

	it('never lets a stored zero freeze the weight', () => {
		const stored = { ...increments, barbell: 0 };
		expect(computeSuggestion(exercise({}), lifted(), { plannedSets: flat, increments: stored })!.nextSets?.[0].weight).toBe(42.5);
		expect(computeSuggestion(exercise({}), lifted(), { increments: stored })!.nextWeight).toBe(42.5);
	});

	it('leaves reps, holds and a day held for recovery alone', () => {
		const reps = computeSuggestion(exercise({ equipment: 'machine', loadType: 'bodyweight' }), lifted(), { plannedSets: flat, increments })!;
		expect(reps.nextSets?.[0].reps).toBe(9);
		const held = computeSuggestion(exercise({}), lifted(), { plannedSets: flat, increments, readiness: 'strained' })!;
		expect(held.nextSets?.[0].weight).toBe(40);
	});
});

describe('template progression', () => {
	const plannedSets: PlannedSet[] = [10, 12, 14].map((targetWeight) => ({ targetWeight, targetReps: 5 }));
	const completedPlan = () => session('inc', plannedSets.map((ps, index) => set({ index, weight: ps.targetWeight, reps: ps.targetReps })));

	it('uses each template target instead of the catalog default and preserves unequal loads', () => {
		const ex = exercise({ defaultTargetReps: 10, weightStep: 1 });
		const last = completedPlan();
		const before = structuredClone(last);
		const sg = computeSuggestion(ex, last, { plannedSets })!;
		expect(sg.hit).toBe(true);
		expect(sg.nextSets).toEqual([{ weight: 11 }, { weight: 13 }, { weight: 15 }]);
		expect(suggestionTargetLabel(sg)).toBe('11kg / 13kg / 15kg');
		expect(last).toEqual(before);
	});

	it('compares different rep targets separately', () => {
		const plan = [12, 8, 6].map((targetReps) => ({ targetReps, targetWeight: 40 }));
		const last = session('inc', plan.map((ps, index) => set({ index, weight: 40, reps: ps.targetReps })));
		expect(computeSuggestion(exercise({}), last, { plannedSets: plan })?.hit).toBe(true);
		last.exercises[0].sets[1].reps = 7;
		expect(computeSuggestion(exercise({}), last, { plannedSets: plan })?.hit).toBe(false);
	});

	it('holds when an intended set is missing, without shifting following results', () => {
		const last = completedPlan();
		last.exercises[0].sets.splice(1, 1);
		const sg = computeSuggestion(exercise({}), last, { plannedSets })!;
		expect(sg.hit).toBe(false);
		expect(sg.nextSets?.map((s) => s.weight)).toEqual([10, 12, 14]);
	});

	it('ignores extra sets but rejects ambiguous duplicate indices', () => {
		const last = completedPlan();
		last.exercises[0].sets.push(set({ index: 3, reps: 1, weight: 5 }));
		expect(computeSuggestion(exercise({}), last, { plannedSets })?.hit).toBe(true);
		last.exercises[0].sets[3].index = 0;
		expect(computeSuggestion(exercise({}), last, { plannedSets })?.hit).toBe(false);
	});

	it('does not count missing values or lighter loads as meeting the plan', () => {
		for (const override of [{ reps: undefined }, { reps: NaN }, { weight: 5 }, { weight: undefined }]) {
			const last = completedPlan();
			Object.assign(last.exercises[0].sets[1], override);
			expect(computeSuggestion(exercise({}), last, { plannedSets })?.hit).toBe(false);
		}
	});

	it('holds on low readiness at each set\'s own load, never one top load on every set', () => {
		const last = completedPlan();
		const sg = computeSuggestion(exercise({}), last, { plannedSets, readiness: 'strained' })!;
		expect(sg.heldForRecovery).toBe(true);
		expect(sg.nextSets?.map((s) => s.weight)).toEqual([10, 12, 14]);
		// ...and when the lifter went heavier than the plan, the hold is at what was lifted
		last.exercises[0].sets[2].weight = 20;
		const heavier = computeSuggestion(exercise({}), last, { plannedSets, readiness: 'strained' })!;
		expect(heavier.nextSets?.map((s) => s.weight)).toEqual([10, 12, 20]);
	});

	describe('builds on what was lifted, unless the plan was edited since', () => {
		const flat: PlannedSet[] = [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8 }));
		const lifted = (weights: number[], reps = 8) => session('inc', weights.map((weight, index) => set({ index, weight, reps })));

		it('never steps down from a load the lifter already beat the plan with', () => {
			const sg = computeSuggestion(exercise({}), lifted([85, 85, 85]), { plannedSets: flat })!;
			expect(sg.hit).toBe(true);
			expect(sg.nextSets?.map((s) => s.weight)).toEqual([87.5, 87.5, 87.5]);
			expect(sg.stepLabel).toBe('+2.5');
		});

		it('keeps advancing when the template is never updated after a workout', () => {
			const first = computeSuggestion(exercise({}), lifted([80, 80, 80]), { plannedSets: flat })!;
			expect(first.nextSets?.map((s) => s.weight)).toEqual([82.5, 82.5, 82.5]);
			const second = computeSuggestion(exercise({}), lifted([82.5, 82.5, 82.5]), { plannedSets: flat })!;
			expect(second.nextSets?.map((s) => s.weight)).toEqual([85, 85, 85]);
		});

		it('builds each set on its own lifted load', () => {
			const sg = computeSuggestion(exercise({}), lifted([80, 85, 80]), { plannedSets: flat })!;
			expect(sg.nextSets?.map((s) => s.weight)).toEqual([82.5, 87.5, 82.5]);
		});

		it('holds at the heavier load when reps were missed there, and at the plan when lifted lighter', () => {
			const missed = lifted([85, 85, 85]);
			missed.exercises[0].sets[2].reps = 6;
			const a = computeSuggestion(exercise({}), missed, { plannedSets: flat })!;
			expect(a.hit).toBe(false);
			expect(a.nextSets?.map((s) => s.weight)).toEqual([85, 85, 85]);
			const lighter = computeSuggestion(exercise({}), lifted([75, 75, 75]), { plannedSets: flat })!;
			expect(lighter.hit).toBe(false);
			expect(lighter.nextSets?.map((s) => s.weight)).toEqual([80, 80, 80]);
		});

		it('takes the plan exactly as written when its targets were edited after that session', () => {
			// session() ends 2026-01-01; a deload typed into the template the day after
			const deload: PlannedSet[] = [0, 1, 2].map(() => ({ targetWeight: 70, targetReps: 8 }));
			const sg = computeSuggestion(exercise({}), lifted([85, 85, 85]), { plannedSets: deload, planEditedAt: '2026-01-02T09:00:00.000Z' })!;
			expect(sg.planChanged).toBe(true);
			expect(sg.hit).toBe(false);
			expect(sg.stepLabel).toBe('new plan');
			expect(sg.nextSets?.map((s) => s.weight)).toEqual([70, 70, 70]);
			expect(suggestionTargetLabel(sg)).toBe('70kg');
		});

		it('ignores an edit older than that session — the session was an attempt at it', () => {
			const sg = computeSuggestion(exercise({}), lifted([85, 85, 85]), { plannedSets: flat, planEditedAt: '2025-12-01T09:00:00.000Z' })!;
			expect(sg.planChanged).toBeUndefined();
			expect(sg.nextSets?.map((s) => s.weight)).toEqual([87.5, 87.5, 87.5]);
		});

		it('applies the same floor-and-build rule to bodyweight reps and holds', () => {
			const reps = computeSuggestion(exercise({ loadType: 'bodyweight' }),
				session('inc', [12, 12].map((r, index) => set({ index, reps: r }))),
				{ plannedSets: [{ targetReps: 8 }, { targetReps: 8 }] })!;
			expect(reps.nextSets?.map((s) => s.reps)).toEqual([13, 13]);
			const hold = computeSuggestion(exercise({ trackingType: 'time_hold' }),
				session('inc', [set({ index: 0, durationSec: 90 })]),
				{ plannedSets: [{ targetDurationSec: 60 }] })!;
			expect(hold.nextSets?.map((s) => s.durationSec)).toEqual([95]);
		});

		it('fills a plan without weights from the nearest completed set when its own was skipped', () => {
			const last = lifted([80, 82.5, 85]);
			last.exercises[0].sets.splice(1, 1); // set 2 skipped, pruned at finish
			const sg = computeSuggestion(exercise({}), last, { plannedSets: flat.map(() => ({ targetReps: 8 })) })!;
			expect(sg.hit).toBe(false);
			expect(sg.nextSets?.map((s) => s.weight)).toEqual([80, 80, 85]);
			expect(suggestionTargetLabel(sg)).not.toContain('—');
		});

		it('falls back to the first logged block when the last session has fewer occurrences', () => {
			// template: heavy block then back-off block; the heavy one was skipped last time
			const last = session('inc', [set({ index: 0, weight: 40, reps: 15 })]);
			const backOff = computeSuggestion(exercise({}), last, { plannedSets: [{ targetWeight: 40, targetReps: 15 }], occurrence: 1 })!;
			expect(backOff).not.toBeNull();
			expect(backOff.nextSets?.map((s) => s.weight)).toEqual([42.5]);
		});
	});

	describe('stampEditedTargets', () => {
		const tpl = (exercises: Template['exercises']): Template => ({ id: 't', name: 'T', exercises, groups: [], createdAt: '', updatedAt: '' });
		const te = (exerciseId: string, weights: number[], extra: Partial<Template['exercises'][number]> = {}) => ({
			exerciseId, plannedSets: weights.map((targetWeight) => ({ targetWeight, targetReps: 8, targetRestSec: 90 })), ...extra
		});
		const NOW = '2026-02-01T00:00:00.000Z';

		it('stamps only the exercises whose weight, reps or hold targets changed', () => {
			const original = tpl([te('a', [80, 80]), te('b', [40, 40], { targetsEditedAt: '2025-01-01T00:00:00.000Z' })]);
			const draft = structuredClone(original);
			draft.exercises[0].plannedSets[1].targetWeight = 70;
			draft.exercises[1].plannedSets[0].targetRestSec = 120; // rest is not a progression target
			draft.exercises[1].setupNote = 'seat 4';
			stampEditedTargets(draft, original, NOW);
			expect(draft.exercises[0].targetsEditedAt).toBe(NOW);
			expect(draft.exercises[1].targetsEditedAt).toBe('2025-01-01T00:00:00.000Z');
		});

		it('stamps added exercises, added or removed sets, and everything in a new template', () => {
			const original = tpl([te('a', [80, 80])]);
			const draft = structuredClone(original);
			draft.exercises[0].plannedSets.pop();
			draft.exercises.push(te('c', [20]));
			stampEditedTargets(draft, original, NOW);
			expect(draft.exercises.map((e) => e.targetsEditedAt)).toEqual([NOW, NOW]);
			const fresh = tpl([te('a', [80])]);
			stampEditedTargets(fresh, null, NOW);
			expect(fresh.exercises[0].targetsEditedAt).toBe(NOW);
		});

		it('pairs a repeated exercise by occurrence, so reordering untouched blocks stamps nothing new', () => {
			const original = tpl([te('a', [100]), te('b', [50]), te('a', [60])]);
			const draft = structuredClone(original);
			draft.exercises.reverse(); // a(60), b(50), a(100): both a-blocks now differ from their pair
			stampEditedTargets(draft, original, NOW);
			expect(draft.exercises.map((e) => e.targetsEditedAt)).toEqual([NOW, undefined, NOW]);
			const same = structuredClone(original);
			[same.exercises[0], same.exercises[1]] = [same.exercises[1], same.exercises[0]]; // b, a(100), a(60)
			stampEditedTargets(same, original, NOW);
			expect(same.exercises.map((e) => e.targetsEditedAt)).toEqual([undefined, undefined, undefined]);
		});
	});

	it('uses matching history to fill unspecified loads, without copying the heaviest to every set', () => {
		const sg = computeSuggestion(exercise({ weightStep: 1 }), completedPlan(), {
			plannedSets: plannedSets.map(() => ({ targetReps: 5 }))
		})!;
		expect(sg.nextSets?.map((s) => s.weight)).toEqual([11, 13, 15]);
	});

	it('keeps bodyweight and time-hold targets separate, requiring every hold to meet its target', () => {
		const reps = [12, 8, 6];
		const sg = computeSuggestion(exercise({ loadType: 'bodyweight' }),
			session('inc', reps.map((reps, index) => set({ index, reps }))),
			{ plannedSets: reps.map((targetReps) => ({ targetReps })) })!;
		expect(sg.nextSets?.map((s) => s.reps)).toEqual([13, 9, 7]);
		const holds = [60, 45, 30];
		const last = session('inc', holds.map((durationSec, index) => set({ index, durationSec })));
		const ex = exercise({ trackingType: 'time_hold', defaultTargetDurationSec: 90 });
		const opts = { plannedSets: holds.map((targetDurationSec) => ({ targetDurationSec })) };
		expect(computeSuggestion(ex, last, opts)?.nextSets?.map((s) => s.durationSec)).toEqual([65, 50, 35]);
		last.exercises[0].sets[1].durationSec = 40;
		expect(computeSuggestion(ex, last, opts)?.hit).toBe(false);
	});

	it('selects the corresponding repeated exercise occurrence', () => {
		const last = completedPlan();
		last.exercises.push({ exerciseId: 'inc', sets: [set({ index: 0, reps: 12, weight: 6 })] });
		const sg = computeSuggestion(exercise({ weightStep: 1 }), last, {
			plannedSets: [{ targetReps: 12, targetWeight: 6 }], occurrence: 1
		})!;
		expect(sg.hit).toBe(true);
		expect(sg.nextSets).toEqual([{ weight: 7 }]);
	});

	it('applies per-set targets only to uncompleted rows', () => {
		const sets = completedPlan().exercises[0].sets;
		sets[1].completed = false;
		sets[2].completed = false;
		const done = structuredClone(sets[0]);
		const sg = computeSuggestion(exercise({ weightStep: 1 }), completedPlan(), { plannedSets })!;
		applySuggestion(sets, sg);
		expect(sets[0]).toEqual(done);
		expect(sets.map((s) => s.weight)).toEqual([10, 13, 15]);
		expect(sets.map((s) => s.reps)).toEqual([5, 5, 5]);
	});
});
