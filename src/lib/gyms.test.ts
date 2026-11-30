import { describe, expect, it } from 'vitest';
import { gymKey, isGymScoped, knownGyms, lastTimeFor, lastUsedGym, normalizeGym, planWeightsApply, sameGym } from '$lib/gyms';
import { computeSuggestion, suggestionLastLabel, suggestionVerdict } from '$lib/progression';
import type { Exercise, PlannedSet, Template, WorkoutSession } from '$lib/types';

const ex = (o: Partial<Exercise>): Exercise => ({
	id: 'x', name: 'X', equipment: 'machine', primaryMuscles: [], secondaryMuscles: [],
	trackingType: 'weight_reps', loadType: 'total', defaultTargetReps: 8, weightStep: 5, ...o
});
const sess = (id: string, day: number, gym: string | undefined, weight = 40, exerciseId = 'x'): WorkoutSession => ({
	id, gym, sourceTemplateId: 't',
	startedAt: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
	endedAt: `2026-11-${String(day).padStart(2, '0')}T11:00:00.000Z`,
	exercises: [{ exerciseId, sets: [0, 1, 2].map((index) => ({ index, completed: true, weight, reps: 8 })) }]
});
const tpl = (id: string, gym?: string): Template => ({ id, name: id, gym, exercises: [], groups: [], createdAt: '', updatedAt: '' });

describe('gym names', () => {
	it('stores what was typed, tidied, and treats blank as no gym', () => {
		expect(normalizeGym('  Fitness   First ')).toBe('Fitness First');
		expect(normalizeGym('')).toBeUndefined();
		expect(normalizeGym('   ')).toBeUndefined();
		expect(normalizeGym(undefined)).toBeUndefined();
		expect(normalizeGym(null)).toBeUndefined();
		expect(normalizeGym('x'.repeat(60))).toHaveLength(40);
	});
	it('compares without regard to case or spacing', () => {
		expect(sameGym('Fitness First', ' fitness  FIRST')).toBe(true);
		expect(sameGym('Fitness First', 'Fitness First 2')).toBe(false);
		expect(sameGym(undefined, '')).toBe(true); // no gym is no gym
		expect(gymKey('Jetts')).toBe('jetts');
	});
});

describe('which exercises are tied to a gym', () => {
	it('machines and cables are; free weights, bodyweight and cardio are not', () => {
		expect(isGymScoped(ex({ equipment: 'machine' }))).toBe(true);
		expect(isGymScoped(ex({ equipment: 'cable' }))).toBe(true);
		for (const equipment of ['barbell', 'dumbbell', 'kettlebell', 'bodyweight', 'cardio'] as const) {
			expect(isGymScoped(ex({ equipment }))).toBe(false);
		}
		expect(isGymScoped(undefined)).toBe(false);
	});
});

describe('knownGyms', () => {
	it('lists each gym once, most recently trained at first, with the latest spelling', () => {
		const gyms = knownGyms(
			[tpl('a', 'Jetts'), tpl('b', 'Home'), tpl('c'), tpl('d', 'jetts')],
			[sess('1', 1, 'jetts'), sess('2', 5, 'Fitness First'), sess('3', 9, 'Jetts Asok'), sess('4', 3, 'JETTS'), sess('5', 7, undefined)]
		);
		expect(gyms.map((g) => g.name)).toEqual(['Jetts Asok', 'Fitness First', 'JETTS', 'Home']);
		expect(gyms.find((g) => g.name === 'JETTS')).toMatchObject({ sessions: 2, templates: 2 });
		expect(gyms.find((g) => g.name === 'Home')).toMatchObject({ sessions: 0, templates: 1, lastUsed: '' });
		expect(knownGyms([tpl('a')], [sess('1', 1, undefined)])).toEqual([]);
	});
	it('a quick log starts at the gym of the latest finished session that names one', () => {
		const live = { ...sess('live', 20, 'Somewhere New'), endedAt: undefined };
		expect(lastUsedGym([sess('1', 1, 'Jetts'), sess('2', 9, undefined), sess('3', 5, 'Home'), live])).toBe('Home');
		expect(lastUsedGym([sess('2', 9, undefined)])).toBeUndefined();
	});
});

