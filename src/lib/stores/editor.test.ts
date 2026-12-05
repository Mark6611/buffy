// Template editor draft store: draft survival across the picker/custom-exercise
// detours, superset group integrity, reorder, and the pure duplicate helper.
//
// Group integrity is the subtle part: BOTH consumers (the template detail screen and
// the live workout's groupBounds) define a superset as a maximal run of CONSECUTIVE
// exercises sharing a groupId, so every structural edit has to leave the draft in a
// state where "shares a groupId" and "is adjacent" still mean the same thing.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Exercise, Template, WorkoutSession } from '$lib/types';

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
			tagTemplateSessions: async (templateId: string, gym: string) => {
				tagged.push([templateId, gym]);
				return 0;
			}
		}
	};
});
vi.mock('$lib/db', () => ({ getRepository: () => h.repo, ensureSeeded: async () => {} }));

import { editor, duplicateTemplate } from '$lib/stores/editor.svelte';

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
