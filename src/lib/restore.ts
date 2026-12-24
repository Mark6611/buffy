// What a restore does with each record of a backup file. Pure: the repository reads the
// tables, asks planRestore, and writes the answer, all in ONE transaction (dexie.ts), so a
// restore happens completely or not at all.
//
// The rule is iCloud sync's own: the newer copy wins, by `updatedAt`. Merge used to skip
// every record whose id was already there. A new install starts with four templates that
// have fixed ids, so after a reinstall your edits to Legs were skipped as "already here".
// And whatever a restore wrote was stamped "now": it then beat newer edits in iCloud, and
// My Templates came back in the opposite order.
import { shouldBeRepsOnly } from '$lib/customExercise';
import { countOf } from '$lib/format';
import type { BodyWeightEntry, Exercise, ID, Settings, Template, WorkoutSession } from '$lib/types';

export type RestoreMode = 'merge' | 'replace';

/** What a backup file holds. Templates and body weight are missing from old ones. */
export interface RestoreFile {
	exercises: Exercise[];
	templates?: Template[];
	sessions: WorkoutSession[];
	bodyweights?: BodyWeightEntry[];
	settings?: Settings;
}

/** What is on the phone, deleted records (tombstones) included. */
export interface StoredData {
	exercises: Exercise[];
	templates: Template[];
	sessions: WorkoutSession[];
	bodyweights: BodyWeightEntry[];
	settings: Settings;
}

export interface RestoreOptions {
	mode: RestoreMode;
	/** Replace on a phone that syncs, or has: iCloud holds newer copies and deletions of
	 *  what is being put back, so this version is dated now, to win there too */
	restamp: boolean;
	nowMs: number;
	/** exercises that carry a kg in the workout in progress */
	loadedInProgress?: ID[];
	/** the exercises Buffy comes with. A file from before one was added does not have it,
	 *  and the first-run seed does not run again: a replace would lose it for good. */
	starters?: Exercise[];
}

export interface Tally {
	added: number;
	/** the file's copy was newer, and different */
	updated: number;
	/** the phone's copy was newer, and different */
	kept: number;
	/** in the file, but deleted on this phone since */
	deletedHere: number;
}
export interface RestoreResult {
	exercises: Tally;
	templates: Tally;
	sessions: Tally;
	/** the names of the templates in `templates.kept` */
	keptTemplates: string[];
	/** body-weight entries written */
	bodyweights: number;
}
export interface RestorePlan {
	exercises: Exercise[];
	templates: Template[];
	sessions: WorkoutSession[];
	bodyweights: BodyWeightEntry[];
	/** null: leave them alone */
	settings: Settings | null;
	result: RestoreResult;
}

/**
 * The settings a restore writes: the backup's, except the switches that belong to THIS
 * device rather than to the data. A backup taken with iCloud sync on used to turn sync
 * back on here — and the next sync pulled the data the replace had just wiped straight
 * back. The two Health switches stand for this phone's Health permissions, which a file
 * from another device (or from before a reinstall) knows nothing about.
 */
export const DEVICE_SETTINGS = ['cloudSyncEnabled', 'writeToHealth', 'readRecoveryFromHealth'] as const;
export function restoredSettings(fromBackup: Settings, device: Settings): Settings {
	const next: Settings = { ...fromBackup };
	for (const key of DEVICE_SETTINGS) next[key] = device[key];
	return next;
}

/** One of them was on in the file and is off here: worth saying, or workouts silently stop
 *  reaching Apple Health after a restore that said it worked. */
export function switchesLeftOff(fromBackup: Settings | undefined, device: Settings): boolean {
	return DEVICE_SETTINGS.some((key) => fromBackup?.[key] === true && !device[key]);
}

/** Nothing here is the owner's: a new install, or one whose storage was lost. Only what
 *  Buffy came with, as it came. */
export function isUntouched(d: Pick<StoredData, 'exercises' | 'templates' | 'sessions' | 'bodyweights'>): boolean {
	if (d.sessions.length > 0) return false;
	if (d.bodyweights.length > 0) return false;
	return [...d.exercises, ...d.templates].every((r) => r.updatedAt === EPOCH);
}

type Rec = { id: ID; updatedAt?: string; deletedAt?: string };
const EPOCH = '2000-01-01T00:00:00.000Z'; // as the starter records (db/seed.ts)

function ms(iso: string | undefined): number {
	const t = iso ? Date.parse(iso) : NaN;
	return Number.isNaN(t) ? -Infinity : t;
}

/** Files from before July 2026 hold records without a change date. It is also what My
 *  Templates is sorted by, and an index leaves out records that do not have it. */
