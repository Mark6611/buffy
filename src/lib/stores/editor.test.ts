// Template editor draft store: draft survival across the picker/custom-exercise
// detours, superset group integrity, reorder, and the pure duplicate helper.
//
// Group integrity is the subtle part: BOTH consumers (the template detail screen and
// the live workout's groupBounds) define a superset as a maximal run of CONSECUTIVE
// exercises sharing a groupId, so every structural edit has to leave the draft in a
// state where "shares a groupId" and "is adjacent" still mean the same thing.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Exercise, Settings, Template, WorkoutSession } from '$lib/types';

const h = vi.hoisted(() => {
	const templates = new Map<string, Template>();
	const exercises: Exercise[] = [];
	const lastSession: { value: WorkoutSession | undefined } = { value: undefined };
	const tagged: [string, string][] = [];
	return {
		templates,
		exercises,
		lastSession,
		tagged,
		repo: {
			listExercises: async () => exercises,
			getTemplate: async (id: string) => templates.get(id),
			upsertTemplate: async (t: Template) => {
				templates.set(t.id, t);
			},
			lastSessionForExercise: async (_id: string, _opts?: { gym?: string }) => lastSession.value as WorkoutSession | undefined,
			// unreadable unless a test says otherwise: the editor must work without the settings
			getSettings: async (): Promise<Settings> => {
				throw new Error('settings could not be read');
			},
			tagTemplateSessions: async (templateId: string, gym: string) => {
				tagged.push([templateId, gym]);
				return 0;
			}
		}
	};
});
vi.mock('$lib/db', () => ({ getRepository: () => h.repo, ensureSeeded: async () => {} }));

import { editor, duplicateTemplate, clearOldGymWeights, parseTemplateDraftCache } from '$lib/stores/editor.svelte';
import { settings } from '$lib/stores/settings.svelte';
import { DEFAULT_SETTINGS } from '$lib/db/seed';

function ex(id: string, over: Partial<Exercise> = {}): Exercise {
	return {
		id,
		name: id,
		equipment: 'dumbbell',
		primaryMuscles: ['Chest'],
		secondaryMuscles: [],
		trackingType: 'weight_reps',
		loadType: 'total',
		defaultTargetReps: 8,
		weightStep: 1,
		defaultRestSec: 60,
		...over
	};
}

const A = ex('a');
const B = ex('b');
const C = ex('c');
const D = ex('d');

/** Flush the detached primeWeightFrom() promise chain. */
async function flush() {
	for (let i = 0; i < 6; i++) await Promise.resolve();
}

/** Compact shape of the draft: [exerciseId, groupLabel] per row + the group entries. */
function shape() {
	const d = editor.draft!;
	const labels = new Map<string, string>();
	const label = (g: string | null | undefined) => {
		if (g == null) return '-';
		if (!labels.has(g)) labels.set(g, String.fromCharCode(103 + labels.size)); // g, h, i…
		return labels.get(g)!;
	};
	const rows = d.exercises.map((e) => `${e.exerciseId}:${label(e.groupId)}`);
	return { rows, groups: d.groups.map((g) => label(g.id)).sort() };
}

/** Every groups entry is referenced by a run of >= 2 CONSECUTIVE members, and every
 *  groupId carried by an exercise has an entry. This is the invariant both consumers
 *  assume; assert it after every structural edit. */
function assertGroupsCoherent() {
	const d = editor.draft!;
	const entries = new Set(d.groups.map((g) => g.id));
	expect(d.groups.length).toBe(entries.size); // no duplicate entries
	const runs = new Map<string, number[]>();
	let i = 0;
	while (i < d.exercises.length) {
		const g = d.exercises[i].groupId ?? null;
		if (g == null) {
			i++;
			continue;
		}
		let end = i;
		while (end + 1 < d.exercises.length && (d.exercises[end + 1].groupId ?? null) === g) end++;
		runs.set(g, [...(runs.get(g) ?? []), end - i + 1]);
		i = end + 1;
	}
	for (const [gid, lens] of runs) {
		expect(entries.has(gid), `group ${gid} has members but no entry`).toBe(true);
		expect(lens.length, `group ${gid} is split into ${lens.length} runs`).toBe(1);
		expect(lens[0], `group ${gid} is a run of one`).toBeGreaterThanOrEqual(2);
	}
	for (const gid of entries)
		expect(runs.has(gid), `orphan group entry ${gid} with no members`).toBe(true);
}

beforeEach(async () => {
	h.templates.clear();
	h.exercises.length = 0;
	h.exercises.push(A, B, C, D);
	h.lastSession.value = undefined;
	editor.keepDraft = false;
	await editor.load('new');
});

describe('load / draft survival', () => {
	it('keeps the in-progress draft across the picker round-trip (route id stays "new")', async () => {
		editor.addExercise(A);
		editor.keepDraft = true;
		await editor.load('new');
		expect(editor.draft?.exercises).toHaveLength(1);
	});

	it('keeps the draft when the custom-exercise detour returns via the draft UUID', async () => {
		// REGRESSION (P0): /template/new/edit → picker → "Custom exercise" → the new-
		// exercise page navigates to /template/<draft uuid>/edit, so load() is called
		// with an id the DB has never seen. Matching only the route id wiped the draft.
		editor.addExercise(A);
		editor.addExercise(B);
		editor.draft!.name = 'Push Day';
		const uuid = editor.draft!.id;
		expect(uuid).not.toBe('new');

		editor.keepDraft = true;
		await editor.load(uuid);

		expect(editor.draft).not.toBeNull();
		expect(editor.draft!.id).toBe(uuid);
		expect(editor.draft!.name).toBe('Push Day');
		expect(editor.draft!.exercises.map((e) => e.exerciseId)).toEqual(['a', 'b']);
		// and the screen must still call itself "New Template" — the route id is a uuid now
		expect(editor.isNew).toBe(true);
	});

	it('reports isNew=false once the editor is opened on a stored template', async () => {
		editor.addExercise(A);
		const uuid = editor.draft!.id;
		await editor.save();
		await editor.load(uuid);
		expect(editor.isNew).toBe(false);
	});

	it('still rebuilds from the DB when keepDraft is false, so a saved draft is not revived', async () => {
		editor.addExercise(A);
		const uuid = editor.draft!.id;
		await editor.save();

		// re-entering without keepDraft must re-read, not reuse the singleton
		editor.draft!.name = 'edited in memory only';
		await editor.load(uuid);
		expect(editor.draft!.name).toBe('New Template');

		// and "New" mints a genuinely new template rather than reopening the last one
		await editor.load('new');
		expect(editor.draft!.id).not.toBe(uuid);
		expect(editor.draft!.exercises).toHaveLength(0);
	});
});

