// "The last few times you did this exercise" — the data behind the history pane on
// the workout screen (the left half of the unfolded iPhone Duo, a sheet everywhere
// else). Pure and framework-free: everything here is derived at read time from
// sessions already on the device; nothing is stored.
//
// Scope is the point of it. A template can stand for one gym, and the same machine
// at another gym is calibrated differently — 40 on one stack is not 40 on the next.
// So by default the history is THIS TEMPLATE's sessions only, where the numbers are
// comparable; all workouts are the fallback (a template never run with this exercise
// yet, a quick-log session) and an explicit choice otherwise.
//
// Since gyms exist (gyms.ts) the calibration question has a real answer: when the
// caller passes `gym` — it does so for a machine or cable exercise in a workout that
// names one — the comparable sessions are the ones AT THAT GYM (or naming no gym:
// unknown is not elsewhere), whichever template they came from, and the narrow scope
// is 'gym' instead of 'template'. That is also
// exactly the set of sessions the next target is computed from.
import type { Exercise, ID, LoggedSet, WorkoutSession } from '$lib/types';
import { gymKey, normalizeGym } from '$lib/gyms';
import { workSets } from '$lib/setKind';
import { est1RM } from '$lib/analytics';
import { countOf, exactKg, mmss } from '$lib/format';
import type { Suggestion } from '$lib/progression';

export type HistoryScope = 'template' | 'gym' | 'all';

export interface HistoryEntry {
	sessionId: ID;
	startedAt: string;
	/** completed sets only, in logged order; two blocks of the same exercise are joined */
	sets: LoggedSet[];
}

export interface ExerciseHistory {
	/** the scope actually shown — may differ from the one asked for (see exerciseHistory) */
	scope: HistoryScope;
	/** oldest → newest, at most `limit` */
	entries: HistoryEntry[];
	/** which narrow scope applies here: 'gym' when a gym was passed, else 'template' */
	narrow: 'template' | 'gym';
	/** sessions in the narrow scope that logged the exercise (0 when it has none) */
	narrowCount: number;
	/** sessions of this template that logged the exercise (0 without a template) */
	templateCount: number;
	/** every session that logged the exercise */
	allCount: number;
}

export interface HistoryOpts {
	templateId?: ID | null;
	/** the workout's gym, passed ONLY for an exercise that is tied to its gym */
	gym?: string;
	/** the user's explicit choice; omitted = the narrow scope when it has any history, else all */
	scope?: HistoryScope;
	limit?: number;
	/** the workout in progress, if it is already persisted */
	excludeSessionId?: ID;
}

/** What the formatters need to know about an exercise. */
export type ExerciseKind = Pick<Exercise, 'trackingType' | 'loadType' | 'cardioMetric'>;

const DEFAULT_LIMIT = 5;

export function exerciseHistory(
	sessions: WorkoutSession[],
	exerciseId: ID,
	opts: HistoryOpts = {}
): ExerciseHistory {
	const limit = opts.limit ?? DEFAULT_LIMIT;
	const templateId = opts.templateId ?? null;

	const gym = normalizeGym(opts.gym);
	const narrow: 'template' | 'gym' = gym ? 'gym' : 'template';

	const rows: { entry: HistoryEntry; templateId: ID | null; gym: string }[] = [];
	for (const s of sessions) {
		if (s.id === opts.excludeSessionId) continue;
		const sets = s.exercises
			.filter((le) => le.exerciseId === exerciseId)
			// working sets only: a warm-up is not what "last time" means (setKind.ts)
			.flatMap((le) => workSets(le.sets));
		if (!sets.length) continue;
		rows.push({
			entry: { sessionId: s.id, startedAt: s.startedAt, sets },
			templateId: s.sourceTemplateId ?? null,
			gym: gymKey(s.gym)
		});
	}
	rows.sort((a, b) => a.entry.startedAt.localeCompare(b.entry.startedAt));

	const inTemplate = templateId ? rows.filter((r) => r.templateId === templateId) : [];
	// this gym, plus sessions that name none — the same set "last time" is read from
	const atGym = gym ? rows.filter((r) => r.gym === gymKey(gym) || r.gym === '') : [];
	const inNarrow = narrow === 'gym' ? atGym : inTemplate;
	// The narrow scope is only ever shown when it has something to show: an explicit
	// "This template" / "This gym" carried over from the previous exercise must not
	// blank the pane for one that has never been logged there.
	let scope: HistoryScope = 'all';
	if (inNarrow.length > 0) {
		if (opts.scope !== 'all') scope = narrow;
	}
	const shown = scope === 'all' ? rows : inNarrow;

	return {
		scope,
		entries: shown.slice(-limit).map((r) => r.entry),
		narrow,
		narrowCount: inNarrow.length,
		templateCount: inTemplate.length,
		allCount: rows.length
	};
}

const isLoaded = (ex: ExerciseKind) => ex.trackingType === 'weight_reps' && ex.loadType !== 'bodyweight';

