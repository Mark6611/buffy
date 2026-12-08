import { newId } from '$lib/id';
import { stripSessionHealth } from '$lib/healthPrivacy';
import { normalizeGym } from '$lib/gyms';
import { isWarmup, setWarmup } from '$lib/setKind';
import { clone } from '$lib/clone';
import type { Exercise, LoggedExercise, LoggedSet, WorkoutSession } from '$lib/types';

export const SESSION_EDIT_NUMERIC_FIELDS = [
	'weight', 'reps', 'rpe', 'durationSec', 'timeSec', 'incline', 'speed', 'distanceMeters', 'restTakenSec'
] as const;
export type SessionEditNumericField = typeof SESSION_EDIT_NUMERIC_FIELDS[number];

/** Keep raw input strings until Save: an empty input must never silently become zero. */
export type DraftSet = Record<SessionEditNumericField, string> & {
	key: string;
	index: number;
	completed: boolean;
	/** a warm-up set — logged, but not counted as training (setKind.ts) */
	warmup: boolean;
	perSide?: boolean;
	note: string;
};
export interface DraftExercise {
	key: string;
	exerciseId: string;
	sets: DraftSet[];
	/** Include removed indices so a new set cannot inherit another set's template target. */
	reservedIndices: number[];
}
export interface SessionEditDraft {
	title: string;
	note: string;
	/** where it was done — raw text, '' for none (normalized on save; see $lib/gyms) */
	gym: string;
	startedAtLocal: string;
	endedAtLocal: string;
	exercises: DraftExercise[];
}
export type SessionEditValidation =
	| { ok: true; session: WorkoutSession }
	| { ok: false; errors: Record<string, string> };

function numericText(value: unknown): string {
	return value == null ? '' : String(value);
}

function draftSet(set: LoggedSet, key: string): DraftSet {
	function displayField(field: SessionEditNumericField): string {
		const value = set[field];
		const duration = field === 'durationSec' || field === 'timeSec' || field === 'restTakenSec';
		if (duration && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
			return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
		}
		return numericText(value);
	}
	return {
		key, index: set.index, completed: set.completed, warmup: isWarmup(set), perSide: set.perSide,
		note: set.note ?? '',
		...Object.fromEntries(SESSION_EDIT_NUMERIC_FIELDS.map((field) => [field, displayField(field)]))
	} as DraftSet;
}

/** datetime-local is device-local, never UTC. Untouched inputs preserve original seconds/ms. */
export function sessionTimeToLocal(iso: string | undefined): string {
	if (!iso) return '';
	const date = new Date(iso);
	if (!Number.isFinite(date.getTime())) return '';
	const pad = (value: number) => String(value).padStart(2, '0');
	const local = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
	return date.getSeconds() ? `${local}:${pad(date.getSeconds())}` : local;
}

export function createSessionEditDraft(session: WorkoutSession): SessionEditDraft {
	return {
		title: session.title ?? '',
		note: session.note ?? '',
		gym: session.gym ?? '',
		startedAtLocal: sessionTimeToLocal(session.startedAt),
		endedAtLocal: sessionTimeToLocal(session.endedAt),
		exercises: session.exercises.map((row, i) => ({
			key: `e:${i}`, exerciseId: row.exerciseId,
			reservedIndices: row.sets.map((set) => set.index),
			sets: row.sets.map((set, j) => draftSet(set, `e:${i}/s:${j}`))
		}))
	};
}

export function createSessionEditExercise(exercise: Exercise): DraftExercise {
	const row: DraftExercise = { key: `new:${newId()}`, exerciseId: exercise.id, sets: [], reservedIndices: [] };
	appendSessionEditSet(row, exercise);
	return row;
}

/** A missed set starts with the preceding set's measurements; completion is explicit in the editor. */
export function appendSessionEditSet(row: DraftExercise, exercise?: Exercise): void {
	const index = Math.max(-1, ...row.reservedIndices, ...row.sets.map((set) => set.index)) + 1;
	const previous = row.sets[row.sets.length - 1];
	const set = draftSet({
		index, completed: true,
		perSide: exercise?.loadType === 'per_side',
		reps: exercise?.trackingType === 'weight_reps' ? exercise.defaultTargetReps : undefined,
		durationSec: exercise?.trackingType === 'time_hold' ? exercise.defaultTargetDurationSec : undefined
	}, `new:${newId()}`);
	if (previous) {
		for (const field of SESSION_EDIT_NUMERIC_FIELDS) {
			if (field !== 'restTakenSec' && field !== 'rpe') set[field] = previous[field];
		}
		set.perSide = previous.perSide;
	}
	row.reservedIndices.push(index);
	row.sets.push(set);
}