describe('targetsEditedAt stamping on save', () => {
	it('stamps a new template, then only the exercise whose targets change on a later save', async () => {
		editor.addExercise(A);
		editor.addExercise(B);
		await flush();
		const uuid = editor.draft!.id;
		await editor.save();
		const first = h.templates.get(uuid)!;
		expect(first.exercises.every((e) => typeof e.targetsEditedAt === 'string')).toBe(true);
		const stampA = first.exercises[0].targetsEditedAt;
		const stampB = first.exercises[1].targetsEditedAt;

		// same editor session, second save: only B's weight changed
		await new Promise((r) => setTimeout(r, 5));
		editor.draft!.exercises[1].plannedSets[0].targetWeight = 42.5;
		editor.draft!.name = 'Renamed';
		await editor.save();
		const second = h.templates.get(uuid)!;
		expect(second.exercises[0].targetsEditedAt).toBe(stampA);
		expect(second.exercises[1].targetsEditedAt).not.toBe(stampB);
		expect(second.exercises[1].targetsEditedAt).toBe(second.updatedAt);

		// reopened later: a rename alone stamps nothing
		await editor.load(uuid);
		editor.draft!.name = 'Renamed again';
		await new Promise((r) => setTimeout(r, 5));
		await editor.save();
		const third = h.templates.get(uuid)!;
		expect(third.exercises.map((e) => e.targetsEditedAt)).toEqual(second.exercises.map((e) => e.targetsEditedAt));
		// and what was stored is a copy, never the live draft
		expect(third).not.toBe(editor.draft);
	});
});

describe('a template and its gym', () => {
	const machine = ex('m', { equipment: 'machine' });
	const barbell = ex('bar', { equipment: 'barbell' });
	const stored = (gym?: string): Template => ({
		id: 'stored', name: 'Pull', gym, groups: [], createdAt: '', updatedAt: '',
		exercises: [
			{ exerciseId: 'm', plannedSets: [{ targetWeight: 80, targetReps: 8 }, { targetWeight: 85, targetReps: 8 }] },
			{ exerciseId: 'bar', plannedSets: [{ targetWeight: 100, targetReps: 5 }] }
		]
	});
	const weights = (t: Template, i: number) => t.exercises[i].plannedSets.map((ps) => ps.targetWeight);
	const lifted = (gym: string | undefined, weight: number): WorkoutSession => ({
		id: 'last', gym, startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T11:00:00.000Z',
		exercises: [{ exerciseId: 'm', sets: [{ index: 0, completed: true, weight, reps: 8 }] }]
	});

	beforeEach(() => {
		h.exercises.push(machine, barbell);
		h.tagged.length = 0;
	});

	it('the first gym is stored tidied and tags the template\'s past workouts', async () => {
		h.templates.set('stored', stored());
		await editor.load('stored');
		expect(editor.gymMoved).toBe(false);
		editor.draft!.gym = '  Fitness   First ';
		expect(editor.gymMoved).toBe(false); // it had none: nothing to move from
		await editor.save();
		const saved = h.templates.get('stored')!;
		expect(saved.gym).toBe('Fitness First');
		expect(weights(saved, 0)).toEqual([80, 85]); // its own numbers, untouched
		expect(h.tagged).toEqual([['stored', 'Fitness First']]);
	});

	it('a blank gym is no gym, and nothing is tagged', async () => {
		h.templates.set('stored', stored('Home'));
		await editor.load('stored');
		editor.draft!.gym = '   ';
		await editor.save();
		expect('gym' in h.templates.get('stored')!).toBe(false);
		expect(h.tagged).toEqual([]);
	});

	it('moving to another gym clears machine weights and re-fills them from that gym only', async () => {
		h.templates.set('stored', stored('Home'));
		await editor.load('stored');
		editor.draft!.gym = 'Jetts';
		expect(editor.gymMoved).toBe(true);
		expect(editor.storedGym).toBe('Home');
		// never done at Jetts: the only history names Home
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (_id, opts) => (opts?.gym ? undefined : lifted('Home', 80)));
		await editor.save();
		let saved = h.templates.get('stored')!;
		expect(weights(saved, 0)).toEqual([undefined, undefined]); // Home's 80/85 are not Jetts' plan
		expect(weights(saved, 1)).toEqual([100]); // a bar is a bar
		expect(saved.exercises[0].targetsEditedAt).toBe(saved.updatedAt);
		expect(h.tagged).toEqual([]); // a move says nothing about where old workouts were

		// done at Jetts before: start from what was lifted there
		h.templates.set('stored', stored('Home'));
		await editor.load('stored');
		editor.draft!.gym = 'Jetts';
		lookup.mockImplementation(async (_id, opts) => (opts?.gym ? lifted('Jetts', 50) : lifted('Jetts', 50)));
		await editor.save();
		saved = h.templates.get('stored')!;
		expect(weights(saved, 0)).toEqual([50, 50]);
		lookup.mockRestore();
	});

	it('keeps the weights when the switch is off — the same gym under a corrected name', async () => {
		h.templates.set('stored', stored('Fitnes Frist'));
		await editor.load('stored');
		editor.draft!.gym = 'Fitness First';
		editor.resetGymWeights = false;
		await editor.save();
		expect(weights(h.templates.get('stored')!, 0)).toEqual([80, 85]);
		// a re-spelling that is the same gym is not a move at all
		await editor.load('stored');
		expect(editor.resetGymWeights).toBe(true); // back on for the next edit
		editor.draft!.gym = 'FITNESS first';
		expect(editor.gymMoved).toBe(false);
	});

	it('does not prime a machine from another gym\'s numbers when it is added', async () => {
		h.templates.set('stored', stored('Home'));
		await editor.load('stored');
		const cable = ex('c', { equipment: 'cable' });
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (_id, opts) =>
			opts?.gym ? undefined : { ...lifted('Jetts', 30), exercises: [{ exerciseId: 'c', sets: [{ index: 0, completed: true, weight: 30, reps: 8 }] }] });
		editor.addExercise(cable);
		await flush();
		expect(editor.draft!.exercises.at(-1)!.plannedSets.every((ps) => ps.targetWeight === undefined)).toBe(true);
		lookup.mockRestore();
	});
});

