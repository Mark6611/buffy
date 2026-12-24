// The automatic backups: what the files are called, which are kept, and what the rows that
// speak of them say. Pure: the files themselves are native.ts's, the timing autoBackup.ts's.
//
// One file a day for a week, in the app's Documents, where the Files app shows them:
//   buffy-auto-2026-12-24-214-workouts.json
// The day is the phone's, and the count is in the name so that a list of the files says
// which one to restore without reading them. There used to be a single file, overwritten
// after each finished workout: a log that was lost and started again replaced the only copy
// of the old one.
import { countOf, relativeDay, relativeDayInline } from '$lib/format';

export interface AutoFile {
	name: string;
	/** the phone's day, "2026-12-24" */
	day: string;
	workouts: number;
}

/** The single file of builds up to 32. Renamed to the new form the first time round. */
export const LEGACY_AUTO_BACKUP = 'buffy-auto-backup.json';
export const AUTO_BACKUPS_KEPT = 7;

const NAME = /^buffy-auto-(\d{4}-\d{2}-\d{2})-(\d+)-workouts\.json$/;

export function autoFileName(day: string, workouts: number): string {
	return `buffy-auto-${day}-${workouts}-workouts.json`;
}

/** The automatic backups among a folder's files, newest first, the fuller first in a day. */
export function autoFiles(files: readonly { name: string; type?: string }[]): AutoFile[] {
	const found: AutoFile[] = [];
	for (const f of files) {
		const m = f.type === 'directory' ? null : NAME.exec(f.name);
		if (m) found.push({ name: f.name, day: m[1], workouts: Number(m[2]) });
	}
	return found.sort((a, b) => (a.day === b.day ? b.workouts - a.workouts : a.day < b.day ? 1 : -1));
}

/**
 * What to write now, and what to delete once it is written: one file for each of the last
 * seven days Buffy was opened, and two exceptions for a log that shrank.
 *
 * - An empty log writes nothing over a full one.
 * - The fullest file of today stays beside a smaller new one: deleting the wrong workout used
 *   to replace the only copy of what was there before. (Not beside one as full or fuller:
 *   Replace offers an export first, and says that today's backup is made again.)
 * - An older one that holds more than twice what the log and every newer file does is kept
 *   past its week, until the log has grown back: that is a log that was lost. Should it
 *   happen again, both are. (Deleting that many workouts on purpose costs an extra file.)
 */
export function autoBackupPlan(files: readonly AutoFile[], today: string, workouts: number): { write: string | null; remove: string[] } {
	if (workouts === 0 && files.some((f) => f.workouts > 0)) return { write: null, remove: [] };
	const write = autoFileName(today, workouts);
	const others = autoFiles(files).filter((f) => f.name !== write);
	const [fullest] = others.filter((f) => f.day === today); // fuller first in a day
	const past = others.filter((f) => f.day !== today);
	const days = [...new Set(past.map((f) => f.day))].slice(0, AUTO_BACKUPS_KEPT - 1);
	const kept = past.filter((f) => days.includes(f.day));
	if (fullest && fullest.workouts > workouts) kept.push(fullest);
	// measured against the files that stay, not only the log: beside a log of 1, a file of 3
	// passed for a full one, and the 214 before the log was lost went
	let most = Math.max(workouts, ...kept.map((f) => f.workouts));
	for (const f of past) {
		if (f.workouts <= most * 2) continue;
		kept.push(f);
		most = f.workouts; // each has to double the one before, so there are never many
	}
	return { write, remove: others.filter((f) => !kept.includes(f)).map((f) => f.name) };
}

/** The backup worth offering when the log is empty: the newest that has workouts in it. */
export function backupToOffer(files: readonly AutoFile[], workouts: number, dismissed: string | null): AutoFile | null {
	if (workouts > 0) return null;
	const newest = autoFiles(files).find((f) => f.workouts > 0);
	return newest && newest.name !== dismissed ? newest : null;
}

/** Noon, so that no time zone moves it to the day before. */
const dayIso = (day: string) => `${day}T12:00:00`;

/** "Today, 214 workouts" */
export function autoFileLabel(f: AutoFile, now: Date = new Date()): string {
	return `${relativeDay(dayIso(f.day), now)}, ${f.workouts ? countOf(f.workouts, 'workout') : 'no workouts yet'}`;
}

/** "214 workouts from yesterday" */
export function autoFileInline(f: AutoFile, now: Date = new Date()): string {
	return `${countOf(f.workouts, 'workout')} from ${relativeDayInline(dayIso(f.day), now)}`;
}

export interface BackupFacts {
	native: boolean;
	/** the day of the newest automatic backup on the phone, "2026-12-24" */
	day: string | null;
	/** ISO of an automatic backup that failed, with none written since */
	failedAt: string | null;
}

/** The one line the Trends, Settings and Backup screens say about it. "On this phone",
 *  because these files go when Buffy is deleted: they are not a copy somewhere else. */
export function backupStatus(f: BackupFacts, now: Date = new Date()): { text: string; warn: boolean } | null {
	// a browser makes none, and cannot tell whether a download was saved: nothing to claim
	if (!f.native) return null;
	const last = f.day ? relativeDayInline(dayIso(f.day), now) : '';
	if (f.failedAt) return { text: `Automatic backup failed. ${last ? `Last copy: ${last}` : 'There is no copy yet'}`, warn: true };
	return { text: last ? `Backed up on this phone ${last}` : 'Not backed up yet', warn: false };
}