/** Strict parsing rejects calendar overflow and nonexistent local times during a DST jump. */
function parseLocalTime(input: string): string | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input);
	if (!match) return undefined;
	const [year, month, day, hour, minute, second] = match.slice(1).map((value) => Number(value ?? 0));
	if (year < 1000 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return undefined;
	const date = new Date(year, month - 1, day, hour, minute, second);
	if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second) return undefined;
	return date.toISOString();
}

function requiredFields(exercise: Exercise | undefined): SessionEditNumericField[] {
	if (!exercise) return [];
	if (exercise.trackingType === 'time_hold') return ['durationSec'];
	if (exercise.trackingType === 'cardio') return exercise.cardioMetric === 'distance' ? ['timeSec', 'distanceMeters'] : ['timeSec'];
	return exercise.loadType === 'bodyweight' ? ['reps'] : ['reps', 'weight'];
}

const FIELD_LABELS: Record<SessionEditNumericField, string> = {
	weight: 'Weight', reps: 'Reps', rpe: 'RPE', durationSec: 'Hold time', timeSec: 'Time',
	incline: 'Incline', speed: 'Speed', distanceMeters: 'Distance', restTakenSec: 'Rest'
};

/** Validation is pure. A failed Save or a canceled edit cannot mutate the stored session. */
export function validateSessionEdit(
	original: WorkoutSession,
	draft: SessionEditDraft,
	exerciseById: Record<string, Exercise>,
	now = Date.now()
): SessionEditValidation {
	const baseline = createSessionEditDraft(original);
	const errors: Record<string, string> = {};
	const result = clone(original);
	if (original.deletedAt || !original.endedAt) errors.session = 'Only finished workouts can be edited.';
	for (const field of ['title', 'note'] as const) {
		if (draft[field] !== baseline[field]) {
			const text = draft[field].trim();
			if (text) result[field] = text;
			else delete result[field];
		}
	}
	if (draft.gym !== baseline.gym) {
		const gym = normalizeGym(draft.gym);
		if (gym) result.gym = gym;
		else delete result.gym;
	}
	let timeChanged = false;
	for (const [local, field] of [['startedAtLocal', 'startedAt'], ['endedAtLocal', 'endedAt']] as const) {
		// A native date picker that cannot show seconds may hand the value back without
		// them (or with ":00"). Reading that as an edit would move the workout by seconds
		// and discard the health data measured for its real window — so the same minute
		// with no seconds of its own is "untouched" and keeps the stored instant exactly.
		// Seconds that were actually typed (":15") are an edit like any other.
		const seconds = draft[local].slice(17, 19);
		const noSecondsOfItsOwn = seconds === '' || seconds === '00';
		const sameMinute = draft[local].length >= 16 && draft[local].slice(0, 16) === baseline[local].slice(0, 16);
		const untouched = draft[local] === baseline[local] || (sameMinute && noSecondsOfItsOwn);
		if (untouched && original[field] && Number.isFinite(Date.parse(original[field]))) continue;
		const iso = parseLocalTime(draft[local]);
		if (!iso) errors[local] = 'Enter a valid local date and time.';
		else if (Date.parse(iso) > now + 60_000) errors[local] = 'The workout time cannot be in the future.';
		else {
			result[field] = iso;
			timeChanged = true;
		}
	}
	// Only a time the user set is checked against the other one: a stored record whose
	// finish is not after its start (clock skew, an old build) must stay correctable in
	// every other respect — its note, its sets — without first "fixing" its times.
	if (timeChanged && !errors.startedAtLocal && !errors.endedAtLocal && Date.parse(result.endedAt!) <= Date.parse(result.startedAt)) {
		errors.endedAtLocal = 'Finish time must be after the start time.';
	}
	if (!draft.exercises.length) errors.exercises = 'Keep at least one exercise, or delete the workout from history.';
	const usedRowKeys = new Set<string>();
	result.exercises = draft.exercises.map((row) => {
		const path = `exercises/${row.key}`;
		const originalRowIndex = baseline.exercises.findIndex((candidate) => candidate.key === row.key);
		const originalRow = original.exercises[originalRowIndex];
		const baselineRow = baseline.exercises[originalRowIndex];
		const exercise = exerciseById[row.exerciseId];
		if (usedRowKeys.has(row.key)) errors[path] = 'An exercise was duplicated unexpectedly. Reload the editor.';
		usedRowKeys.add(row.key);
		if (originalRow && originalRow.exerciseId !== row.exerciseId) errors[path] = 'Remove the exercise and add its replacement.';
		if (!originalRow && !exercise) errors[path] = 'Choose an exercise from the library.';
		if (!row.sets.length) errors[path] = 'Add a set, or remove this exercise.';
		const updatedRow: LoggedExercise = originalRow ? clone(originalRow) : { exerciseId: row.exerciseId, sets: [] };
		const usedSetKeys = new Set<string>();
		const newIndices = new Set<number>();
		const dropped = new Set<LoggedSet>();
		const builtSets = row.sets.map((set) => {
			const setPath = `${path}/${set.key}`;
			const originalSetIndex = baselineRow?.sets.findIndex((candidate) => candidate.key === set.key) ?? -1;
			const originalSet = originalRow?.sets[originalSetIndex];
			const baselineSet = baselineRow?.sets[originalSetIndex];
			if (usedSetKeys.has(set.key)) errors[setPath] = 'A set was duplicated unexpectedly. Reload the editor.';
			usedSetKeys.add(set.key);
			if (originalSet && set.index !== originalSet.index) errors[setPath] = 'Existing set numbers must stay unchanged.';
			if (!originalSet) {
				if (!Number.isSafeInteger(set.index) || set.index < 0 || originalRow?.sets.some((old) => old.index === set.index) || newIndices.has(set.index)) errors[setPath] = 'The new set needs a unique set number.';
				newIndices.add(set.index);
			}
			const updatedSet: LoggedSet = originalSet ? clone(originalSet) : { index: set.index, completed: set.completed, perSide: set.perSide };
			updatedSet.completed = set.completed;
			// only an explicit true/false is an edit: a draft cached before the field existed has none
			if (typeof set.warmup === 'boolean') {
				if (set.warmup !== isWarmup(originalSet)) setWarmup(updatedSet, set.warmup);
			}
			// A finished workout holds only the sets that were done — finish() drops the
			// rest, and volume, streaks, the widget and the CSV all rely on it. So a set
			// unticked HERE (or added and left unticked) is dropped on save, exactly as
			// finishing would have. A set the stored record already held unticked is an
			// old record and stays: this edit did not touch it.
			if (!set.completed && (!originalSet || originalSet.completed)) dropped.add(updatedSet);
			if (set.note !== (baselineSet?.note ?? '')) {
				if (set.note.trim()) updatedSet.note = set.note.trim();
				else delete updatedSet.note;
			}
			const required = requiredFields(exercise);
			for (const field of SESSION_EDIT_NUMERIC_FIELDS) {
				const input = set[field].trim();
				const changed = !baselineSet || set[field] !== baselineSet[field];
				const nowCompleted = set.completed && !originalSet?.completed;
				// Untouched legacy values, including absent/null fields, are records: don't
				// "repair" them as a side effect of editing another part of the workout.
				if (!changed && !nowCompleted) continue;
				const errorPath = `${setPath}/${field}`;
				if (!input) {
					if (set.completed && required.includes(field)) errors[errorPath] = `Enter ${FIELD_LABELS[field].toLowerCase()} for this completed set.`;
					else if (changed) delete updatedSet[field];
					continue;
				}
				// Duration inputs accept seconds or m:ss. Never coerce blanks, hex, or Infinity.
				const isDuration = field === 'durationSec' || field === 'timeSec' || field === 'restTakenSec';
				const durationParts = isDuration ? /^(\d+):([0-5]\d)$/.exec(input) : null;
				if (!durationParts && !/^\d+(?:\.\d+)?$/.test(input) && !/^\.\d+$/.test(input)) {
					errors[errorPath] = `Enter a valid ${FIELD_LABELS[field].toLowerCase()} value.`;
					continue;
				}
				const number = durationParts ? Number(durationParts[1]) * 60 + Number(durationParts[2]) : Number(input);
				if (!Number.isFinite(number) || number > Number.MAX_SAFE_INTEGER) errors[errorPath] = 'Enter a finite number within range.';
				else if (field === 'reps' && !Number.isSafeInteger(number)) errors[errorPath] = 'Reps must be a whole number.';
				else if (field === 'rpe' && (number < 6 || number > 10)) errors[errorPath] = 'RPE must be between 6 and 10.';
				else if (set.completed && required.includes(field) && field !== 'weight' && number <= 0) errors[errorPath] = `${FIELD_LABELS[field]} must be greater than zero.`;
				else if (changed) updatedSet[field] = number;
			}
			return updatedSet;
		});
		updatedRow.sets = builtSets.filter((set) => !dropped.has(set));
		return updatedRow;
	});
	// An exercise left with no set after that goes too (finish() does the same) — but
	// only when its sets were dropped: one emptied by hand already carries its own error.
	result.exercises = result.exercises.filter((row, i) => row.sets.length > 0 || draft.exercises[i].sets.length === 0);
	const completedLeft = result.exercises.some((row) => row.sets.some((set) => set.completed));
	if (draft.exercises.length && !completedLeft && !errors.exercises) {
		errors.exercises = 'Keep at least one completed set, or delete the workout from history.';
	}
	if (Object.keys(errors).length) return { ok: false, errors };
	if (result.startedAt !== original.startedAt || result.endedAt !== original.endedAt) return { ok: true, session: stripSessionHealth(result) };
	return { ok: true, session: result };
}