describe('a template with warm-ups moving to another gym', () => {
	it('rebuilds the ladder from the new gym\'s working weight, and never primes a warm-up with the top load', async () => {
		const cable = ex('cab', { equipment: 'cable', weightStep: 5 });
		h.exercises.push(cable);
		h.templates.set('stored', {
			id: 'stored', name: 'Pull', gym: 'Home', groups: [], createdAt: '', updatedAt: '',
			exercises: [{ exerciseId: 'cab', plannedSets: [
				{ targetWeight: 20, targetReps: 8, kind: 'warmup' }, { targetWeight: 30, targetReps: 5, kind: 'warmup' },
				{ targetWeight: 40, targetReps: 8 }, { targetWeight: 40, targetReps: 8 }
			] }]
		});
		const at = (weight: number): WorkoutSession => ({ id: 'l', gym: 'Jetts', startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T11:00:00.000Z', exercises: [{ exerciseId: 'cab', sets: [{ index: 0, completed: true, weight, reps: 8 }] }] });
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async () => at(60));
		await editor.load('stored');
		editor.draft!.gym = 'Jetts';
		await editor.save();
		let sets = h.templates.get('stored')!.exercises[0].plannedSets;
		// working sets from what was lifted at Jetts; the ladder ramps to THAT, not 60/60/60
		expect(sets.map((ps) => [ps.kind ?? 'work', ps.targetWeight])).toEqual([['warmup', 30], ['warmup', 40], ['warmup', 50], ['work', 60], ['work', 60]]);

		// never trained there: working weights blank, and the warm-ups blank with them
		h.templates.get('stored')!.gym = 'Home';
		lookup.mockImplementation(async (_id, opts) => (opts?.gym ? undefined : { ...at(60), gym: 'Home' }));
		await editor.load('stored');
		editor.draft!.gym = 'Hotel';
		await editor.save();
		sets = h.templates.get('stored')!.exercises[0].plannedSets;
		expect(sets.every((ps) => ps.targetWeight === undefined)).toBe(true);
		expect(sets.filter((ps) => ps.kind === 'warmup')).toHaveLength(3);
		lookup.mockRestore();
	});
});

describe('warm-up sets in a template', () => {
	const barbell = ex('bar', { equipment: 'barbell', weightStep: 2.5, defaultRestSec: 120 });
	const stored = (): Template => ({
		id: 'stored', name: 'Push', groups: [], createdAt: '', updatedAt: '',
		exercises: [{ exerciseId: 'bar', plannedSets: [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8, targetRestSec: 120 })) }]
	});
	beforeEach(() => {
		h.exercises.push(barbell);
		h.templates.set('stored', stored());
	});

	it('builds a ladder ahead of the working sets, and rebuilds it rather than stacking', async () => {
		await editor.load('stored');
		expect(editor.addWarmupLadder(0)).toBe(true);
		const sets = () => editor.draft!.exercises[0].plannedSets;
		expect(sets().map((ps) => [ps.kind ?? 'work', ps.targetWeight])).toEqual([['warmup', 40], ['warmup', 55], ['warmup', 67.5], ['work', 80], ['work', 80], ['work', 80]]);
		for (const ps of sets()) if (!ps.kind) ps.targetWeight = 100;
		expect(editor.addWarmupLadder(0)).toBe(true);
		expect(sets().map((ps) => ps.targetWeight)).toEqual([50, 70, 85, 100, 100, 100]);
		await editor.save();
		const saved = h.templates.get('stored')!;
		expect(saved.exercises[0].plannedSets.filter((ps) => ps.kind === 'warmup')).toHaveLength(3);
		expect(saved.exercises[0].targetsEditedAt).toBe(saved.updatedAt); // the plan was edited by hand
	});

	describe('in the user\'s own steps', () => {
		const forget = () => {
			settings.loaded = false;
			settings.current = { ...DEFAULT_SETTINGS };
		};
		beforeEach(forget);
		afterEach(forget);
		const saved = (barbell: number, machinePin = 5) =>
			vi.spyOn(h.repo, 'getSettings').mockImplementation(async () => ({ ...DEFAULT_SETTINGS, increments: { barbell, dumbbellPerSide: 1, machinePin } }));
		const weights = () => editor.draft!.exercises[0].plannedSets.map((ps) => ps.targetWeight);

		it('opened cold on the editor, reads them before a ladder can be built', async () => {
			const read = saved(1.25);
			await editor.load('stored');
			expect(settings.loaded).toBe(true);
			expect(editor.addWarmupLadder(0)).toBe(true);
			expect(weights()).toEqual([40, 56.25, 67.5, 80, 80, 80]); // 55 in steps of 2.5
			await editor.load('stored'); // already read: not read again over a change made since
			expect(read).toHaveBeenCalledTimes(1);
			read.mockRestore();
		});

		it('opens, and builds a ladder in the default steps, when they cannot be read', async () => {
			expect(await editor.load('stored')).toBe('loaded');
			expect(settings.loaded).toBe(false);
			expect(editor.addWarmupLadder(0)).toBe(true);
			expect(weights()).toEqual([40, 55, 67.5, 80, 80, 80]);
		});

		it('rebuilds a ladder in them after a gym move, stored or added in this edit', async () => {
			const read = saved(2.5, 7);
			const stack = ex('stack', { equipment: 'machine', weightStep: 5 });
			const fresh = ex('fresh', { equipment: 'machine', weightStep: 5 });
			h.exercises.push(stack, fresh);
			h.templates.set('stored', {
				...stored(), gym: 'Home',
				exercises: [{ exerciseId: 'stack', plannedSets: [{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, { targetWeight: 80, targetReps: 8 }] }]
			});
			// 60 at Jetts, 80 at Home
			const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (id, opts) => ({
				id: 'l', gym: opts?.gym, startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T11:00:00.000Z',
				exercises: [{ exerciseId: id, sets: [{ index: 0, completed: true, weight: opts?.gym === 'Jetts' ? 60 : 80, reps: 8 }] }]
			}));
			await editor.load('stored');
			editor.addExercise(fresh);
			await flush();
			expect(editor.addWarmupLadder(1)).toBe(true); // 42 / 56 / 70 up to Home's 80
			editor.draft!.gym = 'Jetts';
			await editor.save();
			const warm = (i: number) => h.templates.get('stored')!.exercises[i].plannedSets.filter((ps) => ps.kind === 'warmup').map((ps) => ps.targetWeight);
			expect(warm(0)).toEqual([28, 42, 49]); // 30 / 40 / 50 in the machine's own 5
			// recognised as still the ladder built from 80 — which takes the same step — and rebuilt
			expect(warm(1)).toEqual([28, 42, 49]);
			lookup.mockRestore();
			read.mockRestore();
		});
	});

	it('refuses when there is no working weight to build from', async () => {
		await editor.load('stored');
		for (const ps of editor.draft!.exercises[0].plannedSets) delete ps.targetWeight;
		expect(editor.addWarmupLadder(0)).toBe(false);
		expect(editor.draft!.exercises[0].plannedSets).toHaveLength(3);
		expect(editor.addWarmupLadder(7)).toBe(false);
	});

	it('marks one set by hand, and "add set" after warm-ups adds a working set', async () => {
		await editor.load('stored');
		editor.markWarmup(0, 0, true);
		expect(editor.draft!.exercises[0].plannedSets[0].kind).toBe('warmup');
		editor.markWarmup(0, 0, false);
		expect('kind' in editor.draft!.exercises[0].plannedSets[0]).toBe(false);
		editor.markWarmup(0, 2, true); // the LAST set is a warm-up
		editor.addSet(0);
		const added = editor.draft!.exercises[0].plannedSets.at(-1)!;
		expect(added.targetWeight).toBe(80);
		expect('kind' in added).toBe(false);
	});
});

