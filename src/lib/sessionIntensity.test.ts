import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HrSample } from '$lib/intensity';
import type { WorkoutSession } from '$lib/types';

const h = vi.hoisted(() => ({
	stored: undefined as WorkoutSession | undefined,
	patchSessionHealth: vi.fn(async (_id: string, patch: (fresh: WorkoutSession) => WorkoutSession | null) => {
		if (!h.stored || h.stored.deletedAt) return null;
		const updated = patch(h.stored);
		if (updated) h.stored = updated;
		return updated;
	}),
	readWorkoutHeartRate: vi.fn<(...args: number[]) => Promise<HrSample[]>>(),
	readLatestBodyWeightKg: vi.fn(async () => 75),
	settings: { load: vi.fn(async () => {}), current: { readRecoveryFromHealth: true, bodyWeightKg: 75, maxHr: 190 } },
	recovery: { refresh: vi.fn(async () => {}), signals: { restingHr: 60 } },
	whoop: { connected: false, workoutFor: vi.fn() }
}));

vi.mock('$lib/db', () => ({ getRepository: () => ({ patchSessionHealth: h.patchSessionHealth }) }));
vi.mock('$lib/native', () => ({
	isNative: true,
	readWorkoutHeartRate: h.readWorkoutHeartRate,
	readLatestBodyWeightKg: h.readLatestBodyWeightKg
}));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: h.settings }));
vi.mock('$lib/stores/recovery.svelte', () => ({ recovery: h.recovery }));
vi.mock('$lib/stores/whoop.svelte', () => ({ whoop: h.whoop }));

import { captureSessionIntensity } from '$lib/sessionIntensity';

const base = (o: Partial<WorkoutSession> = {}): WorkoutSession => ({
	id: 's1',
	startedAt: '2026-07-04T10:00:00Z',
	endedAt: '2026-07-04T11:00:00Z',
	title: 'Push day',
	exercises: [{ exerciseId: 'bench', sets: [{ index: 0, completed: true, reps: 8, weight: 60 }] }],
	updatedAt: '2026-07-04T11:00:00Z',
	...o
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => { resolve = res; });
	return { promise, resolve };
}

beforeEach(() => {
	vi.clearAllMocks();
	h.stored = base();
	h.readWorkoutHeartRate.mockReset().mockResolvedValue([{ bpm: 120 }]);
	h.whoop.connected = false;
	h.whoop.workoutFor.mockReset().mockResolvedValue(null);
});

