// Backup / restore service — export & import all Buffy data via the repository.
import { getRepository } from '$lib/db';
import { setVolume } from '$lib/compute';
import { saveTextFile } from '$lib/native';
import { settings as settingsStore } from '$lib/stores/settings.svelte';
import type { RestoreMode, RestoreResult } from '$lib/restore';
import type { Exercise, Template, WorkoutSession, Settings, BodyWeightEntry } from '$lib/types';

export interface BuffyBackup {
	app: 'buffy';
	version: 1;
	exportedAt: string;
	exercises: Exercise[];
	templates: Template[];
	sessions: WorkoutSession[];
	settings: Settings;
	/**
	 * Body-weight series. OPTIONAL because every backup written before this field
	 * existed simply omits it — the importer must keep loading those unchanged, so
	 * this stays additive and `version` stays 1 (nothing reads it, and an older
	 * build handed a newer file just ignores the extra key).
	 *
	 * Body weight is health data and is deliberately kept OUT of iCloud/CloudKit
	 * sync (5.1.3(ii), see repository.ts) — but that left it as the only dataset with
	 * no recovery path at all, while this screen promises an export keeps you safe.
	 * The backup is a user-initiated, on-device file, not a sync channel, so it is in.
	 * That also means it is in the automatic backups in Documents (and therefore in the
	 * device's own iCloud backup, per native.ts) — same as the session-level health
	 * fields the backup has always carried.
	 */
	bodyweights?: BodyWeightEntry[];
}

/** Manual JSON backups kept in Files; older ones are pruned on each export. */
export const BACKUP_FILE_PREFIX = 'buffy-backup-';
export const BACKUPS_KEPT = 5;
/** When an export was last shared or saved. Never set on the web, which cannot know. */
export const LAST_EXPORT_KEY = 'buffy:lastBackup';

/** "2026-11-28_14-05-09", in DEVICE time: the name shows in Files, where a UTC stamp
 *  put an export made at 02:00 in Bangkok under the previous day. To the second, so a
 *  restore's safety backup does not overwrite an export made earlier the same day;
 *  the fields are fixed-width, so names also sort oldest to newest. */