describe('defaultSets weight', () => {
	it('leaves the weight blank instead of inventing 20 kg', async () => {
		editor.addExercise(A);
		await flush();
		const sets = editor.draft!.exercises[0].plannedSets;
		expect(sets).toHaveLength(4);
		expect(sets.every((s) => s.targetWeight === undefined)).toBe(true);
		expect(sets[0].targetReps).toBe(8); // the exercise's own default, not 10
	});

	it('primes the weight from the top working set of the last session', async () => {
		h.lastSession.value = {
			id: 's1',
			startedAt: '2026-08-01T10:00:00.000Z',
			endedAt: '2026-08-01T11:00:00.000Z',
			exercises: [
				{
					exerciseId: 'a',
					sets: [
						{ index: 0, completed: true, weight: 40, reps: 8 },
						{ index: 1, completed: true, weight: 42.5, reps: 6 },
						{ index: 2, completed: false, weight: 60, reps: 1 } // never logged
					]
				}
			],
			createdAt: '2026-08-01T10:00:00.000Z',
			updatedAt: '2026-08-01T11:00:00.000Z'
		} as WorkoutSession;

		editor.addExercise(A);
		await flush();
		expect(editor.draft!.exercises[0].plannedSets.every((s) => s.targetWeight === 42.5)).toBe(true);
	});

	it('never overwrites a weight the user already typed', async () => {
		h.lastSession.value = {
			id: 's1',
			startedAt: '2026-08-01T10:00:00.000Z',
			endedAt: '2026-08-01T11:00:00.000Z',
			exercises: [{ exerciseId: 'a', sets: [{ index: 0, completed: true, weight: 40, reps: 8 }] }],
			createdAt: '2026-08-01T10:00:00.000Z',
			updatedAt: '2026-08-01T11:00:00.000Z'
		} as WorkoutSession;

		editor.addExercise(A);
		editor.draft!.exercises[0].plannedSets[0].targetWeight = 12.5; // typed before it lands
		await flush();
		const sets = editor.draft!.exercises[0].plannedSets;
		expect(sets[0].targetWeight).toBe(12.5);
		expect(sets[1].targetWeight).toBe(40);
	});

	it('does not prime bodyweight or non weight_reps exercises', async () => {
		h.lastSession.value = {
			id: 's1',
			startedAt: '2026-08-01T10:00:00.000Z',
			endedAt: '2026-08-01T11:00:00.000Z',
			exercises: [{ exerciseId: 'bw', sets: [{ index: 0, completed: true, weight: 80, reps: 8 }] }],
			createdAt: '2026-08-01T10:00:00.000Z',
			updatedAt: '2026-08-01T11:00:00.000Z'
		} as WorkoutSession;
		const bw = ex('bw', { loadType: 'bodyweight' });
		editor.addExercise(bw);
		await flush();
		expect(editor.draft!.exercises[0].plannedSets.every((s) => s.targetWeight == null)).toBe(true);
	});
});

describe('group integrity', () => {
	async function draftOf(...list: Exercise[]) {
		await editor.load('new');
		for (const e of list) editor.addExercise(e);
	}

	it('removing a grouped exercise clears the orphaned group entry', async () => {
		await draftOf(A, B, C);
		editor.toggleSelect(0);
		editor.toggleSelect(1);
		editor.groupSelected();
		expect(editor.draft!.groups).toHaveLength(1);

		editor.removeExercise(0); // one member left → not a superset any more
		expect(editor.draft!.groups).toHaveLength(0);
		expect(editor.draft!.exercises[0].groupId).toBeNull();
		assertGroupsCoherent();
	});

	it('removing BOTH members leaves no unreachable group entry', async () => {
		await draftOf(A, B, C);
		editor.toggleSelect(0);
		editor.toggleSelect(1);
		editor.groupSelected();
		editor.removeExercise(0);
		editor.removeExercise(0);
		expect(editor.draft!.groups).toHaveLength(0);
		expect(editor.draft!.exercises.map((e) => e.exerciseId)).toEqual(['c']);
		assertGroupsCoherent();
	});

	it('removing the middle of a three-member group keeps the group intact', async () => {
		await draftOf(A, B, C, D);
		editor.toggleSelect(0);
		editor.toggleSelect(1);
		editor.toggleSelect(2);
		editor.groupSelected();
		editor.removeExercise(1);
		expect(editor.draft!.groups).toHaveLength(1);
		expect(shape().rows).toEqual(['a:g', 'c:g', 'd:-']);
		assertGroupsCoherent();
	});

	it('grouping a selection that straddles an existing superset absorbs it whole', async () => {
		// [A B C] grouped, then select B and D. Selecting B alone used to pull it out of
		// the run, leaving A and C sharing a group id but no longer adjacent — two
		// one-member "supersets" that no chip could ever clear.
		await draftOf(A, B, C, D);
		editor.toggleSelect(0);
		editor.toggleSelect(1);
		editor.toggleSelect(2);
		editor.groupSelected();

		editor.toggleSelect(1); // B
		editor.toggleSelect(3); // D
		editor.groupSelected();

		const s = shape();
		expect(s.rows).toEqual(['a:g', 'b:g', 'c:g', 'd:g']);
		expect(s.groups).toEqual(['g']);
		assertGroupsCoherent();
	});

	it('groups a plain non-adjacent selection by pulling the members together', async () => {
		await draftOf(A, B, C, D);
		editor.toggleSelect(0);
		editor.toggleSelect(2);
		editor.groupSelected();
		expect(shape().rows).toEqual(['a:g', 'c:g', 'b:-', 'd:-']);
		assertGroupsCoherent();
	});

	it('ungroup still clears both the members and the entry', async () => {
		await draftOf(A, B, C);
		editor.toggleSelect(0);
		editor.toggleSelect(1);
		editor.groupSelected();
		editor.ungroup(editor.draft!.groups[0].id);
		expect(editor.draft!.groups).toHaveLength(0);
		expect(editor.draft!.exercises.every((e) => e.groupId == null)).toBe(true);
		assertGroupsCoherent();
	});

	it('save() repairs a stored template that already carries an orphan group', async () => {
		const iso = '2026-01-01T00:00:00.000Z';
		h.templates.set('t1', {
			id: 't1',
			name: 'Legacy',
			exercises: [
				{ exerciseId: 'a', groupId: 'ghost', plannedSets: [{ targetReps: 8 }] },
				{ exerciseId: 'b', groupId: null, plannedSets: [{ targetReps: 8 }] }
			],
			groups: [
				{ id: 'ghost', restSec: 60 },
				{ id: 'gone', restSec: 60 }
			],
			createdAt: iso,
			updatedAt: iso
		});
		await editor.load('t1');
		await editor.save();
		const saved = h.templates.get('t1')!;
		expect(saved.groups).toHaveLength(0);
		expect(saved.exercises[0].groupId).toBeNull();
		assertGroupsCoherent();
	});
});