/** Stable optimistic-lock value. Device-local health backfill is independent of a user's edit. */
export function sessionEditFingerprint(session: WorkoutSession): string {
	const { updatedAt: _updatedAt, ...editable } = stripSessionHealth(session);
	function canonical(value: unknown): unknown {
		if (Array.isArray(value)) return value.map(canonical);
		if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
		return value;
	}
	return JSON.stringify(canonical(editable));
}

/** The zone the editor's wall-clock strings are written in. */
export function sessionEditTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
	} catch {
		return '';
	}
}

/**
 * A recovered draft holds wall-clock strings from the zone it was typed in. Restored
 * after the device changed zone, an UNTOUCHED time would no longer match the freshly
 * computed baseline, read as an edit, and silently move the workout by the offset
 * difference. So across a zone change the recovered times are replaced with the
 * stored ones — every other recovered field is kept. Returns true when it did so.
 */
export function resetDraftTimesForZone(
	recovered: SessionEditDraft,
	source: WorkoutSession,
	cachedZone: unknown,
	zone = sessionEditTimeZone()
): boolean {
	if (cachedZone === zone) return false;
	recovered.startedAtLocal = sessionTimeToLocal(source.startedAt);
	recovered.endedAtLocal = sessionTimeToLocal(source.endedAt);
	return true;
}

