import { describe, it, expect } from 'vitest';
import {
	applyFullSync,
	applyWeightsOnlySync,
	buildTemplateFromSession,
	forkTemplateFromSession,
	freeTemplateName,
	suggestForkName,
	templateDiff,
	templateNameTaken,
	type SetRest
} from '$lib/templateSync';
import type { Exercise, Template, WorkoutSession } from '$lib/types';

const press: Exercise = {
	id: 'press',
	name: 'Dumbbell Shoulder Press',
	equipment: 'dumbbell',
	primaryMuscles: ['Shoulders'],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'per_side',
	defaultTargetReps: 10,
	weightStep: 1,
	defaultRestSec: 90
};
const curl: Exercise = {
	id: 'curl',
	name: 'Dumbbell Bicep Curl',
	equipment: 'dumbbell',
	primaryMuscles: ['Biceps'],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'per_side',
	defaultTargetReps: 12,
	weightStep: 1,
	defaultRestSec: 45
};
// distance-mode cardio: the erg/rower shape, where metres are the target that matters
const rower: Exercise = {
	id: 'rower',
	name: 'Concept2 Rower',
	equipment: 'cardio',
	primaryMuscles: ['Back'],
	secondaryMuscles: [],
	trackingType: 'cardio',
	loadType: 'total',
	cardioMetric: 'distance',
	defaultRestSec: 120
};
const exById = new Map([
	['press', press],
	['curl', curl],
	['rower', rower]
]);

const template: Template = {
	id: 'tpl-1',
	name: 'Shoulder Core',
	exercises: [
		{
			exerciseId: 'press',
			groupId: null,
			plannedSets: [
				{ targetReps: 10, targetWeight: 12, targetRestSec: 90 },
				{ targetReps: 10, targetWeight: 12, targetRestSec: 90 }
			]
		}
	],
	groups: [],
	createdAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-01T00:00:00Z'
};

function session(over: Partial<WorkoutSession> = {}): WorkoutSession {
	return {
		id: 'sess-1',
		startedAt: '2026-06-01T10:00:00Z',
		endedAt: '2026-06-01T10:45:00Z',
		sourceTemplateId: 'tpl-1',
		title: 'Shoulder Core',
		exercises: [
			{
				exerciseId: 'press',
				groupId: null,
				sets: [
					{ index: 0, completed: true, reps: 12, weight: 14, restTakenSec: 100 },
					{ index: 1, completed: true, reps: 11, weight: 14, restTakenSec: 95 }
				]
			}
		],
		...over
	};
}

describe('applyWeightsOnlySync pairs by set index', () => {
	const three: Template = { ...template, exercises: [{ exerciseId: 'press', groupId: null, plannedSets: [10, 12, 14].map((targetWeight) => ({ targetWeight, targetReps: 5 })) }] };

	it('a skipped middle set leaves its own target alone and does not shift the next one up', () => {
		// finish() pruned unticked set 2 but kept the survivors' indices: [0, 2]
		const s = session({ exercises: [{ exerciseId: 'press', groupId: null, sets: [
			{ index: 0, completed: true, reps: 5, weight: 11 },
			{ index: 2, completed: true, reps: 5, weight: 15 }
		] }] });
		const result = applyWeightsOnlySync(three, s);
		expect(result.exercises[0].plannedSets.map((ps) => ps.targetWeight)).toEqual([11, 12, 15]);
	});

	it('falls back to position for a record whose indices are not unique', () => {
		const s = session({ exercises: [{ exerciseId: 'press', groupId: null, sets: [
			{ index: 0, completed: true, reps: 5, weight: 11 },
			{ index: 0, completed: true, reps: 5, weight: 13 }
		] }] });
		const result = applyWeightsOnlySync(three, s);
		expect(result.exercises[0].plannedSets.map((ps) => ps.targetWeight)).toEqual([11, 13, 14]);
	});
});

