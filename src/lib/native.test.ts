import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nativeMocks = vi.hoisted(() => ({
	native: true,
	writeFile: vi.fn(),
	readdir: vi.fn(),
	deleteFile: vi.fn(),
	rename: vi.fn(),
	share: vi.fn()
}));

vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => nativeMocks.native },
	registerPlugin: () => ({})
}));
vi.mock('@capacitor/filesystem', () => ({
	Filesystem: { writeFile: nativeMocks.writeFile, readdir: nativeMocks.readdir, deleteFile: nativeMocks.deleteFile, rename: nativeMocks.rename },
	Directory: { Documents: 'DOCUMENTS', Cache: 'CACHE' },
	Encoding: { UTF8: 'utf8' }
}));
vi.mock('@capacitor/share', () => ({ Share: { share: nativeMocks.share } }));

beforeEach(() => {
	vi.resetModules();
	nativeMocks.native = true;
	nativeMocks.writeFile.mockReset().mockResolvedValue({ uri: 'file:///Documents/backup.json' });
	nativeMocks.share.mockReset().mockResolvedValue({ activityType: '' });
	nativeMocks.readdir.mockReset().mockResolvedValue({ files: [] });
	nativeMocks.deleteFile.mockReset().mockResolvedValue(undefined);
	nativeMocks.rename.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('saveTextFile', () => {
	it('keeps a durable Files copy and accepts a successful share with an empty activityType', async () => {
		const { saveTextFile } = await import('$lib/native');
		await expect(saveTextFile('backup.json', '{"safe":true}', 'application/json')).resolves.toEqual({ status: 'shared' });
		expect(nativeMocks.writeFile).toHaveBeenCalledWith({
			path: 'backup.json', data: '{"safe":true}', directory: 'DOCUMENTS', encoding: 'utf8'
		});
		expect(nativeMocks.share).toHaveBeenCalledWith(expect.objectContaining({ files: ['file:///Documents/backup.json'] }));
	});

	it.each([new Error('Share canceled'), { message: 'Share canceled' }])('reports Capacitor cancellation without success', async (error) => {
		nativeMocks.share.mockRejectedValue(error);
		const { saveTextFile } = await import('$lib/native');
		await expect(saveTextFile('backup.json', '{}', 'application/json')).resolves.toEqual({ status: 'cancelled' });
	});

	it('propagates a real share failure', async () => {
		const error = new Error('Error sharing item');
		nativeMocks.share.mockRejectedValue(error);
		const { saveTextFile } = await import('$lib/native');
		await expect(saveTextFile('backup.json', '{}', 'application/json')).rejects.toBe(error);
	});

	it('does not open sharing when writing the durable copy fails', async () => {
		const error = new Error('Disk full');
		nativeMocks.writeFile.mockRejectedValue(error);
		const { saveTextFile } = await import('$lib/native');
		await expect(saveTextFile('backup.json', '{}', 'application/json')).rejects.toBe(error);
		expect(nativeMocks.share).not.toHaveBeenCalled();
	});

	it('reports a browser download start without claiming a completed save', async () => {
		nativeMocks.native = false;
		const link = { href: '', download: '', click: vi.fn() };
		vi.stubGlobal('document', { createElement: vi.fn(() => link) });
		vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:backup');
		vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		const { saveTextFile } = await import('$lib/native');
		await expect(saveTextFile('backup.json', '{}', 'application/json')).resolves.toEqual({ status: 'download-started' });
		expect(link.download).toBe('backup.json');
		expect(link.click).toHaveBeenCalledOnce();
		expect(nativeMocks.writeFile).not.toHaveBeenCalled();
	});
});

describe('durable backups do not pile up in Files', () => {
	const file = (name: string, mtime: number, type = 'file') => ({ name, mtime, type });
	const listing = [
		file('buffy-backup-2026-11-01_08-00-00.json', 1),
		file('buffy-backup-2026-11-02_08-00-00.json', 2),
		file('buffy-backup-2026-11-03_08-00-00.json', 3),
		file('buffy-backup-2026-11-04_08-00-00.json', 4),
		file('buffy-auto-backup.json', 99), // the automatic backup is a different file family
		file('buffy-backup-old', 0, 'directory'),
		file('holiday.jpg', 5)
	];

	it('keeps the newest N of its own family and never the file just written', async () => {
		const { filesToPrune } = await import('$lib/native');
		const written = 'buffy-backup-2026-11-04_08-00-00.json';
		expect(filesToPrune(listing, 'buffy-backup-', 2, written)).toEqual([
			'buffy-backup-2026-11-02_08-00-00.json',
			'buffy-backup-2026-11-01_08-00-00.json'
		]);
		expect(filesToPrune(listing, 'buffy-backup-', 5, written)).toEqual([]);
		// a wrong clock made the new file look oldest: it is still the one kept
		const skewed = 'buffy-backup-2026-11-01_08-00-00.json';
		expect(filesToPrune(listing, 'buffy-backup-', 1, skewed)).not.toContain(skewed);
		expect(filesToPrune(listing, 'buffy-backup-', 1, skewed)).toHaveLength(3);
		// same mtime → the timestamped name decides
		const tied = [file('buffy-backup-b.json', 7), file('buffy-backup-a.json', 7), file('buffy-backup-c.json', 7)];
		expect(filesToPrune(tied, 'buffy-backup-', 2, 'buffy-backup-c.json')).toEqual(['buffy-backup-a.json']);
	});

	it('prunes after writing and before sharing, only when asked to', async () => {
		nativeMocks.readdir.mockResolvedValue({ files: listing });
		const { saveTextFile } = await import('$lib/native');
		await saveTextFile('buffy-backup-2026-11-04_08-00-00.json', '{}', 'application/json', { prunePrefix: 'buffy-backup-', keepCount: 3 });
		expect(nativeMocks.deleteFile.mock.calls.map((c) => c[0])).toEqual([{ path: 'buffy-backup-2026-11-01_08-00-00.json', directory: 'DOCUMENTS' }]);
		expect(nativeMocks.share).toHaveBeenCalledOnce();
		nativeMocks.deleteFile.mockClear();
		nativeMocks.readdir.mockClear();
		await saveTextFile('anything.json', '{}', 'application/json');
		expect(nativeMocks.readdir).not.toHaveBeenCalled();
		expect(nativeMocks.deleteFile).not.toHaveBeenCalled();
	});

	it('still exports when the housekeeping fails', async () => {
		nativeMocks.readdir.mockRejectedValue(new Error('not permitted'));
		const { saveTextFile } = await import('$lib/native');
		await expect(saveTextFile('buffy-backup-x.json', '{}', 'application/json', { prunePrefix: 'buffy-backup-' })).resolves.toEqual({ status: 'shared' });
	});

	it('writes a temporary file to the cache and prunes nothing', async () => {
		const { saveTextFile } = await import('$lib/native');
		await saveTextFile('buffy-sessions-x.csv', 'a,b', 'text/csv', { keep: 'temporary', prunePrefix: 'buffy-' });
		expect(nativeMocks.writeFile).toHaveBeenCalledWith(expect.objectContaining({ directory: 'CACHE' }));
		expect(nativeMocks.readdir).not.toHaveBeenCalled();
	});
});

describe('parseLiveEvents', () => {
	it('keeps well-formed events, oldest first, and drops anything else', async () => {
		const { parseLiveEvents } = await import('$lib/native');
		const events = parseLiveEvents([
			{ type: 'skipRest', sessionId: 's', atMs: 300 },
			{ type: 'done', sessionId: 's', ex: 0, set: 1, atMs: 100 },
			{ type: 'addRest', sessionId: 's', endTimeMs: 900, atMs: 200 },
			{ type: 'done', sessionId: 's', ex: -1, set: 0, atMs: 150 }, // no such row
			{ type: 'done', sessionId: 's', ex: 0.5, set: 0, atMs: 150 },
			{ type: 'done', sessionId: 's', set: 0, atMs: 150 },
			{ type: 'addRest', sessionId: 's', atMs: 150 }, // no end time
			{ type: 'done', ex: 0, set: 0, atMs: 150 }, // no session
			{ type: 'done', sessionId: 's', ex: 0, set: 0, atMs: 'soon' },
			{ type: 'launch', sessionId: 's', atMs: 150 },
			null
		]);
		expect(events).toEqual([
			{ type: 'done', sessionId: 's', ex: 0, set: 1, atMs: 100 },
			{ type: 'addRest', sessionId: 's', endTimeMs: 900, atMs: 200 },
			{ type: 'skipRest', sessionId: 's', atMs: 300 }
		]);
		expect(parseLiveEvents(undefined)).toEqual([]);
		expect(parseLiveEvents('nope')).toEqual([]);
	});

	it('keeps the exercise a Done was tapped for, and only a real one', async () => {
		const { parseLiveEvents } = await import('$lib/native');
		expect(
			parseLiveEvents([
				{ type: 'done', sessionId: 's', ex: 0, set: 0, exerciseId: 'press', atMs: 1 },
				{ type: 'done', sessionId: 's', ex: 0, set: 1, exerciseId: '', atMs: 2 },
				{ type: 'done', sessionId: 's', ex: 0, set: 2, exerciseId: 7, atMs: 3 }
			])
		).toEqual([
			{ type: 'done', sessionId: 's', ex: 0, set: 0, exerciseId: 'press', atMs: 1 },
			{ type: 'done', sessionId: 's', ex: 0, set: 1, atMs: 2 },
			{ type: 'done', sessionId: 's', ex: 0, set: 2, atMs: 3 }
		]);
	});
});

describe('writeDocument', () => {
	it('writes aside and moves the whole file into Documents', async () => {
		const { writeDocument } = await import('$lib/native');
		await writeDocument('buffy-auto-2026-12-24-3-workouts.json', '{}');
		expect(nativeMocks.writeFile).toHaveBeenCalledWith({ path: 'buffy-writing.tmp', data: '{}', directory: 'CACHE', encoding: 'utf8' });
		// toDirectory must be named: without it the file stays in the cache, which iOS empties
		expect(nativeMocks.rename).toHaveBeenCalledWith({ from: 'buffy-writing.tmp', to: 'buffy-auto-2026-12-24-3-workouts.json', directory: 'CACHE', toDirectory: 'DOCUMENTS' });
	});

	it('leaves Documents alone when the writing fails, and says so', async () => {
		nativeMocks.writeFile.mockRejectedValue(new Error('Disk full'));
		const { writeDocument } = await import('$lib/native');
		await expect(writeDocument('a.json', '{}')).rejects.toThrow('Disk full');
		expect(nativeMocks.rename).not.toHaveBeenCalled();
	});
});
