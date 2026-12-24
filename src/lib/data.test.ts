// Backup round-trip. The case that matters most is BODY WEIGHT: it is local-only
// health data that never rides iCloud sync, so the JSON backup is its ONLY recovery
// path — and it used to be missing from the file entirely.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { BodyWeightEntry, Exercise, Settings, Template, WorkoutSession } from '$lib/types';
import type { TextFileSaveResult } from '$lib/native';
import { planRestore, restoredSettings, type RestoreFile, type RestoreMode } from '$lib/restore';

const exportMocks = vi.hoisted(() => ({ saveTextFile: vi.fn<(...args: string[]) => Promise<TextFileSaveResult>>() }));
// the in-memory settings store the screens read; a restore must reload it
const storeMocks = vi.hoisted(() => ({ load: vi.fn(async () => {}) }));

// In-memory stand-in for the repository. `restore` follows DexieRepository's own steps
// around the real planRestore; that they are one transaction on real storage is
// e2e/restore.spec.ts's to prove.
const tables = {
	exercises: [] as Exercise[],
	templates: [] as Template[],
	sessions: [] as WorkoutSession[],
	bodyweights: [] as BodyWeightEntry[],
	settings: { defaultRestSec: 90 } as unknown as Settings
};

const fakeRepo = {
	listExercises: async () => [...tables.exercises],
	listTemplates: async () => [...tables.templates],
	listSessions: async () => [...tables.sessions],
	getSettings: async () => tables.settings,
	listBodyWeights: async () => [...tables.bodyweights].sort((a, b) => a.at.localeCompare(b.at)),
	restore: async (file: RestoreFile, mode: RestoreMode) => {
		const plan = planRestore(structuredClone(tables), file, { mode, restamp: tables.settings.cloudSyncEnabled, nowMs: Date.now() });
		if (mode === 'replace') {
			tables.exercises = [];
			tables.templates = [];
			tables.sessions = [];
			if (file.bodyweights !== undefined) tables.bodyweights = [];
		}
		for (const e of plan.exercises) put(tables.exercises, e);
		for (const t of plan.templates) put(tables.templates, t);
		for (const x of plan.sessions) put(tables.sessions, x);
		for (const w of plan.bodyweights) put(tables.bodyweights, w);
		if (plan.settings) tables.settings = plan.settings;
		return plan.result;
	}
};

function put<T extends { id: string }>(arr: T[], rec: T) {
	const i = arr.findIndex((x) => x.id === rec.id);
	if (i < 0) arr.push(rec);
	else arr[i] = rec;
}

vi.mock('$lib/db', () => ({ getRepository: () => fakeRepo }));
vi.mock('$lib/native', () => ({
	saveTextFile: exportMocks.saveTextFile,
	writeAutoBackup: async () => true
}));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: { load: storeMocks.load } }));

const {
	buildBackup,
	parseBackup,
	restoreBackup,
	exportJSON,
	exportCSV,
	replaceBackup,
	fileStamp,
	localDateTime
} = await import('$lib/data');

const bw = (id: string, at: string, kg: number): BodyWeightEntry => ({ id, at, kg });
const session = (id: string): WorkoutSession => ({
	id,
	startedAt: '2026-01-01T08:00:00.000Z',
	endedAt: '2026-01-01T09:00:00.000Z',
	exercises: []
});

