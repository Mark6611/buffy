// Whether the log is backed up, for the rows that say so, and the automatic backup itself
// ($lib/autoBackup for when, $lib/backupFiles for which files).
import { AUTO_FAILED_KEY, createAutoBackup, listAutoFiles, type AutoBackupParts } from '$lib/autoBackup';
import { backupStatus, type AutoFile } from '$lib/backupFiles';
import { buildBackup, parseBackup, type BuffyBackup } from '$lib/data';
import { ensureSeeded, onWrite } from '$lib/db';
import { deleteDocument, isNative, listDocuments, readDocument, renameDocument, writeDocument } from '$lib/native';
import { today } from '$lib/stores/today.svelte';

const kept = (key: string) => {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
};

const DAY_KEY = 'buffy:autoBackupDay';

class BackupStore {
	/** the automatic backups on this phone, newest first; null until they have been listed */
	files = $state.raw<AutoFile[] | null>(null);
	/** remembered from the last time, so the rows never paint without it */
	private lastDay = $state<string | null>(null);
	private failedAt = $state<string | null>(null);
	/** "today" turns into "yesterday" with the day */
	status = $derived(backupStatus({ native: isNative, day: this.files?.[0]?.day ?? this.lastDay, failedAt: this.failedAt }, today.date));

	refresh() {
		this.lastDay = kept(DAY_KEY);
		this.failedAt = kept(AUTO_FAILED_KEY);
	}
	seen(files: AutoFile[]) {
		this.files = files;
		try {
			if (files.length) localStorage.setItem(DAY_KEY, files[0].day);
			else localStorage.removeItem(DAY_KEY); // deleted in the Files app: there is no last copy
		} catch {
			/* the next launch paints without it for a moment */
		}
		this.refresh();
	}
}

export const backup = new BackupStore();

const parts: AutoBackupParts = {
	async build() {
		await ensureSeeded(); // at launch this can come before the first screen's own
		const file = await buildBackup();
		return { workouts: file.sessions.length, content: JSON.stringify(file) };
	},
	list: listDocuments,
	read: readDocument,
	write: writeDocument,
	rename: renameDocument,
	remove: deleteDocument,
	get memory() {
		return localStorage;
	},
	now: () => new Date(),
	hidden: () => document.visibilityState === 'hidden',
	seen: (files) => backup.seen(files),
	failed: () => backup.refresh()
};

/** Look again: the owner can delete these files in the Files app. */
export async function listBackups(): Promise<AutoFile[]> {
	if (!isNative) return [];
	const files = await listAutoFiles(parts);
	backup.seen(files);
	return files;
}

/** One of them, checked like any other file. */
export async function openBackup(file: AutoFile): Promise<BuffyBackup> {
	return parseBackup(await readDocument(file.name));
}

/** Start making them (native only). Returns what stops it. */
export function watchBackups(): () => void {
	backup.refresh();
	if (!isNative) return () => {};
	const auto = createAutoBackup(parts);
	onWrite(auto.due);
	void auto.arriving();
	const onVisibility = () => {
		if (document.visibilityState === 'visible') void auto.arriving();
		else auto.leaving();
	};
	document.addEventListener('visibilitychange', onVisibility);
	return () => document.removeEventListener('visibilitychange', onVisibility);
}
