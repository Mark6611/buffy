import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTO_FAILED_KEY, QUIET_MS, createAutoBackup, listAutoFiles, type AutoBackupParts } from './autoBackup';
import type { AutoFile } from './backupFiles';

/** A phone: its files, its memory, its clock. */
function phone() {
	const files = new Map<string, { text: string; mtime?: number }>();
	const memory = new Map<string, string>();
	const state = { workouts: 1, now: new Date(2026, 11, 24, 9, 0), hidden: false, seen: [] as AutoFile[], failures: 0, builds: 0 };
	const parts: AutoBackupParts = {
		build: vi.fn(async () => {
			state.builds++;
			return { workouts: state.workouts, content: `log of ${state.workouts}` };
		}),
		list: vi.fn(async () => [...files].map(([name, f]) => ({ name, type: 'file', mtime: f.mtime }))),
		read: vi.fn(async (name) => files.get(name)!.text),
		write: vi.fn(async (name, text) => void files.set(name, { text })),
		rename: vi.fn(async (from, to) => {
			files.set(to, files.get(from)!);
			files.delete(from);
		}),
		remove: vi.fn(async (name) => void files.delete(name)),
		memory: {
			getItem: (k) => memory.get(k) ?? null,
			setItem: (k, v) => void memory.set(k, v),
			removeItem: (k) => void memory.delete(k)
		},
		now: () => state.now,
		hidden: () => state.hidden,
		seen: (f) => void (state.seen = f),
		failed: () => void state.failures++
	};
	return { files, memory, state, parts, names: () => [...files.keys()].sort() };
}
const day = (d: number, n: number) => `buffy-auto-2026-12-${d}-${n}-workouts.json`;
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('when the automatic backup is made', () => {
	it('once, a few seconds after the last of several changes', async () => {
		const p = phone();
		const auto = createAutoBackup(p.parts);
		for (let i = 0; i < 5; i++) {
			auto.due();
			await vi.advanceTimersByTimeAsync(QUIET_MS - 1000);
		}
		expect(p.state.builds).toBe(0);
		await vi.advanceTimersByTimeAsync(1000);
		expect(p.state.builds).toBe(1);
		expect(p.names()).toEqual([day(24, 1)]);
		expect(p.state.seen.map((f) => f.name)).toEqual([day(24, 1)]);
	});

	it('at once when the app is left with a change waiting, and not otherwise', async () => {
		const p = phone();
		const auto = createAutoBackup(p.parts);
		auto.leaving();
		await settle();
		expect(p.state.builds).toBe(0);
		auto.due();
		auto.leaving();
		await settle();
		expect(p.names()).toEqual([day(24, 1)]);
		await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
		expect(p.state.builds).toBe(1); // the timer it overtook does not make a second
	});

	it('at once for a change that lands out of sight, where iOS stops timers', async () => {
		const p = phone();
		p.state.hidden = true;
		createAutoBackup(p.parts).due();
		await settle();
		expect(p.names()).toEqual([day(24, 1)]);
	});

	it('again for a change that lands while one is being made', async () => {
		const p = phone();
		const auto = createAutoBackup(p.parts);
		vi.mocked(p.parts.write).mockImplementationOnce(async (name, text) => {
			p.state.workouts = 2;
			auto.due();
			p.files.set(name, { text });
		});
		auto.due();
		auto.leaving();
		await settle();
		expect(p.names()).toEqual([day(24, 2)]);
		expect(p.files.get(day(24, 2))!.text).toBe('log of 2');
	});

	it('on the first opening of a day, and only that one', async () => {
		const p = phone();
		const auto = createAutoBackup(p.parts);
		await auto.arriving();
		await auto.arriving();
		expect(p.state.builds).toBe(1);
		p.state.now = new Date(2026, 11, 25, 7, 0);
		await auto.arriving();
		expect(p.names()).toEqual([day(24, 1), day(25, 1)]);
	});

	it('on the next opening when iOS stopped the last one', async () => {
		const p = phone();
		p.files.set(day(24, 1), { text: 'this morning' });
		vi.mocked(p.parts.write).mockImplementationOnce(() => new Promise(() => {})); // never comes back
		const killed = createAutoBackup(p.parts);
		killed.due();
		killed.leaving();
		await settle();
		p.state.workouts = 2;
		await createAutoBackup(p.parts).arriving(); // a new launch, the same phone
		expect(p.names()).toEqual([day(24, 2)]);
	});

	it('not by a launch out of sight', async () => {
		const p = phone();
		p.state.hidden = true;
		await createAutoBackup(p.parts).arriving();
		expect(p.state.builds).toBe(0);
	});
});

describe('when it fails', () => {
	beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
	afterEach(() => void vi.mocked(console.error).mockRestore());

	it('says so, leaves the old copies, and is made again on the next opening', async () => {
		const p = phone();
		p.files.set(day(23, 1), { text: 'yesterday' });
		const auto = createAutoBackup(p.parts);
		vi.mocked(p.parts.write).mockRejectedValueOnce(new Error('disk full'));
		await auto.arriving();
		expect(p.memory.get(AUTO_FAILED_KEY)).toBe(p.state.now.toISOString());
		expect(p.state.failures).toBe(1);
		expect(p.names()).toEqual([day(23, 1)]);
		await auto.arriving();
		expect(p.memory.has(AUTO_FAILED_KEY)).toBe(false);
		expect(p.names()).toEqual([day(23, 1), day(24, 1)]);
	});

	it('a log that cannot be read is a failure, not an empty backup', async () => {
		const p = phone();
		vi.mocked(p.parts.build).mockRejectedValueOnce(new Error('blocked'));
		await createAutoBackup(p.parts).arriving();
		expect(p.parts.write).not.toHaveBeenCalled();
		expect(p.state.failures).toBe(1);
	});

	it('an old copy that will not go is not a failed backup', async () => {
		const p = phone();
		p.files.set(day(24, 1), { text: 'this morning' });
		p.state.workouts = 2;
		vi.mocked(p.parts.remove).mockRejectedValue(new Error('gone already'));
		const auto = createAutoBackup(p.parts);
		auto.due();
		auto.leaving();
		await settle();
		expect(p.files.has(day(24, 2))).toBe(true);
		expect(p.memory.has(AUTO_FAILED_KEY)).toBe(false);
	});
});

describe('the single file of builds up to 32', () => {
	const OLD = 'buffy-auto-backup.json';
	const old = (sessions: number) => ({ text: JSON.stringify({ sessions: Array.from({ length: sessions }, () => ({})) }), mtime: new Date(2026, 11, 20, 18, 0).getTime() });

	it('joins the others under its day and count, once', async () => {
		const p = phone();
		p.files.set(OLD, old(214));
		const both = await Promise.all([listAutoFiles(p.parts), listAutoFiles(p.parts)]); // Home and the launch check
		for (const files of both) expect(files.map((f) => f.name)).toEqual([day(20, 214)]);
		expect(p.parts.rename).toHaveBeenCalledOnce();
		expect(p.names()).toEqual([day(20, 214)]);
	});

	it('is not replaced by an empty log', async () => {
		const p = phone();
		p.files.set(OLD, old(214));
		p.state.workouts = 0;
		await createAutoBackup(p.parts).arriving();
		expect(p.names()).toEqual([day(20, 214)]);
	});

	it('is left alone when it cannot be read', async () => {
		const p = phone();
		p.files.set(OLD, { text: '{"sessions":[' });
		expect(await listAutoFiles(p.parts)).toEqual([]);
		expect(p.names()).toEqual([OLD]);
	});
});