function dated<T extends Rec>(rec: T, fallback: string | undefined): T {
	if (ms(rec.updatedAt) !== -Infinity) return rec;
	return { ...rec, updatedAt: ms(fallback) === -Infinity ? EPOCH : fallback };
}

/** The live records of a file, once each: the newest, should an id be there twice. */
function records<T extends Rec>(rows: readonly T[] | undefined, fallback: (r: T) => string | undefined): T[] {
	const byId = new Map<ID, T>();
	for (const row of rows ?? []) {
		if (row.deletedAt) continue; // a file is what you could see: a merge never deletes
		const rec = dated(row, fallback(row));
		const had = byId.get(rec.id);
		if (!had || ms(rec.updatedAt) > ms(had.updatedAt)) byId.set(rec.id, rec);
	}
	return [...byId.values()];
}

/** Equal apart from the change date, whatever order the fields are in. */
function sameContent(a: Rec, b: Rec): boolean {
	const plain = (v: unknown): unknown => {
		if (Array.isArray(v)) return v.map(plain);
		if (!v || typeof v !== 'object') return v;
		const entries = Object.entries(v).filter(([, x]) => x !== undefined);
		return entries.sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, plain(x)]);
	};
	const text = ({ updatedAt: _, ...rest }: Rec) => JSON.stringify(plain(rest));
	return text(a) === text(b);
}

const HEALTH = ['intensity', 'whoop', 'calories'] as const;
/** `to`, with the measured numbers it lacks taken from another copy of the same workout.
 *  Not when the times differ: they were measured between those times. */
function withHealth(to: WorkoutSession, from: WorkoutSession): WorkoutSession {
	if (to.startedAt !== from.startedAt || to.endedAt !== from.endedAt) return to;
	const missing = HEALTH.filter((k) => to[k] === undefined && from[k] !== undefined);
	if (missing.length === 0) return to;
	return { ...to, ...Object.fromEntries(missing.map((k) => [k, from[k]])) };
}

const none = (): Tally => ({ added: 0, updated: 0, kept: 0, deletedHere: 0 });

/** Merge one kind of record: what to write, and what to say about it. */
function mergeKind<T extends Rec>(
	stored: readonly T[],
	file: readonly T[],
	combine: (winner: T, loser: T) => T = (winner) => winner
): { puts: T[]; tally: Tally; kept: T[] } {
	const here = new Map(stored.map((r) => [r.id, r]));
	const puts: T[] = [];
	const kept: T[] = [];
	const tally = none();
	for (const rec of file) {
		const cur = here.get(rec.id);
		if (!cur) {
			puts.push(rec);
			tally.added++;
			continue;
		}
		const newer = ms(rec.updatedAt) > ms(cur.updatedAt);
		if (cur.deletedAt) {
			if (newer) puts.push(rec);
			tally[newer ? 'added' : 'deletedHere']++;
			continue;
		}
		const same = sameContent(rec, cur);
		if (newer) {
			puts.push(combine(rec, cur));
			if (!same) tally.updated++;
			continue;
		}
		const filled = combine(cur, rec);
		if (filled !== cur) {
			puts.push(filled);
			tally.updated++;
		} else if (!same && ms(rec.updatedAt) < ms(cur.updatedAt)) {
			// (the same date with other content is a starter that a later Buffy came with changed)
			kept.push(cur);
			tally.kept++;
		}
	}
	return { puts, tally, kept };
}

/** Dated now, in the order they were last changed: My Templates is sorted by it. A backup
 *  has the newest first, so of two changed at the same time the first one is the newer. */
function dateNow<T extends Rec>(rows: T[], nowMs: number): T[] {
	const order = [...rows].reverse().sort((a, b) => ms(a.updatedAt) - ms(b.updatedAt));
	return order.map((rec, i) => ({ ...rec, updatedAt: new Date(nowMs + i).toISOString() }));
}

/** The repair of Dexie version 9 (shouldBeRepsOnly): a restore goes past the upgrades, so an
 *  old file brought a bodyweight exercise back as one that asks for kg. */
function repaired(exercises: Exercise[], all: { sessions: WorkoutSession[]; templates: Template[] }, inProgress: ID[]): Exercise[] {
	if (!exercises.some((e) => shouldBeRepsOnly(e, false))) return exercises;
	const loaded = new Set<ID>(inProgress);
	for (const s of all.sessions) for (const le of s.exercises ?? []) if (le.sets?.some((x) => (x.weight ?? 0) > 0)) loaded.add(le.exerciseId);
	for (const t of all.templates) for (const te of t.exercises ?? []) if (te.plannedSets?.some((x) => (x.targetWeight ?? 0) > 0)) loaded.add(te.exerciseId);
	return exercises.map((e) => (shouldBeRepsOnly(e, loaded.has(e.id)) ? { ...e, loadType: 'bodyweight', unilateral: false } : e));
}