beforeEach(() => {
	exportMocks.saveTextFile.mockReset().mockResolvedValue({ status: 'shared' });
	storeMocks.load.mockClear();
	const metadata = new Map([['buffy:lastBackup', '2026-01-01T00:00:00.000Z']]);
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => metadata.get(key) ?? null,
		setItem: (key: string, value: string) => metadata.set(key, value)
	});
	tables.exercises = [];
	tables.templates = [];
	tables.sessions = [];
	tables.bodyweights = [];
	tables.settings = { defaultRestSec: 90 } as unknown as Settings;
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('backup export outcomes', () => {
	it('records the date after a completed native export', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-09-07T10:11:12.123Z'));
		await expect(exportJSON()).resolves.toEqual({ status: 'shared' });
		expect(localStorage.getItem('buffy:lastBackup')).toBe('2026-09-07T10:11:12.123Z');
		// named in DEVICE time, to the second, fixed-width so names sort oldest → newest
		const local = new Date('2026-09-07T10:11:12.123Z');
		const p = (v: number) => String(v).padStart(2, '0');
		const want = `${local.getFullYear()}-${p(local.getMonth() + 1)}-${p(local.getDate())}_${p(local.getHours())}-${p(local.getMinutes())}-${p(local.getSeconds())}`;
		expect(fileStamp(local)).toBe(want);
		expect(exportMocks.saveTextFile.mock.calls[0][0]).toBe(`buffy-backup-${want}.json`);
		// ...and asks for older backups in Files to be pruned
		expect(exportMocks.saveTextFile.mock.calls[0][3]).toEqual({ prunePrefix: 'buffy-backup-', keepCount: 5 });
	});

	it('sends a CSV export to the cache: it is shared, not kept', async () => {
		await exportCSV();
		expect(exportMocks.saveTextFile.mock.calls[0][0]).toMatch(/^buffy-sessions-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.csv$/);
		expect(exportMocks.saveTextFile.mock.calls[0][3]).toEqual({ keep: 'temporary' });
	});

	it('adds the device-time date as the LAST CSV column, leaving the UTC `date` first', async () => {
		tables.exercises = [
			{ id: 'x', name: 'Bench', equipment: 'barbell', primaryMuscles: [], secondaryMuscles: [], trackingType: 'weight_reps', loadType: 'total' } as Exercise
		];
		tables.sessions = [
			{
				...session('s1'),
				startedAt: '2026-03-01T16:30:00.000Z',
				exercises: [{ exerciseId: 'x', groupId: null, sets: [{ index: 0, completed: true, reps: 5, weight: 100 }] }]
			} as WorkoutSession
		];
		await exportCSV();
		const [header, row] = (exportMocks.saveTextFile.mock.calls[0][1] as string).split('\n');
		const cols = header.split(',');
		// every column a spreadsheet already reads keeps its position
		expect(cols.slice(0, 13)).toEqual([
			'date', 'workout', 'exercise', 'equipment', 'set', 'reps', 'weight_kg', 'per_side', 'duration_s', 'rest_s', 'volume_kg', 'gym', 'set_type'
		]);
		expect(cols[cols.length - 1]).toBe('date_local');
		const cells = row.split(',');
		expect(cells).toHaveLength(cols.length);
		expect(cells[0]).toBe('2026-03-01T16:30:00.000Z');
		expect(cells[cells.length - 1]).toBe(localDateTime('2026-03-01T16:30:00.000Z'));
	});

	it('formats the local date as "YYYY-MM-DD HH:MM" in device time', () => {
		const d = new Date(2026, 0, 5, 7, 9, 30); // local 5 Jan 2026, 07:09
		expect(localDateTime(d.toISOString())).toBe('2026-01-05 07:09');
		expect(localDateTime('not a date')).toBe('');
	});

	it.each(['cancelled', 'download-started'] as const)('does not change the last completed export date for %s', async (status) => {
		exportMocks.saveTextFile.mockResolvedValue({ status });
		await expect(exportJSON()).resolves.toEqual({ status });
		expect(localStorage.getItem('buffy:lastBackup')).toBe('2026-01-01T00:00:00.000Z');
	});

	it('propagates export failures without changing the backup date', async () => {
		const error = new Error('Disk full');
		exportMocks.saveTextFile.mockRejectedValue(error);
		await expect(exportJSON()).rejects.toBe(error);
		expect(localStorage.getItem('buffy:lastBackup')).toBe('2026-01-01T00:00:00.000Z');
	});

	it('passes CSV cancellation back to its caller without a backup timestamp', async () => {
		exportMocks.saveTextFile.mockResolvedValue({ status: 'cancelled' });
		await expect(exportCSV()).resolves.toEqual({ status: 'cancelled' });
		expect(localStorage.getItem('buffy:lastBackup')).toBe('2026-01-01T00:00:00.000Z');
	});
});