describe('reorder', () => {
	async function draftOf(...list: Exercise[]) {
		await editor.load('new');
		for (const e of list) editor.addExercise(e);
	}

	it('swaps two standalone exercises and is reversible', async () => {
		await draftOf(A, B, C);
		editor.moveExercise(0, 1);
		expect(shape().rows).toEqual(['b:-', 'a:-', 'c:-']);
		editor.moveExercise(1, -1);
		expect(shape().rows).toEqual(['a:-', 'b:-', 'c:-']);
	});

	it('is a no-op at the ends', async () => {
		await draftOf(A, B);
		editor.moveExercise(0, -1);
		editor.moveExercise(1, 1);
		expect(shape().rows).toEqual(['a:-', 'b:-']);
	});

	it('moves a superset block as a unit and never scatters it', async () => {
		await draftOf(A, B, C, D); // group B+C
		editor.toggleSelect(1);
		editor.toggleSelect(2);
		editor.groupSelected();
		expect(shape().rows).toEqual(['a:-', 'b:g', 'c:g', 'd:-']);

		editor.moveExercise(1, -1); // grab a member — the whole block jumps A
		expect(shape().rows).toEqual(['b:g', 'c:g', 'a:-', 'd:-']);
		assertGroupsCoherent();

		editor.moveExercise(2, -1); // A moves back up over the whole block
		expect(shape().rows).toEqual(['a:-', 'b:g', 'c:g', 'd:-']);
		assertGroupsCoherent();
	});

	it('jumps a neighbouring group whole rather than landing inside it', async () => {
		await draftOf(A, B, C, D); // group A+B
		editor.toggleSelect(0);
		editor.toggleSelect(1);
		editor.groupSelected();
		editor.moveExercise(2, -1); // C moves up past the A+B block
		expect(shape().rows).toEqual(['c:-', 'a:g', 'b:g', 'd:-']);
		assertGroupsCoherent();
	});

	it('canMove reports the block edges, not the row index', async () => {
		await draftOf(A, B, C); // group B+C at the tail
		editor.toggleSelect(1);
		editor.toggleSelect(2);
		editor.groupSelected();
		expect(editor.canMove(0, -1)).toBe(false);
		expect(editor.canMove(0, 1)).toBe(true);
		expect(editor.canMove(1, -1)).toBe(true); // block edge, not row 1
		expect(editor.canMove(1, 1)).toBe(false); // block already ends the list
		expect(editor.canMove(2, 1)).toBe(false);
		expect(editor.canMove(9, 1)).toBe(false);
	});

	it('clears the index-based selection so it cannot point at the wrong rows', async () => {
		await draftOf(A, B, C);
		editor.toggleSelect(0);
		editor.moveExercise(0, 1);
		expect(editor.selection.size).toBe(0);
	});
});

describe('duplicateTemplate', () => {
	const iso = '2026-01-01T00:00:00.000Z';
	const source: Template = {
		id: 't-src',
		name: 'Push Day',
		exercises: [
			{ exerciseId: 'a', groupId: 'g1', plannedSets: [{ targetReps: 8, targetWeight: 40 }] },
			{ exerciseId: 'b', groupId: 'g1', plannedSets: [{ targetReps: 10, targetWeight: 20 }] },
			{ exerciseId: 'c', groupId: null, plannedSets: [{ targetReps: 12 }] }
		],
		groups: [{ id: 'g1', restSec: 90 }],
		createdAt: iso,
		updatedAt: iso
	};

	it('mints a new id, a "<name> copy" name and fresh timestamps', () => {
		const copy = duplicateTemplate(source);
		expect(copy.id).not.toBe(source.id);
		expect(copy.name).toBe('Push Day copy');
		expect(copy.createdAt).not.toBe(iso);
		expect(copy.updatedAt).toBe(copy.createdAt);
		expect(copy.deletedAt).toBeUndefined();
	});

	it('deep-copies plannedSets so editing the copy cannot touch the original', () => {
		const copy = duplicateTemplate(source);
		copy.exercises[0].plannedSets[0].targetWeight = 999;
		copy.exercises[0].plannedSets.push({ targetReps: 5 });
		expect(source.exercises[0].plannedSets[0].targetWeight).toBe(40);
		expect(source.exercises[0].plannedSets).toHaveLength(1);
	});

	it('remaps superset group ids so the two templates share none', () => {
		const copy = duplicateTemplate(source);
		expect(copy.groups).toHaveLength(1);
		expect(copy.groups[0].id).not.toBe('g1');
		expect(copy.groups[0].restSec).toBe(90);
		// members still point at the copy's OWN group, and the run stays adjacent
		expect(copy.exercises[0].groupId).toBe(copy.groups[0].id);
		expect(copy.exercises[1].groupId).toBe(copy.groups[0].id);
		expect(copy.exercises[2].groupId).toBeNull();
		expect(source.exercises[0].groupId).toBe('g1');
	});

	it('copying a copy stacks the suffix rather than colliding', () => {
		const once = duplicateTemplate(source);
		const twice = duplicateTemplate(once);
		expect(twice.name).toBe('Push Day copy copy');
		expect(twice.id).not.toBe(once.id);
	});
});

