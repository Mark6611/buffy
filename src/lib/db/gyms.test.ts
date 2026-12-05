import { describe, expect, it } from 'vitest';
import { DexieRepository } from './dexie';
import type { Template, WorkoutSession } from '$lib/types';

const session = (id: string, day: number, gym: string | undefined, over: Partial<WorkoutSession> = {}): WorkoutSession => ({
	id, gym, sourceTemplateId: 'tpl',
	startedAt: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
	endedAt: `2026-11-${String(day).padStart(2, '0')}T11:00:00.000Z`,
	updatedAt: `2026-11-${String(day).padStart(2, '0')}T11:00:00.000Z`,
	exercises: [{ exerciseId: 'row', sets: [{ index: 0, completed: true, weight: 40, reps: 8 }] }],
	...over
});
const template = (id: string, gym?: string, over: Partial<Template> = {}): Template => ({
	id, name: id, gym, exercises: [], groups: [], createdAt: '', updatedAt: '2026-11-01T00:00:00.000Z', ...over
});

/** The repository's own policy over in-memory tables shaped like the Dexie calls it makes. */
function repositoryWith(sessions: WorkoutSession[], templates: Template[] = []) {
	const table = <T extends { id: string }>(rows: T[]) => {
		const data = new Map(rows.map((r) => [r.id, structuredClone(r)]));
		const all = () => [...data.values()].map((r) => structuredClone(r));
		return {
			data,
			toArray: async () => all(),
			put: async (value: T) => void data.set(value.id, structuredClone(value)),
			orderBy: (key: keyof T) => ({
				reverse: () => ({ toArray: async () => all().sort((a, b) => String(b[key]).localeCompare(String(a[key]))) })
			}),
			where: (key: keyof T) => ({ equals: (value: unknown) => ({ toArray: async () => all().filter((r) => r[key] === value) }) })
		};
	};
	const s = table(sessions);
	const t = table(templates);
	const repo = Object.create(DexieRepository.prototype) as DexieRepository;
	Object.assign(repo, { db: { sessions: s, templates: t, transaction: async (...args: unknown[]) => (args.at(-1) as () => Promise<unknown>)() } });
	return { repo, sessions: s.data, templates: t.data };
}

describe('lastSessionForExercise by gym', () => {
	const rows = [
		session('home-old', 1, 'Home'),
		session('jetts', 5, 'Jetts'),
		session('home-new', 9, 'home'),
		session('untagged', 12, undefined),
		session('deleted-jetts', 20, 'Jetts', { deletedAt: '2026-11-21T00:00:00.000Z' }),
		session('live-jetts', 21, 'Jetts', { endedAt: undefined }),
		session('jetts-other-exercise', 22, 'Jetts', { exercises: [{ exerciseId: 'curl', sets: [] }] })
	];
	it('without a gym: the most recent finished session anywhere, as before', async () => {
		const { repo } = repositoryWith(rows);
		expect((await repo.lastSessionForExercise('row'))?.id).toBe('untagged');
	});
	it('with a gym: that gym in any spelling, never deleted or unfinished, never another gym', async () => {
		const { repo } = repositoryWith(rows.filter((r) => r.id !== 'untagged'));
		expect((await repo.lastSessionForExercise('row', { gym: 'Jetts' }))?.id).toBe('jetts');
		expect((await repo.lastSessionForExercise('row', { gym: ' HOME ' }))?.id).toBe('home-new');
		expect(await repo.lastSessionForExercise('row', { gym: 'Nowhere' })).toBeUndefined();
	});
	it('with a gym: a session that names none also counts — unknown is not elsewhere', async () => {
		const { repo } = repositoryWith(rows);
		expect((await repo.lastSessionForExercise('row', { gym: 'Jetts' }))?.id).toBe('untagged'); // newer than 'jetts'
		expect((await repo.lastSessionForExercise('row', { gym: 'Nowhere' }))?.id).toBe('untagged');
		const blank = repositoryWith([session('blank', 3, '   '), session('home', 1, 'Home')]);
		expect((await blank.repo.lastSessionForExercise('row', { gym: 'Jetts' }))?.id).toBe('blank');
	});
});

