import { describe, expect, it, vi } from 'vitest';
import { DexieRepository } from './dexie';
import type { WorkoutSession } from '$lib/types';

const original: WorkoutSession = {
	id: 'session', title: 'Original', sourceTemplateId: 'routine',
	startedAt: '2026-09-07T01:00:00Z', endedAt: '2026-09-07T02:00:00Z',
	updatedAt: '2026-09-07T02:01:00Z', exercises: [], calories: { kcal: 100, method: 'met' }
};

/** Test the repository's read/check/write policy without substituting it with an upsert mock. */
function repositoryWith(fresh: WorkoutSession | undefined) {
	let record = fresh && structuredClone(fresh);
	let insideTransaction = false;
	const table = {
		get: vi.fn(async () => { expect(insideTransaction).toBe(true); return record && structuredClone(record); }),
		put: vi.fn(async (value: WorkoutSession) => { expect(insideTransaction).toBe(true); record = structuredClone(value); })
	};
	const transaction = vi.fn(async (mode: string, target: unknown, callback: () => Promise<unknown>) => {
		expect(mode).toBe('rw');
		expect(target).toBe(table);
		insideTransaction = true;
		try { return await callback(); } finally { insideTransaction = false; }
	});
	const repo = Object.create(DexieRepository.prototype) as DexieRepository;
	Object.assign(repo, { db: { sessions: table, transaction } });
	return { repo, table, transaction, read: () => record };
}

describe('atomic finished-workout correction', () => {
	it('saves corrections while preserving freshly computed local health', async () => {
		const fresh = { ...original, calories: { kcal: 350, method: 'hr' as const } };
		const db = repositoryWith(fresh);
		const result = await db.repo.saveSessionEdit(original, { ...original, title: 'Corrected' });
		expect(result.status).toBe('saved');
		expect(db.read()).toMatchObject({ title: 'Corrected', calories: fresh.calories, sourceTemplateId: 'routine' });
		expect(db.transaction).toHaveBeenCalledTimes(1);
	});
	it('invalidates health after changing the workout window', async () => {
		const db = repositoryWith(original);
		await db.repo.saveSessionEdit(original, { ...original, endedAt: '2026-09-07T01:40:00Z' });
		expect(db.read()).not.toHaveProperty('calories');
	});
	it('persists cleared title and workout note instead of restoring the original values', async () => {
		const before = { ...original, note: 'Old workout note' };
		const edited: WorkoutSession = { ...before };
		delete edited.title;
		delete edited.note;
		const fresh = { ...before, calories: { kcal: 350, method: 'hr' as const } };
		const db = repositoryWith(fresh);
		const result = await db.repo.saveSessionEdit(before, edited);
		expect(result.status).toBe('saved');
		expect(db.table.put).toHaveBeenCalledTimes(1);
		expect(db.read()).not.toHaveProperty('title');
		expect(db.read()).not.toHaveProperty('note');
		expect(db.read()?.calories).toEqual(fresh.calories);
	});
	it('returns the fresh conflicting cloud edit and performs no write', async () => {
		const fresh = { ...original, note: 'Changed on iPad' };
		const db = repositoryWith(fresh);
		expect(await db.repo.saveSessionEdit(original, { ...original, title: 'Corrected' })).toEqual({ status: 'conflict', session: fresh });
		expect(db.table.put).not.toHaveBeenCalled();
		expect(db.read()).toEqual(fresh);
	});
	it.each([undefined, { ...original, deletedAt: '2026-09-07T03:00:00Z' }])('does not resurrect a missing or deleted workout', async (fresh) => {
		const db = repositoryWith(fresh);
		expect(await db.repo.saveSessionEdit(original, { ...original, title: 'Corrected' })).toEqual({ status: 'missing' });
		expect(db.table.put).not.toHaveBeenCalled();
	});
	it('advances updatedAt even when the current record clock is in the future', async () => {
		const future = { ...original, updatedAt: '2099-01-01T00:00:00.000Z' };
		const db = repositoryWith(future);
		await db.repo.saveSessionEdit(original, { ...original, title: 'Corrected' });
		expect(db.read()?.updatedAt).toBe('2099-01-01T00:00:00.001Z');
	});
	it('does not advance the sync clock or write for an unchanged correction', async () => {
		const db = repositoryWith(original);
		expect(await db.repo.saveSessionEdit(original, original)).toEqual({ status: 'saved', session: original });
		expect(db.table.put).not.toHaveBeenCalled();
	});
	it('preserves the source template and rejects changes to session identity', async () => {
		const db = repositoryWith(original);
		await db.repo.saveSessionEdit(original, { ...original, title: 'Corrected', sourceTemplateId: 'other' });
		expect(db.read()?.sourceTemplateId).toBe('routine');
		const unchanged = repositoryWith(original);
		await expect(unchanged.repo.saveSessionEdit(original, { ...original, id: 'other' })).rejects.toThrow('identity');
		expect(unchanged.table.put).not.toHaveBeenCalled();
	});
});