describe('replaceBackup safety gate', () => {
	async function replacement() {
		const backup = await buildBackup();
		return { ...backup, sessions: [session('replacement')], bodyweights: [] };
	}

	it('exports the original data before replacing anything', async () => {
		tables.sessions = [session('original')];
		tables.bodyweights = [bw('original-weight', '2026-01-01T00:00:00.000Z', 80)];
		exportMocks.saveTextFile.mockImplementation(async (_, content) => {
			expect(JSON.parse(content).sessions[0].id).toBe('original');
			expect(JSON.parse(content).bodyweights[0].id).toBe('original-weight');
			expect(tables.sessions[0].id).toBe('original');
			return { status: 'shared' };
		});
		const result = await replaceBackup(await replacement(), true);
		expect(result.status).toBe('replaced');
		expect(tables.sessions.map((s) => s.id)).toEqual(['replacement']);
		expect(tables.bodyweights).toEqual([]);
	});

	it('leaves all current records intact when the safety export is canceled', async () => {
		tables.sessions = [session('original')];
		tables.bodyweights = [bw('original-weight', '2026-01-01T00:00:00.000Z', 80)];
		const original = structuredClone(tables);
		exportMocks.saveTextFile.mockResolvedValue({ status: 'cancelled' });
		await expect(replaceBackup(await replacement(), true)).resolves.toEqual({ status: 'cancelled' });
		expect(tables).toEqual(original);
		expect(localStorage.getItem('buffy:lastBackup')).toBe('2026-01-01T00:00:00.000Z');
	});

	it('leaves all current records intact when the safety export fails', async () => {
		tables.sessions = [session('original')];
		const original = structuredClone(tables);
		exportMocks.saveTextFile.mockRejectedValue(new Error('Disk full'));
		await expect(replaceBackup(await replacement(), true)).rejects.toThrow('Safety backup failed. Nothing was replaced. Disk full');
		expect(tables).toEqual(original);
	});

	it('waits for explicit confirmation after starting a browser safety download', async () => {
		tables.sessions = [session('original')];
		const original = structuredClone(tables);
		const backup = await replacement();
		exportMocks.saveTextFile.mockResolvedValue({ status: 'download-started' });
		await expect(replaceBackup(backup, true)).resolves.toEqual({ status: 'download-started' });
		expect(tables).toEqual(original);
		// The second action is only offered as "Replace now".
		await expect(replaceBackup(backup, false)).resolves.toMatchObject({ status: 'replaced' });
		expect(tables.sessions.map((s) => s.id)).toEqual(['replacement']);
		expect(exportMocks.saveTextFile).toHaveBeenCalledOnce();
	});

	it('honors an explicit choice to replace without exporting first', async () => {
		tables.sessions = [session('original')];
		await expect(replaceBackup(await replacement(), false)).resolves.toMatchObject({ status: 'replaced' });
		expect(exportMocks.saveTextFile).not.toHaveBeenCalled();
		expect(tables.sessions.map((s) => s.id)).toEqual(['replacement']);
	});
});

describe('a replace that fails', () => {
	it('is reported as failed, with or without the safety export', async () => {
		tables.sessions = [session('original')];
		const backup = await buildBackup();
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const write = vi.spyOn(fakeRepo, 'restore').mockRejectedValue(new Error('QuotaExceededError'));
		for (const exportFirst of [true, false]) {
			await expect(replaceBackup(backup, exportFirst)).resolves.toEqual({ status: 'failed' });
		}
		expect(tables.sessions.map((s) => s.id)).toEqual(['original']);
		write.mockRestore();
		log.mockRestore();
	});
});