describe('captureSessionIntensity when finished sessions are edited', () => {
	it('coalesces overlapping captures of the same session window', async () => {
		const first = captureSessionIntensity(base());
		const second = captureSessionIntensity(base());
		expect(second).toBe(first);
		const saved = await first;
		expect(h.readWorkoutHeartRate).toHaveBeenCalledTimes(1);
		expect(h.patchSessionHealth).toHaveBeenCalledTimes(1);
		expect(saved?.intensity?.avgHr).toBe(120);
		expect(saved?.calories?.method).toBe('met');
	});

	it('starts the corrected window immediately and keeps it single-flight when the old capture finishes', async () => {
		const oldHr = deferred<HrSample[]>();
		const newHr = deferred<HrSample[]>();
		h.readWorkoutHeartRate.mockImplementationOnce(() => oldHr.promise).mockImplementationOnce(() => newHr.promise);
		const oldCapture = captureSessionIntensity(base());
		await Promise.resolve();
		const edited = base({ endedAt: '2026-07-04T10:30:00Z', updatedAt: '2026-07-04T12:00:00Z' });
		h.stored = edited;
		const newCapture = captureSessionIntensity(edited);
		expect(newCapture).not.toBe(oldCapture);
		await Promise.resolve();
		expect(h.readWorkoutHeartRate).toHaveBeenNthCalledWith(2, Date.parse(edited.startedAt), Date.parse(edited.endedAt!));

		oldHr.resolve([{ bpm: 100 }]);
		expect(await oldCapture).toBeNull();
		expect(h.stored).toEqual(edited);
		// Completing the old request must not remove the new window's map entry.
		expect(captureSessionIntensity(edited)).toBe(newCapture);
		newHr.resolve([{ bpm: 150 }]);
		const saved = await newCapture;
		expect(saved?.intensity?.avgHr).toBe(150);
		expect(saved?.calories).toEqual({ kcal: 188, method: 'met' });
		expect(saved?.updatedAt).toBe(edited.updatedAt);
	});

	it('does not overwrite revised-window health when the older capture finishes last', async () => {
		const oldHr = deferred<HrSample[]>();
		h.readWorkoutHeartRate.mockImplementationOnce(() => oldHr.promise).mockResolvedValue([{ bpm: 150 }]);
		const oldCapture = captureSessionIntensity(base());
		await Promise.resolve();
		h.stored = base({ startedAt: '2026-07-04T10:30:00Z', note: 'corrected start' });
		const saved = await captureSessionIntensity(h.stored);
		expect(saved?.intensity?.avgHr).toBe(150);
		oldHr.resolve([{ bpm: 100 }]);
		expect(await oldCapture).toBeNull();
		expect(h.stored).toEqual(saved);
		expect(h.stored?.note).toBe('corrected start');
	});

	it.each([
		{ startedAt: '2026-07-04T10:15:00Z' },
		{ endedAt: '2026-07-04T10:45:00Z' },
		{ startedAt: '2026-07-05T10:00:00Z', endedAt: '2026-07-05T11:00:00Z' }
	])('discards all health from an in-flight capture after a time correction: %j', async (times) => {
		const pending = deferred<HrSample[]>();
		h.readWorkoutHeartRate.mockReturnValueOnce(pending.promise);
		h.whoop.connected = true;
		h.whoop.workoutFor.mockResolvedValue({
			start: base().startedAt, end: base().endedAt, strain: 12, avgHr: 120, maxHr: 150, kilojoule: 1800
		});
		const oldCapture = captureSessionIntensity(base());
		await Promise.resolve();
		const edited = base(times);
		h.stored = edited;
		pending.resolve([{ bpm: 120 }]);
		expect(await oldCapture).toBeNull();
		expect(h.stored).toEqual(edited);
		expect(h.stored?.intensity).toBeUndefined();
		expect(h.stored?.whoop).toBeUndefined();
		expect(h.stored?.calories).toBeUndefined();
	});

	it('captures the original interval even if the supplied object is mutated before native reads', async () => {
		const input = base();
		h.stored = input;
		const originalEnd = input.endedAt!;
		const capture = captureSessionIntensity(input);
		input.endedAt = '2026-07-04T10:30:00Z';
		expect(await capture).toBeNull();
		expect(h.readWorkoutHeartRate).toHaveBeenCalledWith(Date.parse(input.startedAt), Date.parse(originalEnd));
		expect(h.stored.intensity).toBeUndefined();
	});

	it('preserves concurrent log edits and their sync timestamp within the same window', async () => {
		const pending = deferred<HrSample[]>();
		h.readWorkoutHeartRate.mockReturnValueOnce(pending.promise);
		const capture = captureSessionIntensity(base());
		const edited = base({
			title: 'Corrected push day', note: 'edited during capture', updatedAt: '2026-07-04T12:00:00Z',
			exercises: [{ exerciseId: 'bench', sets: [{ index: 0, completed: true, reps: 6, weight: 65 }] }]
		});
		h.stored = edited;
		pending.resolve([{ bpm: 120 }]);
		const saved = await capture;
		expect(saved?.title).toBe(edited.title);
		expect(saved?.note).toBe(edited.note);
		expect(saved?.exercises).toEqual(edited.exercises);
		expect(saved?.updatedAt).toBe(edited.updatedAt);
		expect(saved?.intensity).toBeDefined();
	});

	it('allows retry after a failed capture', async () => {
		h.readWorkoutHeartRate.mockRejectedValueOnce(new Error('Health unavailable'));
		expect(await captureSessionIntensity(base())).toBeNull();
		expect((await captureSessionIntensity(base()))?.intensity?.avgHr).toBe(120);
		expect(h.readWorkoutHeartRate).toHaveBeenCalledTimes(2);
	});
});
