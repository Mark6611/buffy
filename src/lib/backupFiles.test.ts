import { describe, expect, it } from 'vitest';
import { autoBackupPlan, autoFileInline, autoFileLabel, autoFileName, autoFiles, backupStatus, backupToOffer, type AutoFile } from './backupFiles';

const at = (day: string, workouts: number): AutoFile => ({ name: autoFileName(day, workouts), day, workouts });
const dec = (d: number, workouts: number) => at(`2026-12-${String(d).padStart(2, '0')}`, workouts);
/** The folder after a backup, as the names in it. */
function after(files: AutoFile[], day: number, workouts: number): AutoFile[] {
	const { write, remove } = autoBackupPlan(files, dec(day, 0).day, workouts);
	const left = files.filter((f) => !remove.includes(f.name) && f.name !== write);
	return autoFiles([...left, ...(write ? [{ name: write }] : [])]);
}
const names = (files: AutoFile[]) => files.map((f) => `${Number(f.day.slice(8))}:${f.workouts}`);

describe('which automatic backups are kept', () => {
	it('one a day for a week', () => {
		let files: AutoFile[] = [];
		for (let day = 1; day <= 30; day++) files = after(files, day, 200 + Math.floor(day / 2));
		expect(names(files)).toEqual(['30:215', '29:214', '28:214', '27:213', '26:213', '25:212', '24:212']);
	});

	it('one for the day, however often it is made', () => {
		let files = after([], 1, 10);
		for (const n of [10, 11, 11, 12]) files = after(files, 1, n);
		expect(names(files)).toEqual(['1:12']);
	});

	it('an empty log never replaces a full one', () => {
		const files = [dec(3, 214), dec(2, 213)];
		expect(autoBackupPlan(files, '2026-12-03', 0)).toEqual({ write: null, remove: [] });
		expect(autoBackupPlan(files, '2026-12-09', 0)).toEqual({ write: null, remove: [] });
		// …but templates made before the first workout are worth a file
		expect(names(after([], 1, 0))).toEqual(['1:0']);
	});

	it('restoring an older backup, or deleting a workout, leaves today’s fuller file beside the new one', () => {
		const files = [dec(8, 214), dec(7, 213)];
		expect(names(after(files, 8, 210))).toEqual(['8:214', '8:210', '7:213']);
		expect(names(after(files, 8, 213))).toEqual(['8:214', '8:213', '7:213']);
		// one more file at most, however many are deleted one at a time
		let few = files;
		for (let n = 213; n > 190; n--) few = after(few, 8, n);
		expect(names(few)).toEqual(['8:214', '8:191', '7:213']);
	});

	it('a log that was lost and begun again never pushes the old one out', () => {
		let files = [dec(3, 214), dec(2, 213), dec(1, 213)];
		for (let day = 4; day <= 30; day++) files = after(files, day, day - 3);
		expect(files.length).toBe(8);
		expect(names(files)).toContain('3:214');
		// …until it has grown back to half
		files = after(files, 31, 107);
		expect(names(files)).not.toContain('3:214');
		expect(files.length).toBe(7);
	});

	it('nor does it when the new log shrinks, or is lost a second time', () => {
		let files = [dec(3, 214)];
		for (const [day, n] of [[4, 1], [5, 1], [6, 1], [7, 2], [8, 2], [9, 3], [10, 3]]) files = after(files, day, n);
		expect(names(files)).toContain('3:214');
		expect(names(after(after(files, 11, 0), 11, 1))).toContain('3:214');
		expect(names(after(after(files, 10, 2), 10, 1))).toContain('3:214');
	});

	it('a folder full of old full files (put there by hand) comes down to the newest of them', () => {
		const week = [16, 15, 14, 13, 12, 11].map((day) => dec(day, 2));
		const old = [dec(8, 214), dec(7, 213), dec(6, 212), dec(5, 211)];
		expect(names(after([...week, ...old], 17, 3))).toEqual(['17:3', ...week.map((f) => names([f])[0]), '8:214']);
	});

	it('two logs lost one after the other are both kept, and nothing else', () => {
		// 214 workouts lost, begun again and grown to 90, lost again, begun again
		let files = [dec(1, 213), dec(2, 214), dec(9, 88), dec(10, 89), dec(11, 90)];
		for (let day = 12; day <= 24; day++) files = after(files, day, day - 11);
		expect(names(files)).toEqual(['24:13', '23:12', '22:11', '21:10', '20:9', '19:8', '18:7', '11:90', '2:214']);
	});

	it('leaves everything else in the folder alone', () => {
		const found = autoFiles([
			{ name: 'buffy-backup-2026-12-01_10-00-00.json' },
			{ name: 'buffy-auto-2026-12-01-5-workouts.json' },
			{ name: 'buffy-auto-2026-12-01-5-workouts.json.icloud' },
			{ name: 'buffy-auto-backup.json' },
			{ name: 'buffy-auto-2026-12-02-5-workouts.json', type: 'directory' }
		]);
		expect(names(found)).toEqual(['1:5']);
	});
});

describe('the offer of a backup when the log is empty', () => {
	const files = [dec(5, 0), dec(4, 3), dec(3, 214)];
	it('is the newest with workouts in it', () => {
		expect(backupToOffer(files, 0, null)).toEqual(dec(4, 3));
	});
	it('is not made with a workout in the log, for a dismissed file, or for an empty one', () => {
		expect(backupToOffer(files, 1, null)).toBeNull();
		expect(backupToOffer(files, 0, dec(4, 3).name)).toBeNull();
		expect(backupToOffer([dec(5, 0)], 0, null)).toBeNull();
	});
});

describe('the words', () => {
	const now = new Date(2026, 11, 24, 0, 30); // half past midnight: a UTC reading is the day before
	it('name the day on the phone, and the count', () => {
		expect(autoFileLabel(dec(24, 214), now)).toBe('Today, 214 workouts');
		expect(autoFileLabel(dec(23, 1), now)).toBe('Yesterday, 1 workout');
		expect(autoFileLabel(dec(24, 0), now)).toBe('Today, no workouts yet');
		expect(autoFileInline(dec(23, 214), now)).toBe('214 workouts from yesterday');
	});

	it('say where the backup is, and when the last good one was made if it failed', () => {
		const failedAt = now.toISOString();
		const day = dec(23, 1).day;
		expect(backupStatus({ native: true, day, failedAt: null }, now)).toEqual({ text: 'Backed up on this phone yesterday', warn: false });
		expect(backupStatus({ native: true, day: null, failedAt: null }, now)).toEqual({ text: 'Not backed up yet', warn: false });
		expect(backupStatus({ native: true, day, failedAt }, now)).toEqual({ text: 'Automatic backup failed. Last copy: yesterday', warn: true });
		expect(backupStatus({ native: true, day: null, failedAt }, now)).toEqual({ text: 'Automatic backup failed. There is no copy yet', warn: true });
		expect(backupStatus({ native: false, day: null, failedAt: null }, now)).toBeNull();
	});
});