// ── Unsaved changes: the dirty flag, the localStorage draft the edit page keeps, and
// what load() does with it. The page only wires these to a guard and a sheet.
describe('unsaved changes and the recovered draft', () => {
	const iso = '2026-03-01T10:00:00.000Z';
	const stored = (over: Partial<Template> = {}): Template => ({
		id: 'tpl', name: 'Pull', groups: [], createdAt: iso, updatedAt: iso,
		exercises: [{ exerciseId: 'a', plannedSets: [{ targetReps: 8, targetWeight: 40 }, { targetReps: 8, targetWeight: 40 }] }],
		...over
	});
	/** What the page writes to localStorage, read back the way the page reads it. */
	const roundTrip = (routeId: string) => parseTemplateDraftCache(JSON.stringify(editor.draftCache()), routeId);

	it('is clean as loaded, dirty once edited, clean again once saved', async () => {
		h.templates.set('tpl', stored());
		expect(await editor.load('tpl')).toBe('loaded');
		expect(editor.dirty).toBe(false);
		editor.draft!.exercises[0].plannedSets[0].targetWeight = 42.5;
		expect(editor.dirty).toBe(true);
		editor.draft!.exercises[0].plannedSets[0].targetWeight = 40;
		expect(editor.dirty).toBe(false); // edited back: nothing to lose
		editor.draft!.name = 'Pull Heavy';
		await editor.save();
		expect(editor.dirty).toBe(false);
		// a new template is clean until something is put in it
		await editor.load('new');
		expect(editor.dirty).toBe(false);
		editor.addExercise(A);
		expect(editor.dirty).toBe(true);
	});

	it('restores an unsaved draft of a stored template after a reload', async () => {
		h.templates.set('tpl', stored());
		await editor.load('tpl');
		editor.openedFrom = '/template/tpl';
		editor.draft!.name = 'Pull (edited)';
		const cached = roundTrip('tpl');
		expect(cached).not.toBeNull();
		expect(cached!.openedFrom).toBe('/template/tpl');

		// the WebView reloads: a fresh load with the cached draft
		expect(await editor.load('tpl', cached)).toBe('restored');
		expect(editor.draft!.name).toBe('Pull (edited)');
		expect(editor.dirty).toBe(true); // still unsaved, measured against what was stored
		expect(editor.isNew).toBe(false);
		await editor.save();
		expect(h.templates.get('tpl')!.name).toBe('Pull (edited)');
	});

	it('a restored draft keeps the reset-weights switch as it was left', async () => {
		h.templates.set('tpl', stored({ gym: 'Fitnes Frist' }));
		await editor.load('tpl');
		editor.draft!.gym = 'Fitness First'; // a corrected spelling: same gym, keep the weights
		editor.resetGymWeights = false;
		const cached = roundTrip('tpl');
		expect(cached!.resetGymWeights).toBe(false);
		expect(await editor.load('tpl', cached)).toBe('restored');
		expect(editor.resetGymWeights).toBe(false);
		// an older cache without the field restores with the switch on, as before
		const old = { ...cached!, resetGymWeights: undefined };
		expect(parseTemplateDraftCache(JSON.stringify(old), 'tpl')!.resetGymWeights).toBe(true);
	});

	it('never puts a draft over a template that has changed in storage since', async () => {
		h.templates.set('tpl', stored());
		await editor.load('tpl');
		editor.draft!.name = 'old edit';
		const cached = roundTrip('tpl');
		// a finished workout (or iCloud) rewrote the template meanwhile
		h.templates.set('tpl', stored({ name: 'Pull v2', updatedAt: '2026-03-02T10:00:00.000Z' }));
		expect(await editor.load('tpl', cached)).toBe('loaded');
		expect(editor.draft!.name).toBe('Pull v2');
		expect(editor.dirty).toBe(false);
	});

	it('restores a new template\'s draft under "new", and only there', async () => {
		editor.addExercise(A);
		editor.draft!.name = 'Legs';
		const uuid = editor.draft!.id;
		const raw = JSON.stringify(editor.draftCache());
		expect(parseTemplateDraftCache(raw, 'tpl')).toBeNull(); // not a stored template's draft
		const cached = parseTemplateDraftCache(raw, 'new');
		expect(await editor.load('new', cached)).toBe('restored');
		expect(editor.draft!.id).toBe(uuid);
		expect(editor.draft!.name).toBe('Legs');
		expect(editor.isNew).toBe(true);
	});

	it('ignores a cached draft that is malformed, old, or another template\'s', async () => {
		expect(parseTemplateDraftCache(null, 'tpl')).toBeNull();
		expect(parseTemplateDraftCache('{not json', 'tpl')).toBeNull();
		expect(parseTemplateDraftCache(JSON.stringify({ version: 0 }), 'tpl')).toBeNull();
		h.templates.set('tpl', stored());
		await editor.load('tpl');
		const raw = JSON.stringify(editor.draftCache());
		expect(parseTemplateDraftCache(raw, 'other')).toBeNull();
		expect(parseTemplateDraftCache(raw, 'new')).toBeNull();
		const broken = JSON.parse(raw);
		broken.draft.exercises[0].plannedSets = 'nope';
		expect(parseTemplateDraftCache(JSON.stringify(broken), 'tpl')).toBeNull();
	});

	it('reports a template that is no longer stored', async () => {
		expect(await editor.load('gone')).toBe('missing');
		expect(editor.draft).toBeNull();
	});
});

// A failed load must not leave the LAST template's draft live: Save on the "New
// Template" screen then overwrote that template.
describe('a load that fails', () => {
	it('clears the previous draft before reading, so Save has nothing to write over', async () => {
		h.templates.set('tpl', {
			id: 'tpl', name: 'Push', groups: [], createdAt: '', updatedAt: '',
			exercises: [{ exerciseId: 'a', plannedSets: [{ targetReps: 8 }] }]
		});
		await editor.load('tpl');
		editor.draft!.name = 'Push (half edited)';
		const fail = vi.spyOn(h.repo, 'listExercises').mockRejectedValueOnce(new Error('IndexedDB is gone'));
		await expect(editor.load('new')).rejects.toThrow('IndexedDB is gone');
		expect(editor.draft).toBeNull();
		expect(editor.isNew).toBe(true);
		expect(editor.dirty).toBe(false);
		expect(await editor.save()).toBeNull();
		expect(h.templates.get('tpl')!.name).toBe('Push');
		fail.mockRestore();
		// and a retry opens normally
		expect(await editor.load('new')).toBe('loaded');
		expect(editor.draft!.exercises).toHaveLength(0);
	});

	it('an older load that resolves late does not replace a newer one', async () => {
		h.templates.set('slow', { id: 'slow', name: 'Slow', groups: [], createdAt: '', updatedAt: '', exercises: [] });
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const get = vi.spyOn(h.repo, 'getTemplate').mockImplementationOnce(async (id: string) => {
			await gate;
			return h.templates.get(id);
		});
		const first = editor.load('slow');
		const second = editor.load('new');
		expect(await second).toBe('loaded');
		release();
		await first;
		expect(editor.isNew).toBe(true);
		expect(editor.draft!.name).toBe('New Template');
		get.mockRestore();
	});
});

// The page scrolls the exercise just added on the picker trip into view when it comes
// back; the store says which one, once.
describe('the exercise to reveal after the picker', () => {
	it('is the one just added, handed out once, and survives the keepDraft round trip', async () => {
		editor.addExercise(A);
		editor.addExercise(B);
		editor.keepDraft = true;
		expect(await editor.load('new')).toBe('kept');
		expect(editor.takeReveal()).toBe(1);
		expect(editor.takeReveal()).toBeNull();
	});

	it('is forgotten by a fresh load', async () => {
		editor.addExercise(A);
		await editor.load('new');
		expect(editor.takeReveal()).toBeNull();
	});
});