describe('a replace restores settings, but not this device’s own switches', () => {
	const device = {
		defaultRestSec: 90,
		autoProgression: true,
		hapticAtRestEnd: true,
		cloudSyncEnabled: false,
		writeToHealth: false,
		readRecoveryFromHealth: true
	} as unknown as Settings;
	const fromFile = {
		defaultRestSec: 150,
		autoProgression: false,
		hapticAtRestEnd: false,
		trackRpe: true,
		maxHr: 188,
		cloudSyncEnabled: true,
		writeToHealth: true,
		readRecoveryFromHealth: false
	} as unknown as Settings;
	const backupWith = (settings: Settings) => ({
		app: 'buffy' as const,
		version: 1 as const,
		exportedAt: 'x',
		exercises: [],
		templates: [],
		sessions: [session('restored')],
		settings
	});

	it('keeps iCloud sync and the Health switches as they are on this device', async () => {
		tables.settings = { ...device };
		await restoreBackup(backupWith(fromFile), 'replace');
		// a backup taken with sync on must not turn it on: the next sync would pull the
		// wiped data straight back
		expect(tables.settings.cloudSyncEnabled).toBe(false);
		expect(tables.settings.writeToHealth).toBe(false);
		expect(tables.settings.readRecoveryFromHealth).toBe(true);
		// everything else is the backup's
		expect(tables.settings).toMatchObject({ defaultRestSec: 150, autoProgression: false, hapticAtRestEnd: false, trackRpe: true, maxHr: 188 });
	});

	it('reloads the in-memory settings store after the replace', async () => {
		tables.settings = { ...device };
		await replaceBackup(backupWith(fromFile), false);
		expect(storeMocks.load).toHaveBeenCalledOnce();
	});

	it('a failed store reload does not turn a finished restore into a failed one', async () => {
		storeMocks.load.mockRejectedValueOnce(new Error('read failed'));
		await expect(replaceBackup(backupWith(fromFile), false)).resolves.toMatchObject({ status: 'replaced' });
		expect(tables.sessions.map((s) => s.id)).toEqual(['restored']);
	});

	it('a merge leaves settings alone', async () => {
		tables.settings = { ...device };
		await restoreBackup(backupWith(fromFile), 'merge');
		expect(tables.settings).toEqual(device);
	});

	it('a backup without a settings object leaves them alone', async () => {
		tables.settings = { ...device };
		await restoreBackup({ ...backupWith(fromFile), settings: undefined as unknown as Settings }, 'replace');
		expect(tables.settings).toEqual(device);
	});

	it('restoredSettings copies exactly the three device switches', () => {
		const next = restoredSettings(fromFile, device);
		expect(next).toEqual({ ...fromFile, cloudSyncEnabled: false, writeToHealth: false, readRecoveryFromHealth: true });
		expect(fromFile.cloudSyncEnabled).toBe(true); // inputs untouched
	});
});

describe('buildBackup', () => {
	it('carries the body-weight series', async () => {
		tables.bodyweights = [bw('b1', '2026-01-01T00:00:00.000Z', 80), bw('b2', '2026-02-01T00:00:00.000Z', 79)];
		const b = await buildBackup();
		expect(b.bodyweights).toEqual(tables.bodyweights);
	});
});