/** Persisted editor drafts are untrusted input (old app versions, manual storage edits). */
export function isSessionEditDraft(value: unknown): value is SessionEditDraft {
	if (!value || typeof value !== 'object') return false;
	const draft = value as SessionEditDraft;
	// `gym` may be missing: a draft cached before the field existed is still the user's
	// unsaved work (the page fills it in from the stored workout).
	if (draft.gym !== undefined && typeof draft.gym !== 'string') return false;
	if (!['title', 'note', 'startedAtLocal', 'endedAtLocal'].every((field) => typeof (value as Record<string, unknown>)[field] === 'string')) return false;
	if (!Array.isArray(draft.exercises)) return false;
	return draft.exercises.every((row) => {
		if (!row || typeof row !== 'object' || typeof row.key !== 'string' || typeof row.exerciseId !== 'string') return false;
		if (!Array.isArray(row.reservedIndices) || !row.reservedIndices.every((index) => Number.isSafeInteger(index) && index >= 0)) return false;
		if (!Array.isArray(row.sets)) return false;
		return row.sets.every((set) => !!set && typeof set === 'object' && typeof set.key === 'string' && Number.isSafeInteger(set.index) && set.index >= 0 && typeof set.completed === 'boolean' && (set.warmup === undefined || typeof set.warmup === 'boolean') && typeof set.note === 'string' && (set.perSide === undefined || typeof set.perSide === 'boolean') && SESSION_EDIT_NUMERIC_FIELDS.every((field) => typeof set[field] === 'string'));
	});
}