export function planRestore(stored: StoredData, backup: RestoreFile, opts: RestoreOptions): RestorePlan {
	const file = {
		exercises: records(backup.exercises, () => undefined),
		templates: records(backup.templates, (t) => t.createdAt),
		sessions: records(backup.sessions, (s) => s.endedAt ?? s.startedAt)
	};
	const inProgress = opts.loadedInProgress ?? [];

	if (opts.mode === 'replace') {
		const date = <T extends Rec>(rows: T[]) => (opts.restamp ? dateNow(rows, opts.nowMs) : rows);
		const all = (n: number): Tally => ({ ...none(), added: n });
		const s = backup.settings;
		const inFile = new Set(file.exercises.map((e) => e.id));
		const missing = (opts.starters ?? []).filter((e) => !inFile.has(e.id));
		return {
			exercises: date([...repaired(file.exercises, file, inProgress), ...missing]),
			templates: date(file.templates),
			sessions: date(file.sessions),
			bodyweights: backup.bodyweights ?? [],
			// a backup with no settings object (or a hand-edited one) leaves them as they are
			settings: s && typeof s === 'object' && !Array.isArray(s) ? restoredSettings(s, stored.settings) : null,
			result: {
				exercises: all(file.exercises.length),
				templates: all(file.templates.length),
				sessions: all(file.sessions.length),
				keptTemplates: [],
				bodyweights: backup.bodyweights?.length ?? 0
			}
		};
	}

	const both = { sessions: [...stored.sessions, ...file.sessions], templates: [...stored.templates, ...file.templates] };
	const exercises = mergeKind(stored.exercises, repaired(file.exercises, both, inProgress));
	const templates = mergeKind(stored.templates, file.templates);
	const sessions = mergeKind(stored.sessions, file.sessions, withHealth);
	// body weight has no change date: an entry is here or it is not
	const weighed = new Set(stored.bodyweights.map((e) => e.id));
	const bodyweights = (backup.bodyweights ?? []).filter((e) => !weighed.has(e.id));
	return {
		exercises: exercises.puts,
		templates: templates.puts,
		sessions: sessions.puts,
		bodyweights,
		settings: null,
		result: {
			exercises: exercises.tally,
			templates: templates.tally,
			sessions: sessions.tally,
			keptTemplates: templates.kept.map((t) => t.name),
			bodyweights: bodyweights.length
		}
	};
}

// ── What the Backup screen says afterwards ──────────────────────────────────────────────

const list = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

function counted(r: RestoreResult, key: keyof Tally): string[] {
	const parts: string[] = [];
	if (r.sessions[key]) parts.push(countOf(r.sessions[key], 'workout'));
	if (r.templates[key]) parts.push(countOf(r.templates[key], 'template'));
	if (r.exercises[key]) parts.push(countOf(r.exercises[key], 'exercise'));
	return parts;
}

export function replacedMessage(r: RestoreResult, switchesOff = false): string {
	const parts = [countOf(r.sessions.added, 'workout'), countOf(r.templates.added, 'template')];
	if (r.bodyweights) parts.push(countOf(r.bodyweights, 'body-weight entry', 'body-weight entries'));
	const switches = switchesOff ? ' iCloud sync and the Apple Health switches are this phone’s own: check them in Settings.' : '';
	return `Replaced. Loaded ${list(parts)}.${switches}`;
}

/** What a merge added and updated, and what it left alone and why. */
export function mergedMessage(r: RestoreResult): string {
	const added = counted(r, 'added');
	if (r.bodyweights) added.push(countOf(r.bodyweights, 'body-weight entry', 'body-weight entries'));
	const updated = counted(r, 'updated');
	// by name while there are few: a starter you used once since a reinstall is newer than
	// the one you had tuned, and a count does not say which one to look at
	const names = r.keptTemplates.filter((name) => name.trim());
	const byName = names.length > 0 && names.length === r.templates.kept && names.length <= 3;
	const kept = byName ? [...counted({ ...r, templates: none() }, 'kept'), ...names] : counted(r, 'kept');
	const deleted = counted(r, 'deletedHere');
	const did = [added.length ? `added ${list(added)}` : '', updated.length ? `updated ${list(updated)}` : ''].filter(Boolean);
	const out = [did.length ? `Merged: ${did.join('; ')}.` : 'Merged. Nothing in that file was new.'];
	// (not "newer": after a Replace that was dated now, an older copy has the later date)
	if (kept.length) out.push(`Kept ${list(kept)}: saved here later than in the file.`);
	if (deleted.length) out.push(`Left out ${list(deleted)} you deleted here.`);
	out.push(`${deleted.length ? 'What was left out and your settings' : 'Settings'} only come back with Replace.`);
	return out.join(' ');
}
