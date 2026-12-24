import { beforeEach, describe, expect, it, vi } from 'vitest';

// What a sync does when iCloud does not answer. A read that failed looks exactly like an
// empty iCloud, and the answer to an empty iCloud is to send everything: over whatever newer
// copies the failure was hiding. So a type whose read failed is not sent, through the real
// native.ts (which must pass the failure on) as well as cloudSync.ts (which must stop).

const cloud = vi.hoisted(() => ({
	pull: vi.fn(),
	push: vi.fn(),
	applied: [] as string[],
	local: { updatedAt: '2026-12-01T10:00:00.000Z' }
}));
vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => true },
	registerPlugin: (name: string) => (name === 'CloudSync' ? { isAvailable: async () => ({ available: true }), pull: cloud.pull, push: cloud.push } : {})
}));
vi.mock('$lib/db', () => ({
	getRepository: () => ({
		listExercisesForSync: async () => [{ id: 'e', ...cloud.local }],
		listTemplatesForSync: async () => [{ id: 't', ...cloud.local }],
		listSessionsForSync: async () => [{ id: 's', ...cloud.local }],
		applySyncedExercise: async (r: { id: string }) => void cloud.applied.push(r.id),
		applySyncedTemplate: async (r: { id: string }) => void cloud.applied.push(r.id),
		applySyncedSession: async (r: { id: string }) => void cloud.applied.push(r.id)
	})
}));

import { LAST_CLOUD_SYNC_KEY, runCloudSync } from '$lib/cloudSync';

const EMPTY = { recordsJson: '[]' };
const sent = () => cloud.push.mock.calls.map(([o]) => o.type);
let memory: Map<string, string>;

beforeEach(() => {
	memory = new Map();
	vi.stubGlobal('localStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v) });
	cloud.pull.mockReset().mockResolvedValue(EMPTY);
	cloud.push.mockReset().mockResolvedValue(undefined);
	cloud.applied = [];
});

describe('a sync', () => {
	it('sends what an empty iCloud lacks, and remembers when', async () => {
		await expect(runCloudSync()).resolves.toMatchObject({ ok: true, pushed: 3 });
		expect(sent()).toEqual(['Exercise', 'Template', 'WorkoutSession']);
		expect(memory.has(LAST_CLOUD_SYNC_KEY)).toBe(true);
	});

	it.each([
		['the read fails', () => Promise.reject(new Error('CKError 3: network unavailable'))],
		['the answer is not what it should be', () => Promise.resolve({ recordsJson: '<html>' })]
	])('sends nothing of a kind when %s, still does the others, and is not a successful one', async (_, answer) => {
		cloud.pull.mockImplementation(({ type }: { type: string }) => (type === 'Template' ? answer() : Promise.resolve(EMPTY)));
		await expect(runCloudSync()).resolves.toMatchObject({ ok: false, pushed: 2 });
		expect(sent()).toEqual(['Exercise', 'WorkoutSession']);
		expect(cloud.applied).toEqual([]);
		expect(memory.has(LAST_CLOUD_SYNC_KEY)).toBe(false);
	});
});