/** One logged set as a table cell: "17.5×10", "12" (bodyweight reps), "01:30", "2000m". */
export function setLabel(set: LoggedSet, ex: ExerciseKind): string {
	if (ex.trackingType === 'time_hold') return mmss(set.durationSec ?? 0);
	if (ex.trackingType === 'cardio') {
		if (ex.cardioMetric === 'distance') return `${Math.round(set.distanceMeters ?? 0)}m`;
		return mmss(set.timeSec ?? 0);
	}
	if (ex.loadType === 'bodyweight') return String(set.reps ?? 0);
	return `${exactKg(set.weight ?? 0)}×${set.reps ?? 0}`;
}

/** How good a set was, comparable within one exercise — picks the best set. */
export function setScore(set: LoggedSet, ex: ExerciseKind): number {
	if (ex.trackingType === 'time_hold') return set.durationSec ?? 0;
	if (ex.trackingType === 'cardio') {
		return ex.cardioMetric === 'distance' ? (set.distanceMeters ?? 0) : (set.timeSec ?? 0);
	}
	if (ex.loadType === 'bodyweight') return set.reps ?? 0;
	return est1RM(set.weight ?? 0, set.reps ?? 0);
}

/**
 * The one number a session contributes to the trend line. For a loaded lift that is
 * the heaviest weight moved — the thing a per-gym history is for — not e1RM, which
 * would wobble with every rep and hide a plain "the stack went up".
 */
export function entryTrendValue(entry: HistoryEntry, ex: ExerciseKind): number {
	if (isLoaded(ex)) return Math.max(0, ...entry.sets.map((s) => s.weight ?? 0));
	const top = Math.max(0, ...entry.sets.map((s) => setScore(s, ex)));
	// cardio time reads in minutes; one decimal keeps the dot labels short
	if (ex.trackingType === 'cardio' && ex.cardioMetric !== 'distance') return Math.round(top / 6) / 10;
	return top;
}

export function trendCaption(ex: ExerciseKind): string {
	if (ex.trackingType === 'time_hold') return 'Longest hold, seconds';
	if (ex.trackingType === 'cardio') return ex.cardioMetric === 'distance' ? 'Distance, metres' : 'Time, minutes';
	if (ex.loadType === 'bodyweight') return 'Most reps in a set';
	return 'Top weight, kg';
}

/** The best set across the shown sessions, spelled out: "17.5 kg × 9". Null when empty. */
export function bestSet(entries: HistoryEntry[], ex: ExerciseKind): { label: string; startedAt: string } | null {
	let best: { set: LoggedSet; startedAt: string; score: number } | null = null;
	for (const e of entries) {
		for (const set of e.sets) {
			const score = setScore(set, ex);
			// >= : entries run oldest → newest, so a tie goes to the most recent session
			if (!best || score >= best.score) best = { set, startedAt: e.startedAt, score };
		}
	}
	if (!best) return null;
	const s = best.set;
	let label = setLabel(s, ex);
	if (isLoaded(ex)) label = `${exactKg(s.weight ?? 0)} kg × ${s.reps ?? 0}`;
	else if (ex.trackingType === 'weight_reps') label = countOf(s.reps ?? 0, 'rep');
	else if (ex.trackingType === 'cardio' && ex.cardioMetric === 'distance') label = `${Math.round(s.distanceMeters ?? 0)} m`;
	return { label, startedAt: best.startedAt };
}

/** Auto-progression's next target as a short value: "17.5 kg", "11 reps", "01:35". */
export function nextTargetLabel(sg: Suggestion | null | undefined): string {
	if (!sg) return '';
	const one = (t: { weight?: number; reps?: number; durationSec?: number }): string => {
		if (t.weight != null) return `${exactKg(t.weight)} kg`;
		if (t.reps != null) return countOf(t.reps, 'rep');
		if (t.durationSec != null) return mmss(t.durationSec);
		return '';
	};
	// A template exercise carries one target PER SET (nextSets) and none of the
	// exercise-wide fields; show one value when the sets agree, else each in order.
	if (sg.nextSets) {
		const training = sg.nextSets.filter((t) => !t.warmup); // a warm-up row is not the target
		const labels = training.map(one);
		if (!labels.some((l) => l !== '')) return '';
		if (labels.every((l) => l === labels[0])) return labels[0];
		return labels.map((l) => (l === '' ? '—' : l.replace(/ (kg|reps?)$/, ''))).join(' / ') + unitSuffix(training);
	}
	return one({ weight: sg.nextWeight, reps: sg.nextReps, durationSec: sg.nextDurationSec });
}

function unitSuffix(sets: { weight?: number; reps?: number }[]): string {
	if (sets.some((t) => t.weight != null)) return ' kg';
	if (sets.some((t) => t.reps != null)) return ' reps';
	return '';
}

/** Column header for one session: "7 Oct". The year is added once it is not this one. */
export function shortDay(iso: string, now: Date = new Date()): string {
	const d = new Date(iso);
	if (!Number.isFinite(d.getTime())) return '';
	const label = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
	return d.getFullYear() === now.getFullYear() ? label : `${label} ${String(d.getFullYear()).slice(2)}`;
}