// Moving a template to another gym clears the old gym's machine weights — but not the
// ones the user has just typed for the new gym.
describe('moving gyms keeps the weights typed for the new gym', () => {
	const cable = ex('cab', { equipment: 'cable', weightStep: 5 });
	const stored = (): Template => ({
		id: 'mv', name: 'Pull', gym: 'Home', groups: [], createdAt: '', updatedAt: '',
		exercises: [{ exerciseId: 'cab', plannedSets: [{ targetWeight: 40, targetReps: 8 }, { targetWeight: 45, targetReps: 8 }, { targetWeight: 50, targetReps: 8 }] }]
	});
	const at = (gym: string, weight: number): WorkoutSession => ({
		id: 'l', gym, startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T11:00:00.000Z',
		exercises: [{ exerciseId: 'cab', sets: [{ index: 0, completed: true, weight, reps: 8 }] }]
	});
	const weights = () => h.templates.get('mv')!.exercises[0].plannedSets.map((ps) => ps.targetWeight);
	beforeEach(() => {
		h.exercises.push(cable);
		h.templates.set('mv', stored());
	});

	it('clears only what is still as stored, then fills the blanks from the new gym', async () => {
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async () => at('Jetts', 30));
		await editor.load('mv');
		editor.draft!.gym = 'Jetts';
		editor.draft!.exercises[0].plannedSets[1].targetWeight = 35; // typed for Jetts
		await editor.save();
		expect(weights()).toEqual([30, 35, 30]);
		lookup.mockRestore();
	});

	it('keeps every weight when all of them were retyped', async () => {
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async () => at('Jetts', 30));
		await editor.load('mv');
		editor.draft!.gym = 'Jetts';
		// heavier stack: the old numbers shifted along by one must not read as "unchanged"
		editor.draft!.exercises[0].plannedSets.forEach((ps, k) => (ps.targetWeight = [45, 50, 55][k]));
		await editor.save();
		expect(weights()).toEqual([45, 50, 55]);
		lookup.mockRestore();
	});

	it('re-primes an exercise added BEFORE the gym changed, keeping what was typed', async () => {
		const other = ex('m3', { equipment: 'machine' });
		h.exercises.push(other);
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (id, opts) => {
			if (id !== 'm3') return undefined;
			if (opts?.gym !== 'Home') return undefined; // never done at Jetts
			return { ...at('Home', 60), exercises: [{ exerciseId: 'm3', sets: [{ index: 0, completed: true, weight: 60, reps: 8 }] }] };
		});
		await editor.load('mv');
		editor.addExercise(other); // primed for Home, the gym the draft names now
		await flush();
		const added = () => editor.draft!.exercises[1].plannedSets.map((ps) => ps.targetWeight);
		expect(added().every((w) => w === 60)).toBe(true);
		editor.draft!.exercises[1].plannedSets[0].targetWeight = 65; // typed
		editor.draft!.gym = 'Jetts';
		await editor.save();
		const saved = h.templates.get('mv')!.exercises[1].plannedSets.map((ps) => ps.targetWeight);
		expect(saved[0]).toBe(65);
		expect(saved.slice(1).every((w) => w === undefined)).toBe(true); // Home's 60 is not Jetts' plan
		lookup.mockRestore();
	});

	it('still re-primes an added exercise after the draft is restored from a reload', async () => {
		const other = ex('m5', { equipment: 'machine' });
		h.exercises.push(other);
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (id, opts) => {
			if (id !== 'm5') return undefined;
			if (opts?.gym !== 'Home') return undefined;
			return { ...at('Home', 45), exercises: [{ exerciseId: 'm5', sets: [{ index: 0, completed: true, weight: 45, reps: 8 }] }] };
		});
		await editor.load('mv');
		editor.addExercise(other);
		await flush();
		editor.draft!.gym = 'Jetts';
		// the WebView reloads with the draft cached
		const cached = parseTemplateDraftCache(JSON.stringify(editor.draftCache()), 'mv');
		expect(await editor.load('mv', cached)).toBe('restored');
		await editor.save();
		const saved = h.templates.get('mv')!.exercises[1].plannedSets.map((ps) => ps.targetWeight);
		expect(saved.every((w) => w === undefined)).toBe(true); // not Home's 45
		lookup.mockRestore();
	});

	it('a second copy added in this edit and moved above the stored one is not paired with it', async () => {
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (_id, opts) => (opts?.gym ? undefined : at('Home', 50)));
		await editor.load('mv');
		editor.addExercise(cable); // a second Cable Row
		await flush();
		editor.draft!.exercises[1].plannedSets.forEach((ps) => (ps.targetWeight = 25)); // typed for Jetts
		editor.moveExercise(1, -1); // above the stored one
		editor.draft!.gym = 'Jetts';
		await editor.save();
		const saved = h.templates.get('mv')!.exercises.map((te) => te.plannedSets.map((ps) => ps.targetWeight));
		expect(saved[0].every((w) => w === 25)).toBe(true); // the added copy keeps what was typed
		expect(saved[1].every((w) => w === undefined)).toBe(true); // the stored one is cleared (never at Jetts)
		lookup.mockRestore();
	});

	/** A machine last lifted at Home (60) and at Jetts (40); anywhere = the Jetts one. */
	const twoGyms = (id: string) =>
		vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (exId, opts) => {
			if (exId !== id) return undefined;
			const w = opts?.gym === 'Home' ? 60 : 40;
			return { ...at(opts?.gym === 'Home' ? 'Home' : 'Jetts', w), exercises: [{ exerciseId: id, sets: [{ index: 0, completed: true, weight: w, reps: 8 }] }] };
		});

	it('an exercise added while the gym read Jetts is re-primed when the gym is moved BACK to Home', async () => {
		const m = ex('m6', { equipment: 'machine' });
		h.exercises.push(m);
		const lookup = twoGyms('m6');
		await editor.load('mv'); // stored at Home
		editor.draft!.gym = 'Jetts';
		editor.addExercise(m);
		await flush();
		expect(editor.draft!.exercises[1].plannedSets.every((ps) => ps.targetWeight === 40)).toBe(true);
		editor.draft!.gym = 'Home'; // changed mind: not a move at all
		await editor.save();
		const saved = h.templates.get('mv')!.exercises[1].plannedSets.map((ps) => ps.targetWeight);
		expect(saved.every((w) => w === 60)).toBe(true); // Home's numbers, not Jetts'
		lookup.mockRestore();
	});

	it('a new template given its gym after an exercise was added primes it for that gym', async () => {
		const m = ex('m7', { equipment: 'machine' });
		h.exercises.push(m);
		const lookup = twoGyms('m7');
		await editor.load('new');
		editor.draft!.name = 'Fresh';
		editor.addExercise(m); // no gym yet: primed from anywhere (40)
		await flush();
		editor.draft!.gym = 'Home';
		const id = await editor.save();
		const saved = h.templates.get(id!)!.exercises[0].plannedSets.map((ps) => ps.targetWeight);
		expect(saved.every((w) => w === 60)).toBe(true);
		lookup.mockRestore();
	});

	it('an added exercise\'s suggested warm-ups are rebuilt from the new gym\'s weight', async () => {
		const m = ex('m8', { equipment: 'machine', weightStep: 5 });
		h.exercises.push(m);
		const lookup = twoGyms('m8');
		await editor.load('mv'); // Home
		editor.addExercise(m); // primed 60 at Home
		await flush();
		expect(editor.addWarmupLadder(1)).toBe(true); // ramps to 60
		const before = editor.draft!.exercises[1].plannedSets.filter((ps) => ps.kind === 'warmup').map((ps) => ps.targetWeight);
		editor.draft!.gym = 'Jetts';
		await editor.save();
		const sets = h.templates.get('mv')!.exercises[1].plannedSets;
		const warm = sets.filter((ps) => ps.kind === 'warmup').map((ps) => ps.targetWeight);
		const work = sets.filter((ps) => ps.kind !== 'warmup').map((ps) => ps.targetWeight);
		expect(work.every((w) => w === 40)).toBe(true);
		expect(warm).not.toEqual(before); // not still ramping to Home's 60
		expect(Math.max(...(warm as number[]))).toBeLessThan(40); // every rung under the working weight
		lookup.mockRestore();
	});

	it('clears a set added in this edit that copied an old weight, and leaves a new exercise alone', async () => {
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async (_id, opts) => (opts?.gym ? undefined : at('Home', 50)));
		await editor.load('mv');
		editor.addSet(0); // copies 50, the old gym's
		const other = ex('m2', { equipment: 'machine' });
		h.exercises.push(other);
		editor.addExercise(other);
		await flush();
		editor.draft!.exercises[1].plannedSets[0].targetWeight = 70; // typed for the new one
		editor.draft!.gym = 'Jetts';
		await editor.save();
		expect(weights()).toEqual([undefined, undefined, undefined, undefined]); // never done at Jetts
		expect(h.templates.get('mv')!.exercises[1].plannedSets[0].targetWeight).toBe(70);
		lookup.mockRestore();
	});

	it('keeps warm-ups typed for the new gym instead of rebuilding the ladder', async () => {
		h.templates.set('mv', {
			...stored(),
			exercises: [{ exerciseId: 'cab', plannedSets: [{ targetWeight: 20, targetReps: 8, kind: 'warmup' }, { targetWeight: 40, targetReps: 8 }] }]
		});
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(async () => at('Jetts', 60));
		await editor.load('mv');
		editor.draft!.gym = 'Jetts';
		editor.draft!.exercises[0].plannedSets[0].targetWeight = 25;
		await editor.save();
		const sets = h.templates.get('mv')!.exercises[0].plannedSets;
		expect(sets.map((ps) => [ps.kind ?? 'work', ps.targetWeight])).toEqual([['warmup', 25], ['work', 60]]);
		lookup.mockRestore();
	});

	it('clearOldGymWeights pairs by kind, in order', () => {
		const sets = [{ targetWeight: 20, kind: 'warmup' as const }, { targetWeight: 40 }, { targetWeight: 42.5 }, { targetWeight: 40 }];
		const before = [{ targetWeight: 20, kind: 'warmup' as const }, { targetWeight: 40 }, { targetWeight: 40 }];
		expect(clearOldGymWeights(sets, before)).toBe(3);
		// the third working set is new in this edit and holds an old weight: cleared too
		expect(sets.map((ps) => ps.targetWeight)).toEqual([undefined, undefined, 42.5, undefined]);
	});
});