describe('parseBackup', () => {
	const base = { app: 'buffy', version: 1, exportedAt: 'x', exercises: [], templates: [], sessions: [] };

	it('accepts a backup written before bodyweights existed', () => {
		const parsed = parseBackup(JSON.stringify(base));
		expect(parsed.bodyweights).toBeUndefined();
	});

	it('refuses a file with a workout or a template missing its insides', () => {
		const s = { id: 's', startedAt: '2026-01-01T00:00:00.000Z', exercises: [] };
		const t = { id: 't', name: 'Legs', exercises: [], groups: [] };
		const e = { id: 'e', name: 'Row' };
		expect(parseBackup(JSON.stringify({ ...base, sessions: [s], templates: [t], exercises: [e] })).sessions).toHaveLength(1);
		// up to build 17 the editor saved a template without a name: that is not damage
		expect(parseBackup(JSON.stringify({ ...base, templates: [{ ...t, name: '' }] })).templates).toHaveLength(1);
		const damaged = [
			{ sessions: [{ ...s, exercises: undefined }] },
			{ sessions: [{ ...s, startedAt: undefined }] },
			{ templates: [{ ...t, exercises: undefined }] },
			{ templates: [{ ...t, name: undefined }] },
			{ exercises: [{ id: 'e' }] }
		];
		for (const part of damaged) expect(() => parseBackup(JSON.stringify({ ...base, ...part }))).toThrow('damaged');
	});

	it('rejects a bodyweights key that is not an array of records', () => {
		expect(() => parseBackup(JSON.stringify({ ...base, bodyweights: { id: 'b1' } }))).toThrow();
		expect(() => parseBackup(JSON.stringify({ ...base, bodyweights: [{ at: 'x', kg: 80 }] }))).toThrow();
	});
});

describe('restoreBackup: body weight', () => {
	it('round-trips the series through export → import on an empty device', async () => {
		tables.bodyweights = [bw('b1', '2026-01-01T00:00:00.000Z', 80), bw('b2', '2026-02-01T00:00:00.000Z', 79)];
		const file = JSON.parse(JSON.stringify(await buildBackup()));
		tables.bodyweights = []; // as if reinstalled

		const res = await restoreBackup(parseBackup(JSON.stringify(file)), 'merge');

		expect(res.bodyweights).toBe(2);
		expect(await fakeRepo.listBodyWeights()).toEqual([
			bw('b1', '2026-01-01T00:00:00.000Z', 80),
			bw('b2', '2026-02-01T00:00:00.000Z', 79)
		]);
	});

	it('merge keeps entries the device already has and adds only the missing ones', async () => {
		tables.bodyweights = [bw('b1', '2026-01-01T00:00:00.000Z', 80)];
		const backup = {
			app: 'buffy' as const,
			version: 1 as const,
			exportedAt: 'x',
			exercises: [],
			templates: [],
			sessions: [],
			settings: tables.settings,
			bodyweights: [bw('b1', '2026-01-01T00:00:00.000Z', 999), bw('b2', '2026-02-01T00:00:00.000Z', 79)]
		};

		const res = await restoreBackup(backup, 'merge');

		expect(res.bodyweights).toBe(1);
		// the local reading wins — merge never overwrites what's already here
		expect((await fakeRepo.listBodyWeights()).map((e) => e.kg)).toEqual([80, 79]);
	});

	it('replace empties the series first', async () => {
		tables.bodyweights = [bw('old1', '2025-01-01T00:00:00.000Z', 95), bw('old2', '2025-02-01T00:00:00.000Z', 94)];
		const backup = {
			app: 'buffy' as const,
			version: 1 as const,
			exportedAt: 'x',
			exercises: [],
			templates: [],
			sessions: [],
			settings: tables.settings,
			bodyweights: [bw('b1', '2026-01-01T00:00:00.000Z', 80)]
		};

		const res = await restoreBackup(backup, 'replace');

		expect(res.bodyweights).toBe(1);
		expect(await fakeRepo.listBodyWeights()).toEqual([bw('b1', '2026-01-01T00:00:00.000Z', 80)]);
	});

	it('leaves the series alone when restoring a backup file that predates the field', async () => {
		const oldFile = JSON.stringify({
			app: 'buffy',
			version: 1,
			exportedAt: 'x',
			exercises: [],
			templates: [],
			sessions: [session('s1')]
		});

		for (const mode of ['merge', 'replace'] as const) {
			tables.bodyweights = [bw('b1', '2026-01-01T00:00:00.000Z', 80)];
			const res = await restoreBackup(parseBackup(oldFile), mode);
			expect(res.bodyweights).toBe(0);
			// an absent key must never be read as "you have no body weight"
			expect(await fakeRepo.listBodyWeights()).toHaveLength(1);
		}
	});
});