describe('applyWeightsOnlySync', () => {
	it('updates matched set weights/reps, leaves structure and rest targets untouched', () => {
		const result = applyWeightsOnlySync(template, session());
		expect(result.exercises).toHaveLength(1); // structure unchanged
		expect(result.exercises[0].plannedSets).toHaveLength(2);
		expect(result.exercises[0].plannedSets[0].targetWeight).toBe(14);
		expect(result.exercises[0].plannedSets[0].targetReps).toBe(12);
		expect(result.exercises[0].plannedSets[0].targetRestSec).toBe(90); // untouched
		expect(result.exercises[0].plannedSets[1].targetWeight).toBe(14);
	});

	it('ignores an exercise the template never had', () => {
		const s = session({
			exercises: [
				...session().exercises,
				{ exerciseId: 'curl', groupId: null, sets: [{ index: 0, completed: true, reps: 12, weight: 8 }] }
			]
		});
		const result = applyWeightsOnlySync(template, s);
		expect(result.exercises).toHaveLength(1); // curl not added — weights-only never restructures
	});

	it('leaves extra template sets untouched when fewer sets were logged', () => {
		const s = session({
			exercises: [{ exerciseId: 'press', groupId: null, sets: [{ index: 0, completed: true, reps: 12, weight: 14 }] }]
		});
		const result = applyWeightsOnlySync(template, s);
		expect(result.exercises[0].plannedSets[1].targetWeight).toBe(12); // unchanged from template
	});

	it('updates a distance-mode cardio target and keeps the untouched one', () => {
		const cardioTpl: Template = {
			...template,
			exercises: [
				{
					exerciseId: 'rower',
					groupId: null,
					plannedSets: [
						{ targetDistanceMeters: 2000, targetTimeSec: 480, targetRestSec: 120 },
						{ targetDistanceMeters: 2000, targetTimeSec: 480, targetRestSec: 120 }
					]
				}
			]
		};
		const s = session({
			exercises: [
				{
					exerciseId: 'rower',
					groupId: null,
					sets: [{ index: 0, completed: true, distanceMeters: 2500, timeSec: 600 }]
				}
			]
		});
		const result = applyWeightsOnlySync(cardioTpl, s);
		expect(result.exercises[0].plannedSets[0].targetDistanceMeters).toBe(2500);
		expect(result.exercises[0].plannedSets[1].targetDistanceMeters).toBe(2000); // no 2nd set logged
	});

	it('does not mutate the input template', () => {
		const before = JSON.stringify(template);
		applyWeightsOnlySync(template, session());
		expect(JSON.stringify(template)).toBe(before);
	});

	it('pairs a duplicated exercise by occurrence order, not collapsed by id', () => {
		const dup: Template = {
			...template,
			exercises: [
				{ exerciseId: 'press', groupId: null, plannedSets: [{ targetReps: 10, targetWeight: 12, targetRestSec: 90 }] },
				{ exerciseId: 'press', groupId: null, plannedSets: [{ targetReps: 10, targetWeight: 10, targetRestSec: 90 }] }
			]
		};
		const s = session({
			exercises: [
				{ exerciseId: 'press', groupId: null, sets: [{ index: 0, completed: true, reps: 10, weight: 14 }] },
				{ exerciseId: 'press', groupId: null, sets: [{ index: 0, completed: true, reps: 10, weight: 11 }] }
			]
		});
		const result = applyWeightsOnlySync(dup, s);
		expect(result.exercises[0].plannedSets[0].targetWeight).toBe(14); // 1st occurrence ← 1st logged
		expect(result.exercises[1].plannedSets[0].targetWeight).toBe(11); // 2nd occurrence ← 2nd logged
	});
});

