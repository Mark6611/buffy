// When the automatic backup runs. It used to run in two places, after a finished workout and
// after an edit in History, so a changed template, an added exercise, a body weight or a
// deleted workout was in no backup until the next workout.
//
// Now every write to the repository makes one due. It is written once the writes have been
// quiet for a few seconds, or at once when the app is left: iOS stops the page shortly
// after. "Due" is remembered on the phone, so a backup that iOS did stop, or that failed,
// is made the next time Buffy is opened.
import { LEGACY_AUTO_BACKUP, autoBackupPlan, autoFileName, autoFiles, type AutoFile } from '$lib/backupFiles';
import { localDayKey } from '$lib/today';

export const AUTO_FAILED_KEY = 'buffy:autoBackupFailed';
const DUE_KEY = 'buffy:autoBackupDue';
export const QUIET_MS = 4000;

export interface AutoBackupParts {
	/** the backup as it would be written now */
	build(): Promise<{ workouts: number; content: string }>;
	/** the files in the app's Documents */
	list(): Promise<{ name: string; type?: string; mtime?: number }[]>;
	read(name: string): Promise<string>;
	/** all of it or nothing: a file that is there is a whole one */
	write(name: string, content: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	remove(name: string): Promise<void>;
	memory: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
	now(): Date;
	/** out of sight, where iOS stops timers */
	hidden(): boolean;
	/** what is in Documents now, after a look or a backup */
	seen(files: AutoFile[]): void;
	failed(): void;
}

export interface AutoBackup {
	/** something was written to the repository */
	due(): void;
	/** the app is being left: do not wait for quiet */
	leaving(): void;
	/** the app was opened or came back */
	arriving(): Promise<void>;
}

/** The single file of builds up to 32, under its new name: dated, counted and kept like
 *  the rest. One that cannot be read is left where it is. */
async function adoptLegacy(parts: AutoBackupParts, files: { name: string; mtime?: number }[]): Promise<AutoFile | null> {
	const old = files.find((f) => f.name === LEGACY_AUTO_BACKUP);
	if (!old) return null;
	try {
		const { sessions } = JSON.parse(await parts.read(old.name)) as { sessions?: unknown };
		if (!Array.isArray(sessions)) return null;
		const day = localDayKey(old.mtime ? new Date(old.mtime) : parts.now());
		const name = autoFileName(day, sessions.length);
		if (files.some((f) => f.name === name)) {
			await parts.remove(old.name); // there already, and newer
			return null;
		}
		await parts.rename(old.name, name);
		return { name, day, workouts: sessions.length };
	} catch {
		return null;
	}
}

let adopting: Promise<AutoFile | null> | null = null; // Home and the launch check both look

/** Every automatic backup on the phone, newest first. */
export async function listAutoFiles(parts: AutoBackupParts): Promise<AutoFile[]> {
	const files = await parts.list();
	const adopted = await (adopting ??= adoptLegacy(parts, files).finally(() => (adopting = null)));
	const known = adopted ? files.some((f) => f.name === adopted.name) : true;
	return autoFiles(adopted && !known ? [...files, adopted] : files);
}

export function createAutoBackup(parts: AutoBackupParts): AutoBackup {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void> | null = null;
	let writes = 0;

	const remember = (key: string, value: string | null) => {
		try {
			if (value === null) parts.memory.removeItem(key);
			else parts.memory.setItem(key, value);
		} catch {
			/* a full or blocked localStorage: the backup itself still counts */
		}
	};
	const isDue = () => {
		try {
			return parts.memory.getItem(DUE_KEY) !== null;
		} catch {
			return writes > 0;
		}
	};

	async function once(): Promise<void> {
		const seen = writes;
		try {
			const { workouts, content } = await parts.build();
			const { write, remove } = autoBackupPlan(await listAutoFiles(parts), localDayKey(parts.now()), workouts);
			if (write) await parts.write(write, content);
			remember(AUTO_FAILED_KEY, null);
			if (seen === writes) remember(DUE_KEY, null);
			// the backup is made: an old copy that will not go does not make it a failed one
			for (const name of remove) await parts.remove(name).catch(() => {});
			parts.seen(await listAutoFiles(parts));
		} catch (error) {
			console.error('[buffy] automatic backup failed', error);
			remember(DUE_KEY, '1');
			remember(AUTO_FAILED_KEY, parts.now().toISOString());
			parts.failed();
		}
	}

	/** One at a time. A write that lands during one is in the next. */
	function run(): Promise<void> {
		clearTimeout(timer);
		timer = undefined;
		if (running) return running;
		running = (async () => {
			let seen: number;
			do {
				seen = writes;
				await once();
			} while (seen !== writes);
		})().finally(() => (running = null));
		return running;
	}

	return {
		due() {
			writes++;
			remember(DUE_KEY, '1');
			if (running) return; // it goes round again
			if (parts.hidden()) return void run();
			clearTimeout(timer);
			timer = setTimeout(() => void run(), QUIET_MS);
		},
		leaving() {
			if (isDue()) void run();
		},
		async arriving() {
			if (parts.hidden()) return; // started out of sight, by the Lock Screen's Done
			if (timer !== undefined) return; // one is on its way
			let today = false;
			try {
				const day = localDayKey(parts.now());
				const files = await listAutoFiles(parts);
				parts.seen(files);
				today = files.some((f) => f.day === day);
			} catch {
				/* the run will say what is wrong */
			}
			if (today && !isDue()) return;
			await run();
		}
	};
}