describe('renameGym', () => {
	it('renames every live record at that gym, restamps it, and leaves the rest alone', async () => {
		const db = repositoryWith(
			[session('a', 1, 'Jets'), session('b', 2, 'jets', { calories: { kcal: 300, method: 'hr' } }), session('c', 3, 'Home'), session('d', 4, 'Jets', { deletedAt: 'x' })],
			[template('t1', 'JETS'), template('t2', 'Home'), template('t3')]
		);
		expect(await db.repo.renameGym('jets', '  Jetts  Asok ')).toEqual({ sessions: 2, templates: 1 });
		expect(db.sessions.get('a')!.gym).toBe('Jetts Asok');
		expect(db.sessions.get('b')!.gym).toBe('Jetts Asok');
		expect(db.sessions.get('b')!.calories).toEqual({ kcal: 300, method: 'hr' }); // health untouched
		expect(db.sessions.get('a')!.updatedAt! > '2026-11-01T11:00:00.000Z').toBe(true); // syncs like an edit
		expect(db.sessions.get('c')!.gym).toBe('Home');
		expect(db.sessions.get('c')!.updatedAt).toBe('2026-11-03T11:00:00.000Z');
		expect(db.sessions.get('d')!.gym).toBe('Jets'); // a tombstone is not resurrected or rewritten
		expect(db.templates.get('t1')!.gym).toBe('Jetts Asok');
		expect(db.templates.get('t3')!.gym).toBeUndefined();
	});
	it('merges into an existing gym, and removes the tag when given no name', async () => {
		const db = repositoryWith([session('a', 1, 'Jetts 2'), session('b', 2, 'Jetts')], [template('t1', 'Jetts 2')]);
		expect(await db.repo.renameGym('Jetts 2', 'Jetts')).toEqual({ sessions: 1, templates: 1 });
		expect([...db.sessions.values()].map((s) => s.gym)).toEqual(['Jetts', 'Jetts']);
		expect(await db.repo.renameGym('Jetts', undefined)).toEqual({ sessions: 2, templates: 1 });
		expect('gym' in db.sessions.get('a')!).toBe(false);
		expect('gym' in db.templates.get('t1')!).toBe(false);
	});
	it('does nothing for a blank name, and a re-spelling only rewrites records that differ', async () => {
		const db = repositoryWith([session('a', 1, 'jetts'), session('b', 2, 'Jetts')]);
		expect(await db.repo.renameGym('  ', 'X')).toEqual({ sessions: 0, templates: 0 });
		expect(await db.repo.renameGym('JETTS', 'Jetts')).toEqual({ sessions: 1, templates: 0 });
		expect(db.sessions.get('b')!.updatedAt).toBe('2026-11-02T11:00:00.000Z');
	});
});

describe('tagTemplateSessions', () => {
	it('tags only this template\'s finished sessions that name no gym', async () => {
		const db = repositoryWith([
			session('mine', 1, undefined),
			session('mine-blank', 2, '  '),
			session('mine-tagged', 3, 'Jetts'),
			session('other-template', 4, undefined, { sourceTemplateId: 'other' }),
			session('mine-live', 5, undefined, { endedAt: undefined }),
			session('mine-deleted', 6, undefined, { deletedAt: 'x' })
		]);
		expect(await db.repo.tagTemplateSessions('tpl', ' Home ')).toBe(2);
		expect(db.sessions.get('mine')!.gym).toBe('Home');
		expect(db.sessions.get('mine-blank')!.gym).toBe('Home');
		expect(db.sessions.get('mine-tagged')!.gym).toBe('Jetts'); // never overwritten
		expect(db.sessions.get('other-template')!.gym).toBeUndefined();
		expect(db.sessions.get('mine-live')!.gym).toBeUndefined();
		expect(db.sessions.get('mine-deleted')!.gym).toBeUndefined();
		expect(await db.repo.tagTemplateSessions('tpl', '')).toBe(0);
	});
});

describe('lastSessionForExercise needs a real working set', () => {
	it('skips a session where only the warm-ups were done, or nothing was ticked', async () => {
		const real = session('real', 1, undefined);
		const warmupsOnly = session('warmups-only', 5, undefined, { exercises: [{ exerciseId: 'row', sets: [{ index: 0, completed: true, weight: 20, reps: 8, kind: 'warmup' }] }] });
		const unticked = session('unticked', 9, undefined, { exercises: [{ exerciseId: 'row', sets: [{ index: 0, completed: false, weight: 40, reps: 8 }] }] });
		const { repo } = repositoryWith([real, warmupsOnly, unticked]);
		expect((await repo.lastSessionForExercise('row'))?.id).toBe('real');
	});
});