describe('lastTimeFor', () => {
	const all = [sess('old-home', 1, 'Home', 30), sess('jetts', 5, 'Jetts', 40), sess('newer-home', 9, 'Home', 35), sess('untagged', 12, undefined, 50)];
	const lookup = async (exerciseId: string, opts: { gym?: string } = {}) =>
		[...all].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
			.find((s) => (opts.gym === undefined || gymKey(s.gym) === gymKey(opts.gym)) && s.exercises.some((e) => e.exerciseId === exerciseId));

	it('reads a machine exercise from the latest session AT THIS GYM', async () => {
		expect((await lastTimeFor(lookup, ex({}), 'jetts')).last?.id).toBe('jetts');
		expect((await lastTimeFor(lookup, ex({}), 'Home')).last?.id).toBe('newer-home');
		expect((await lastTimeFor(lookup, ex({}), 'Home')).elsewhere).toBeUndefined();
	});
	it('falls back to the latest session anywhere, and says where it was', async () => {
		const first = await lastTimeFor(lookup, ex({}), 'Brand New Gym');
		expect(first.last?.id).toBe('untagged');
		expect(first.elsewhere).toBe(''); // that session names no gym
		const tagged = await lastTimeFor(async (id, opts = {}) => (opts.gym ? undefined : all[1]), ex({}), 'Brand New Gym');
		expect(tagged.elsewhere).toBe('Jetts');
		expect(await lastTimeFor(async () => undefined, ex({}), 'Jetts')).toEqual({ last: undefined });
	});
	it('ignores the gym for free weights, and for a workout that names none', async () => {
		expect((await lastTimeFor(lookup, ex({ equipment: 'barbell' }), 'Jetts')).last?.id).toBe('untagged');
		expect((await lastTimeFor(lookup, ex({}), undefined)).last?.id).toBe('untagged');
		expect((await lastTimeFor(lookup, ex({}), '  ')).elsewhere).toBeUndefined();
	});
});

describe('a routine run at a gym that is not its own', () => {
	it('reads the plan\'s weights only where they were set', () => {
		expect(planWeightsApply(ex({}), 'Home', 'home')).toBe(true);
		expect(planWeightsApply(ex({}), 'Home', 'Jetts')).toBe(false);
		expect(planWeightsApply(ex({ equipment: 'barbell' }), 'Home', 'Jetts')).toBe(true); // a bar is a bar
		expect(planWeightsApply(ex({}), undefined, 'Jetts')).toBe(true); // nothing says the plan is another gym's
		expect(planWeightsApply(ex({}), 'Home', undefined)).toBe(true);
	});
});

describe('the suggestion on a first time at a gym', () => {
	const plan: PlannedSet[] = [0, 1, 2].map(() => ({ targetWeight: 40, targetReps: 8 }));
	const elsewhere = sess('jetts', 5, 'Jetts', 60);

	it('starts from the plan when the plan is this gym\'s, and adds nothing', () => {
		const sg = computeSuggestion(ex({}), elsewhere, { plannedSets: plan, elsewhere: 'Jetts' })!;
		expect(sg.nextSets?.map((s) => s.weight)).toEqual([40, 40, 40]);
		expect(sg.hit).toBe(false);
		expect(sg.stepLabel).toBe('first time here');
		expect(sg.planChanged).toBeUndefined();
		expect(suggestionLastLabel(sg)).toBe('8×60kg at Jetts');
		expect(suggestionVerdict(sg, 'workout')).toBe('first time at this gym →');
	});
	it('starts from the other gym\'s numbers when the plan\'s weights are not for here', () => {
		const stripped = plan.map((ps) => ({ ...ps, targetWeight: undefined }));
		const sg = computeSuggestion(ex({}), elsewhere, { plannedSets: stripped, elsewhere: '' })!;
		expect(sg.nextSets?.map((s) => s.weight)).toEqual([60, 60, 60]);
		expect(suggestionLastLabel(sg)).toBe('8×60kg elsewhere');
	});
	it('does the same for an exercise added mid-workout', () => {
		const sg = computeSuggestion(ex({}), elsewhere, { elsewhere: 'Jetts' })!;
		expect(sg.nextWeight).toBe(60); // hit every rep there, still no +5 here
		expect(sg.hit).toBe(false);
		expect(sg.stepLabel).toBe('first time here');
	});
	it('with history at this gym, a plan from another gym is not a floor', () => {
		// plan says 40 (set at Home); at Jetts the same stack reads 25
		const here = sess('jetts', 5, 'Jetts', 25);
		const stripped = plan.map((ps) => ({ ...ps, targetWeight: undefined }));
		const sg = computeSuggestion(ex({}), here, { plannedSets: stripped })!;
		expect(sg.hit).toBe(true);
		expect(sg.nextSets?.map((s) => s.weight)).toEqual([30, 30, 30]);
		expect(suggestionLastLabel(sg)).toBe('8×25kg');
	});
});