describe('applyFullSync', () => {
	it('replaces the exercise list with exactly what was logged', () => {
		const s = session({
			exercises: [
				{ exerciseId: 'press', groupId: null, sets: [{ index: 0, completed: true, reps: 12, weight: 14, restTakenSec: 100 }] },
				{ exerciseId: 'curl', groupId: null, sets: [{ index: 0, completed: true, reps: 12, weight: 8 }] }
			]
		});
		const result = applyFullSync(template, s, exById);
		expect(result.exercises).toHaveLength(2);
		expect(result.exercises.map((e) => e.exerciseId)).toEqual(['press', 'curl']);
		expect(result.exercises[0].plannedSets).toHaveLength(1); // set count now matches what was logged
	});

	it('an exercise the template never had starts from its own default rest, not the rest taken', () => {
		const s = session({
			exercises: [{ exerciseId: 'curl', groupId: 'g1', sets: [{ index: 0, completed: true, reps: 12, weight: 8, restTakenSec: 4 }] }]
		});
		const result = applyFullSync(template, s, exById);
		expect(result.exercises[0].plannedSets[0].targetRestSec).toBe(45); // curl's defaultRestSec
	});

	it('keeps the planned rests: finishing 4 seconds after the last set does not plan a 4-second rest', () => {
		const s = session({ exercises: [{ exerciseId: 'press', groupId: null, sets: [
			{ index: 0, completed: true, reps: 12, weight: 14, restTakenSec: 0 },
			{ index: 1, completed: true, reps: 11, weight: 14, restTakenSec: 4 }
		] }] });
		const result = applyFullSync(template, s, exById);
		expect(result.exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([90, 90]);
		expect(result.exercises[0].plannedSets.map((p) => p.targetWeight)).toEqual([14, 14]);
	});

	it('a rest typed in the list during the workout is a new plan; one only suggested by the workout is not', () => {
		const s = session();
		// 120 was typed; the second row still shows what the workout started with, and the
		// template has been edited to 75 since: the template's own edit stands
		const edited: Template = { ...template, exercises: [{ ...template.exercises[0], plannedSets: [
			{ targetReps: 10, targetWeight: 12, targetRestSec: 90 },
			{ targetReps: 10, targetWeight: 12, targetRestSec: 75 }
		] }] };
		const rests = [[{ sec: 120, typed: true }, { sec: 90, typed: false }]];
		const result = applyFullSync(edited, s, exById, rests);
		expect(result.exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([120, 75]);
	});

	// Without help a row is found again by counting (1st press ↔ 1st press, set 1 ↔ set 1).
	// Each set knows the row it was started from, which is right where counting is not.
	describe('when the count no longer matches the plan', () => {
		const three = (kg: number, sec: number) => [0, 1, 2].map(() => ({ targetReps: 5, targetWeight: kg, targetRestSec: sec }));
		const heavyThenLight: Template = { ...template, groups: [], exercises: [
			{ exerciseId: 'press', groupId: null, plannedSets: three(100, 180) },
			{ exerciseId: 'press', groupId: null, plannedSets: three(60, 60) }
		] };
		const block = (kg: number, sets = [0, 1, 2]) => ({ exerciseId: 'press', groupId: null, sets: sets.map((_, index) => ({ index, completed: true, reps: 5, weight: kg, restTakenSec: 5 })) });
		/** three sets started from the template's exercise `ex`, showing `sec` */
		const started = (ex: number, sec: number) => [0, 1, 2].map((i) => ({ sec, typed: false, from: { ex, warmup: false, nth: i } }));
		const plan = (t: Template) => t.exercises.map((e) => [e.plannedSets[0].targetWeight, ...e.plannedSets.map((p) => p.targetRestSec)]);
		const both = (tpl: Template, s: WorkoutSession, rests: SetRest[][]) => {
			const replaced = plan(applyFullSync(tpl, s, exById, rests));
			expect(plan(forkTemplateFromSession(tpl, s, exById, 'B', rests))).toEqual(replaced);
			return replaced;
		};

		it('the same exercise twice, the first skipped: the second keeps its own rests', () => {
			expect(both(heavyThenLight, session({ exercises: [block(60)] }), [started(1, 60)])).toEqual([[60, 60, 60, 60]]);
		});
		it('the same exercise twice, swapped during the workout: each keeps its own rests', () => {
			const s = session({ exercises: [block(60), block(100)] });
			expect(both(heavyThenLight, s, [started(1, 60), started(0, 180)])).toEqual([[60, 60, 60, 60], [100, 180, 180, 180]]);
		});
		it('a set deleted during the workout does not shift the rests of the ones after it', () => {
			const ramp: Template = { ...template, groups: [], exercises: [{ exerciseId: 'press', groupId: null, plannedSets: [60, 90, 150].map((sec) => ({ targetReps: 5, targetWeight: 80, targetRestSec: sec })) }] };
			const s = session({ exercises: [block(80, [0, 1])] }); // renumbered 0, 1
			expect(both(ramp, s, [started(0, 90).slice(1)])).toEqual([[80, 90, 150]]);
		});
		it('swapped away and back, a set has no row of its own: the plan is found by counting, not lost to the default', () => {
			const s = session({ exercises: [block(100)] });
			const fresh = [0, 1, 2].map(() => ({ sec: 90, typed: false }));
			expect(both(heavyThenLight, s, [fresh])).toEqual([[100, 180, 180, 180]]);
		});
		it('a template edited during the workout, here or on another device, keeps its edit', () => {
			const edited = { ...heavyThenLight, exercises: [{ ...heavyThenLight.exercises[0], plannedSets: three(100, 240) }, heavyThenLight.exercises[1]] };
			expect(both(edited, session({ exercises: [block(100)] }), [started(0, 180)])).toEqual([[100, 240, 240, 240]]);
			// …even one that put another exercise where the set was started from
			const reordered = { ...edited, exercises: [{ exerciseId: 'raise', groupId: null, plannedSets: three(8, 45) }, edited.exercises[0]] };
			expect(both(reordered, session({ exercises: [block(100)] }), [started(0, 180)])).toEqual([[100, 240, 240, 240]]);
		});
		it('a warm-up ladder added to the template during the workout does not hand its rests to the working sets', () => {
			const rung = (kg: number) => ({ targetReps: 5, targetWeight: kg, targetRestSec: 60, kind: 'warmup' as const });
			const laddered = { ...heavyThenLight, exercises: [{ ...heavyThenLight.exercises[0], plannedSets: [rung(20), rung(50), rung(75), ...three(100, 180)] }] };
			expect(both(laddered, session({ exercises: [block(105)] }), [started(0, 180)])).toEqual([[105, 180, 180, 180]]);
			// …and one that lost a rung: the last warm-up logged has no row left, and keeps its own rest
			const warm = { exerciseId: 'press', groupId: null, sets: [20, 50, 100].map((weight, index) => ({ index, completed: true, reps: 5, weight, ...(weight < 100 ? { kind: 'warmup' as const } : {}) })) };
			const shorter = { ...laddered, exercises: [{ ...laddered.exercises[0], plannedSets: [rung(20), ...three(100, 180)] }] };
			const from = [{ sec: 60, typed: false, from: { ex: 0, warmup: true, nth: 0 } }, { sec: 45, typed: false, from: { ex: 0, warmup: true, nth: 1 } }, { sec: 180, typed: false, from: { ex: 0, warmup: false, nth: 0 } }];
			expect(both(shorter, session({ exercises: [warm] }), [from])).toEqual([[20, 60, 45, 180]]);
		});
		it('a set added during the workout keeps the rest it showed, not that of the other block', () => {
			const five: Template = { ...heavyThenLight, exercises: [{ ...heavyThenLight.exercises[0], plannedSets: [...three(100, 180), ...three(100, 180)] }, heavyThenLight.exercises[1]] };
			const s = session({ exercises: [block(60, [0, 1, 2, 3])] }); // the heavy block was skipped
			expect(both(five, s, [[...started(1, 60), { sec: 60, typed: false }]])).toEqual([[60, 60, 60, 60, 60]]);
		});
		it('a row that plans no rest still plans none: the workout only showed a default', () => {
			const none: Template = { ...template, exercises: [{ exerciseId: 'press', groupId: null, plannedSets: [{ targetReps: 5, targetWeight: 80 }] }] };
			expect(both(none, session({ exercises: [block(80, [0])] }), [started(0, 90).slice(0, 1)])).toEqual([[80, undefined]]);
		});
	});

	it('typing "no rest" is kept as no rest', () => {
		const result = applyFullSync(template, session(), exById, [[{ sec: 0, typed: true }, { sec: 90, typed: false }]]);
		expect(result.exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([0, 90]);
	});

	it('a set added during the workout takes the rest it was given there, not the exercise default', () => {
		const three = session();
		three.exercises[0].sets.push({ index: 2, completed: true, reps: 8, weight: 14, restTakenSec: 11 });
		const rests = [[{ sec: 180, typed: false }, { sec: 180, typed: false }, { sec: 180, typed: false }]];
		const long: Template = { ...template, exercises: [{ ...template.exercises[0], plannedSets: template.exercises[0].plannedSets.map((p) => ({ ...p, targetRestSec: 180 })) }] };
		expect(applyFullSync(long, three, exById, rests).exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([180, 180, 180]);
	});

	it('a set skipped in the middle does not shift the rests of the ones after it', () => {
		const plan: Template = { ...template, exercises: [{ ...template.exercises[0], plannedSets: [60, 90, 150].map((targetRestSec) => ({ targetReps: 10, targetWeight: 12, targetRestSec })) }] };
		const s = session({ exercises: [{ exerciseId: 'press', groupId: null, sets: [
			{ index: 0, completed: true, reps: 10, weight: 12, restTakenSec: 5 },
			{ index: 2, completed: true, reps: 10, weight: 12, restTakenSec: 5 }
		] }] });
		expect(applyFullSync(plan, s, exById).exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([60, 150]);
	});

	it('carries a distance-mode cardio target back into the template', () => {
		const s = session({
			exercises: [
				{
					exerciseId: 'rower',
					groupId: null,
					sets: [{ index: 0, completed: true, distanceMeters: 2000, timeSec: 480, restTakenSec: 120 }]
				}
			]
		});
		const result = applyFullSync(template, s, exById);
		expect(result.exercises[0].plannedSets[0].targetDistanceMeters).toBe(2000);
		expect(result.exercises[0].plannedSets[0].targetTimeSec).toBe(480);
	});

	it('a superset keeps every member\'s planned rest, however its rounds went', () => {
		// press + curl superset; press's planned 30s are unused (the round's rest is curl's)
		const ss: Template = { ...template, groups: [{ id: 'g', restSec: 60 }], exercises: [
			{ exerciseId: 'press', groupId: 'g', plannedSets: [{ targetReps: 10, targetWeight: 12, targetRestSec: 30 }, { targetReps: 10, targetWeight: 12, targetRestSec: 30 }] },
			{ exerciseId: 'curl', groupId: 'g', plannedSets: [{ targetReps: 12, targetWeight: 8, targetRestSec: 60 }, { targetReps: 12, targetWeight: 8, targetRestSec: 60 }] }
		] };
		// round 1 in order (44 s after the curl); round 2 curl first, ended by the press (47 s)
		const s = session({ exercises: [
			{ exerciseId: 'press', groupId: 'g', sets: [{ index: 0, completed: true, reps: 10, weight: 12 }, { index: 1, completed: true, reps: 10, weight: 12, restTakenSec: 47 }] },
			{ exerciseId: 'curl', groupId: 'g', sets: [{ index: 0, completed: true, reps: 12, weight: 8, restTakenSec: 44 }, { index: 1, completed: true, reps: 12, weight: 8 }] }
		] });
		const result = applyFullSync(ss, s, exById);
		expect(result.exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([30, 30]);
		expect(result.exercises[1].plannedSets.map((p) => p.targetRestSec)).toEqual([60, 60]);
	});

	it('preserves the template id and its existing superset groups', () => {
		const grouped: Template = { ...template, groups: [{ id: 'g1', restSec: 45 }] };
		const result = applyFullSync(grouped, session(), exById);
		expect(result.id).toBe('tpl-1');
		expect(result.groups).toEqual([{ id: 'g1', restSec: 45 }]);
	});
});

describe('buildTemplateFromSession', () => {
	it('builds a fresh template with a new id from a quick-log session', () => {
		const s = session({ sourceTemplateId: null, title: 'Quick log' });
		const result = buildTemplateFromSession(s, exById, 'My New Split');
		expect(result.id).not.toBe('tpl-1');
		expect(result.name).toBe('My New Split');
		expect(result.groups).toEqual([]);
		expect(result.exercises).toHaveLength(1);
		expect(result.exercises[0].plannedSets[0].targetWeight).toBe(14);
	});

	it('keeps a rower session\'s metres when saving a quick log as a template', () => {
		const s = session({
			sourceTemplateId: null,
			exercises: [
				{ exerciseId: 'rower', groupId: null, sets: [{ index: 0, completed: true, distanceMeters: 5000, timeSec: 1200 }] }
			]
		});
		const result = buildTemplateFromSession(s, exById, 'Erg Day');
		expect(result.exercises[0].plannedSets[0].targetDistanceMeters).toBe(5000);
	});

	it('plans the rests the workout showed, never the ones taken', () => {
		const s = session({ sourceTemplateId: null }); // 100 s and 95 s taken
		const rests = [[{ sec: 90, typed: false }, { sec: 150, typed: true }]];
		expect(buildTemplateFromSession(s, exById, 'A', rests).exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([90, 150]);
		// from History there is no record of what was planned: the exercise's own default
		expect(buildTemplateFromSession(s, exById, 'B').exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([90, 90]);
	});

	it('two builds from the same session get different ids', () => {
		const s = session({ sourceTemplateId: null });
		const a = buildTemplateFromSession(s, exById, 'A');
		const b = buildTemplateFromSession(s, exById, 'B');
		expect(a.id).not.toBe(b.id);
	});
});

// "Save as a new template" from a template-sourced workout — the second-gym case.
describe('forkTemplateFromSession', () => {
	it('builds a separate template from what was logged and leaves the source untouched', () => {
		const before = JSON.stringify(template);
		const fork = forkTemplateFromSession(template, session(), exById, 'Shoulder Core — Gym B');
		expect(JSON.stringify(template)).toBe(before);
		expect(fork.id).not.toBe(template.id);
		expect(fork.name).toBe('Shoulder Core — Gym B');
		expect(fork.exercises[0].plannedSets.map((p) => p.targetWeight)).toEqual([14, 14]);
		expect(fork.exercises[0].plannedSets.map((p) => p.targetReps)).toEqual([12, 11]);
		expect(fork.deletedAt).toBeUndefined();
	});

	it('follows the workout, not the source: a swapped-in exercise replaces the original', () => {
		const s = session({
			exercises: [{ exerciseId: 'curl', groupId: null, sets: [{ index: 0, completed: true, reps: 12, weight: 9 }] }]
		});
		const fork = forkTemplateFromSession(template, s, exById, 'Gym B');
		expect(fork.exercises.map((e) => e.exerciseId)).toEqual(['curl']);
		expect(fork.exercises[0].plannedSets[0].targetRestSec).toBe(45); // curl's default rest
	});

	it('keeps the source plan\'s rest targets instead of whatever rest was taken today', () => {
		const planned: Template = {
			...template,
			exercises: [
				{
					exerciseId: 'press',
					groupId: null,
					plannedSets: [
						{ targetReps: 10, targetWeight: 12, targetRestSec: 90 },
						{ targetReps: 10, targetWeight: 12, targetRestSec: 90 }
					]
				}
			],
			groups: []
		};
		const s = session({
			exercises: [
				{
					exerciseId: 'press',
					groupId: null,
					sets: [
						{ index: 0, completed: true, reps: 10, weight: 20, restTakenSec: 240 },
						// the last set logged: Finish was tapped four seconds later
						{ index: 1, completed: true, reps: 9, weight: 20, restTakenSec: 4 },
						// a set the source never planned: the exercise's own default rest
						{ index: 2, completed: true, reps: 8, weight: 20, restTakenSec: 75 }
					]
				}
			]
		});
		const fork = forkTemplateFromSession(planned, s, exById, 'Gym B');
		expect(fork.exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([90, 90, 90]);
		// …unless the workout is at hand, which knows what that set was given, and what was typed
		const rests = [[{ sec: 90, typed: false }, { sec: 45, typed: true }, { sec: 100, typed: false }]];
		expect(forkTemplateFromSession(planned, s, exById, 'Gym B', rests).exercises[0].plannedSets.map((p) => p.targetRestSec)).toEqual([90, 45, 100]);
		expect(fork.exercises[0].plannedSets.map((p) => p.targetWeight)).toEqual([20, 20, 20]);
	});

	const grouped: Template = {
		...template,
		coverImage: 'cover.png',
		notes: 'warm up first',
		exercises: [
			{ exerciseId: 'press', groupId: 'g1', plannedSets: [{ targetReps: 10, targetWeight: 12 }] },
			{ exerciseId: 'curl', groupId: 'g1', plannedSets: [{ targetReps: 12, targetWeight: 8 }] }
		],
		groups: [{ id: 'g1', restSec: 75 }]
	};

	it('keeps a superset whose members were both logged, under a FRESH group id', () => {
		const s = session({
			exercises: [
				{ exerciseId: 'press', groupId: 'g1', sets: [{ index: 0, completed: true, reps: 10, weight: 14 }] },
				{ exerciseId: 'curl', groupId: 'g1', sets: [{ index: 0, completed: true, reps: 12, weight: 9 }] }
			]
		});
		const fork = forkTemplateFromSession(grouped, s, exById, 'Gym B');
		expect(fork.groups).toHaveLength(1);
		expect(fork.groups[0].restSec).toBe(75);
		expect(fork.groups[0].id).not.toBe('g1');
		expect(fork.exercises.map((e) => e.groupId)).toEqual([fork.groups[0].id, fork.groups[0].id]);
	});

	it('dissolves a superset when only one member was logged', () => {
		const s = session({
			exercises: [{ exerciseId: 'press', groupId: 'g1', sets: [{ index: 0, completed: true, reps: 10, weight: 14 }] }]
		});
		const fork = forkTemplateFromSession(grouped, s, exById, 'Gym B');
		expect(fork.groups).toEqual([]);
		expect(fork.exercises[0].groupId).toBeNull();
	});

	it('carries the cover image and notes over, and never a tombstone', () => {
		const fork = forkTemplateFromSession({ ...grouped, deletedAt: '2026-01-02T00:00:00Z' }, session(), exById, 'Gym B');
		expect(fork.coverImage).toBe('cover.png');
		expect(fork.notes).toBe('warm up first');
		expect(fork.deletedAt).toBeUndefined();
	});
});

describe('fork naming', () => {
	it('suggests "<name> copy", then numbers past names already taken', () => {
		expect(suggestForkName('Push Day', ['Push Day'])).toBe('Push Day copy');
		expect(suggestForkName('Push Day', ['Push Day', 'Push Day copy'])).toBe('Push Day copy 2');
		expect(suggestForkName('Push Day', ['Push Day', 'push day COPY', 'Push Day copy 2'])).toBe('Push Day copy 3');
	});

	it('treats names as taken regardless of case and surrounding spaces', () => {
		expect(templateNameTaken('  push day ', ['Push Day'])).toBe(true);
		expect(templateNameTaken('Push Day — Gym B', ['Push Day'])).toBe(false);
	});
});

describe('a workout done at another gym than its template', () => {
	const cable: Exercise = { id: 'row', name: 'Cable Row', equipment: 'cable', primaryMuscles: [], secondaryMuscles: [], trackingType: 'weight_reps', loadType: 'total' };
	const bar: Exercise = { ...cable, id: 'bench', name: 'Bench', equipment: 'barbell' };
	const catalog = new Map([[cable.id, cable], [bar.id, bar]]);
	const home: Template = {
		id: 't', name: 'Pull', gym: 'Home', groups: [], createdAt: '', updatedAt: '',
		exercises: [
			{ exerciseId: 'row', groupId: null, plannedSets: [{ targetWeight: 40, targetReps: 8, targetRestSec: 90 }, { targetWeight: 45, targetReps: 8, targetRestSec: 90 }] },
			{ exerciseId: 'bench', groupId: null, plannedSets: [{ targetWeight: 60, targetReps: 5, targetRestSec: 120 }] }
		]
	};
	const at = (gym: string | undefined): WorkoutSession => ({
		id: 's', startedAt: '2026-11-01T10:00:00.000Z', endedAt: '2026-11-01T11:00:00.000Z', sourceTemplateId: 't', gym,
		exercises: [
			{ exerciseId: 'row', groupId: null, sets: [{ index: 0, completed: true, weight: 25, reps: 10 }, { index: 1, completed: true, weight: 27.5, reps: 9 }] },
			{ exerciseId: 'bench', groupId: null, sets: [{ index: 0, completed: true, weight: 62.5, reps: 5 }] }
		]
	});
	const weights = (t: Template, i: number) => t.exercises[i].plannedSets.map((ps) => ps.targetWeight);
	const reps = (t: Template, i: number) => t.exercises[i].plannedSets.map((ps) => ps.targetReps);

	it('"weights only" keeps this gym\'s cable weights, still takes the reps and the barbell', () => {
		const away = applyWeightsOnlySync(home, at('Jetts'), catalog);
		expect(weights(away, 0)).toEqual([40, 45]); // 25 on Jetts' stack is not this plan's number
		expect(reps(away, 0)).toEqual([10, 9]);
		expect(weights(away, 1)).toEqual([62.5]); // a bar is a bar
		const here = applyWeightsOnlySync(home, at('home'), catalog);
		expect(weights(here, 0)).toEqual([25, 27.5]);
		// no gym recorded on the workout, or no catalog to say what is a cable: as before
		expect(weights(applyWeightsOnlySync(home, at(undefined), catalog), 0)).toEqual([25, 27.5]);
		expect(weights(applyWeightsOnlySync(home, at('Jetts')), 0)).toEqual([25, 27.5]);
	});

	it('"update whole template" does the same, and a set the plan never had gets no weight', () => {
		const session = at('Jetts');
		session.exercises[0].sets.push({ index: 2, completed: true, weight: 30, reps: 6 });
		const away = applyFullSync(home, session, catalog);
		expect(weights(away, 0)).toEqual([40, 45, undefined]);
		expect(reps(away, 0)).toEqual([10, 9, 6]);
		expect(weights(away, 1)).toEqual([62.5]);
		expect(away.gym).toBe('Home'); // the template stays where it is
	});

	it('the diff does not count the other gym\'s weights as a change', () => {
		const exact = at('Jetts');
		exact.exercises[0].sets.forEach((set) => (set.reps = 8));
		exact.exercises[1].sets[0].weight = 60;
		expect(templateDiff(home, exact, catalog).changed).toBe(false);
		expect(templateDiff(home, { ...exact, gym: 'Home' }, catalog).changed).toBe(true); // here, 25 vs 40 is a change
		expect(templateDiff(home, at('Jetts'), catalog).changed).toBe(true); // reps and the bar moved
	});

	it('a fork or a new template belongs to the gym the workout was done at', () => {
		expect(forkTemplateFromSession(home, at('Jetts'), catalog, 'Pull at Jetts').gym).toBe('Jetts');
		expect(forkTemplateFromSession(home, at(undefined), catalog, 'Pull copy').gym).toBe('Home');
		expect(weights(forkTemplateFromSession(home, at('Jetts'), catalog, 'x'), 0)).toEqual([25, 27.5]); // its own numbers
		expect(buildTemplateFromSession(at(' Jetts '), catalog, 'New').gym).toBe('Jetts');
		expect('gym' in buildTemplateFromSession(at(undefined), catalog, 'New')).toBe(false);
	});
});

describe('freeTemplateName', () => {
	it('is the name itself when it is free, else the first free number', () => {
		expect(freeTemplateName('Dec 23', [])).toBe('Dec 23');
		expect(freeTemplateName('Dec 23', ['Dec 23'])).toBe('Dec 23 (2)');
		expect(freeTemplateName('Dec 23', ['dec 23 ', 'Dec 23 (2)'])).toBe('Dec 23 (3)');
	});
});