export function fileStamp(now: Date = new Date()): string {
	const p = (v: number) => String(v).padStart(2, '0');
	return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}_${p(now.getHours())}-${p(now.getMinutes())}-${p(now.getSeconds())}`;
}
function csv(s: string): string {
	return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function n(x: number | undefined): string {
	return x == null ? '' : String(x);
}

/** "2026-01-01 15:04" in DEVICE time, for the CSV's `date_local` column. `date` is the
 *  stored UTC instant, which put an evening workout in Bangkok on the next morning in
 *  a spreadsheet. This form is one that Numbers, Excel and Sheets all read as a date. */
export function localDateTime(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '';
	const p = (v: number) => String(v).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export async function buildBackup(): Promise<BuffyBackup> {
	const repo = getRepository();
	const [exercises, templates, sessions, settings, bodyweights] = await Promise.all([
		repo.listExercises(),
		repo.listTemplates(),
		repo.listSessions(),
		repo.getSettings(),
		repo.listBodyWeights()
	]);
	return {
		app: 'buffy',
		version: 1,
		exportedAt: new Date().toISOString(),
		exercises,
		templates,
		sessions,
		settings,
		bodyweights
	};
}

export async function exportJSON() {
	const data = await buildBackup();
	const result = await saveTextFile(`${BACKUP_FILE_PREFIX}${fileStamp()}.json`, JSON.stringify(data, null, 2), 'application/json', {
		prunePrefix: BACKUP_FILE_PREFIX,
		keepCount: BACKUPS_KEPT
	});
	// A browser can start a download but cannot observe whether it was saved.
	// Only native's completed share is evidence for the last-backup timestamp.
	if (result.status === 'shared' && typeof localStorage !== 'undefined') {
		localStorage.setItem(LAST_EXPORT_KEY, new Date().toISOString());
	}
	return result;
}

// Per-SET rows; session-level measured intensity (WorkoutSession.intensity) is
// deliberately omitted — it doesn't repeat per set. The JSON backup carries it.
export async function exportCSV() {
	const repo = getRepository();
	const [sessions, exAll] = await Promise.all([repo.listSessions(), repo.listExercises()]);
	const byId = new Map(exAll.map((e) => [e.id, e]));
	const rows: string[] = [
		// `gym` is LAST on purpose: a new column at the end does not shift the ones a
		// spreadsheet already reads by position.
		// `set_type` ("warmup" or blank) is last for the same reason. volume_kg stays plain
		// weight × reps on every row; the app's own totals leave warm-up rows out.
		// `date_local` (device time) is last for the same reason again: `date` stays the
		// UTC instant it always was.
		'date,workout,exercise,equipment,set,reps,weight_kg,per_side,duration_s,rest_s,volume_kg,gym,set_type,date_local'
	];
	for (const s of sessions) {
		for (const le of s.exercises) {
			const ex = byId.get(le.exerciseId);
			le.sets.forEach((set, i) => {
				rows.push(
					[
						s.startedAt,
						csv(s.title ?? ''),
						csv(ex?.name ?? le.exerciseId),
						ex?.equipment ?? '',
						String(i + 1),
						n(set.reps),
						n(set.weight),
						set.perSide ? 'y' : '',
						n(set.durationSec),
						n(set.restTakenSec),
						String(Math.round(setVolume(set))),
						csv(s.gym ?? ''),
						set.kind ?? '',
						localDateTime(s.startedAt)
					].join(',')
				);
			});
		}
	}
	// Not a recovery file: it only needs to exist long enough to be shared.
	return saveTextFile(`buffy-sessions-${fileStamp()}.csv`, rows.join('\n'), 'text/csv', { keep: 'temporary' });
}

/** Parse + validate a Buffy backup file. Throws on anything that isn't one. */
export function parseBackup(text: string): BuffyBackup {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error('That file isn’t valid JSON.');
	}
	const b = data as BuffyBackup;
	// Refuse a file that is not whole here, with words, rather than half-way into a restore:
	// every record must have a string id, and templates — if present — must be an array.
	const isRecordArray = (v: unknown): boolean =>
		Array.isArray(v) && v.every((r) => !!r && typeof (r as { id?: unknown }).id === 'string');
	if (
		!b ||
		b.app !== 'buffy' ||
		!isRecordArray(b.sessions) ||
		!isRecordArray(b.exercises) ||
		(b.templates !== undefined && !isRecordArray(b.templates)) ||
		// same optional-array guard as templates: absent is fine (older backups),
		// present-but-not-an-array must fail HERE, before replace-mode wipes anything
		(b.bodyweights !== undefined && !isRecordArray(b.bodyweights))
	) {
		throw new Error('That doesn’t look like a Buffy backup.');
	}
	// Every version of Buffy wrote these, and every screen counts on them: a workout without
	// its exercises restored fine and then broke History.
	const whole =
		b.sessions.every((s) => Array.isArray(s.exercises) && !Number.isNaN(Date.parse(s.startedAt))) &&
		(b.templates ?? []).every((t) => Array.isArray(t.exercises) && typeof t.name === 'string') &&
		b.exercises.every((e) => typeof e.name === 'string');
	if (!whole) throw new Error('That backup is damaged: part of it is missing. Nothing was changed.');
	return b;
}

export type ReplaceBackupResult =
	| { status: 'cancelled' }
	| { status: 'download-started' }
	/** the restore itself failed: one transaction, so everything is as it was */
	| { status: 'failed' }
	| { status: 'replaced'; result: RestoreResult };

/** Keep the destructive step behind the actual export outcome, including when
 *  native sharing is canceled after the durable recovery file has been written. */
export async function replaceBackup(backup: BuffyBackup, exportFirst: boolean): Promise<ReplaceBackupResult> {
	if (exportFirst) {
		let exported;
		try {
			exported = await exportJSON();
		} catch (error) {
			const reason = error instanceof Error ? ` ${error.message}` : '';
			throw new Error(`Safety backup failed. Nothing was replaced.${reason}`, { cause: error });
		}
		if (exported.status === 'cancelled') return { status: 'cancelled' };
		// Browsers do not report save completion. The UI must ask the user to
		// confirm the downloaded backup is saved before calling without exportFirst.
		if (exported.status === 'download-started') return { status: 'download-started' };
	}
	try {
		return { status: 'replaced', result: await restoreBackup(backup, 'replace') };
	} catch (error) {
		console.error('[buffy] restore failed', error);
		return { status: 'failed' };
	}
}

/** Restore a file ($lib/restore has the rules), then re-read the settings: screens show
 *  `settings.current`, and kept the old values until the next launch. */
export async function restoreBackup(b: BuffyBackup, mode: RestoreMode): Promise<RestoreResult> {
	const result = await getRepository().restore(b, mode);
	try {
		if (mode === 'replace') await settingsStore.load();
	} catch {
		// the data is restored; a failed re-read only leaves stale toggles on screen
	}
	return result;
}