// Remove pops the last set. After a warm-up ladder (W W W 1) that was the only WORKING
// set, leaving an exercise of warm-ups only.
describe('working sets', () => {
	const bar = ex('bar2', { equipment: 'barbell' });
	beforeEach(() => {
		h.exercises.push(bar);
		h.templates.set('w', {
			id: 'w', name: 'Bench', groups: [], createdAt: '', updatedAt: '',
			exercises: [{ exerciseId: 'bar2', plannedSets: [
				{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, { targetWeight: 60, targetReps: 5, kind: 'warmup' }, { targetWeight: 80, targetReps: 5 }
			] }]
		});
	});

	it('Remove never takes the last working set', async () => {
		await editor.load('w');
		expect(editor.canRemoveSet(0)).toBe(false);
		expect(editor.removeSet(0)).toBe(false);
		expect(editor.draft!.exercises[0].plannedSets).toHaveLength(3);
		editor.addSet(0); // a second working set: now one may go
		expect(editor.canRemoveSet(0)).toBe(true);
		expect(editor.removeSet(0)).toBe(true);
		expect(editor.draft!.exercises[0].plannedSets.map((ps) => ps.kind ?? 'work')).toEqual(['warmup', 'warmup', 'work']);
		expect(editor.canRemoveSet(9)).toBe(false);
	});

	it('Remove may take a trailing warm-up, but never the only set', async () => {
		await editor.load('w');
		editor.markWarmup(0, 0, false); // 40 is a working set again: 1 W 2
		editor.markWarmup(0, 2, true); // and the last set a warm-up: 1 W W
		expect(editor.canRemoveSet(0)).toBe(true);
		expect(editor.removeSet(0)).toBe(true);
		expect(editor.draft!.exercises[0].plannedSets.map((ps) => ps.kind ?? 'work')).toEqual(['work', 'warmup']);
		expect(editor.canRemoveSet(0)).toBe(true); // the warm-up can go; set 1 stays
		expect(editor.removeSet(0)).toBe(true);
		expect(editor.canRemoveSet(0)).toBe(false);
		await editor.load('new');
		editor.addExercise(A);
		while (editor.removeSet(0));
		expect(editor.draft!.exercises[0].plannedSets).toHaveLength(1);
	});

	it('Save refuses an exercise with warm-ups only, and says which', async () => {
		await editor.load('w');
		expect(editor.saveProblem()).toBeNull();
		editor.markWarmup(0, 2, true);
		expect(editor.saveProblem()).toMatch(/^bar2 has only warm-up sets\./);
		editor.addSet(0); // "Add set" after warm-ups adds a working set
		expect(editor.saveProblem()).toBeNull();
	});

	it('Save still refuses a nameless or empty template', async () => {
		await editor.load('new');
		expect(editor.saveProblem()).toMatch(/name and at least one exercise/);
		editor.addExercise(A);
		editor.draft!.name = '   ';
		expect(editor.saveProblem()).toMatch(/name and at least one exercise/);
	});
});
