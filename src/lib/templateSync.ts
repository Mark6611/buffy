// Syncing a finished workout back into its source template (or saving a fresh
// one from a quick-log session). Pure and testable — the route wires these into
// repo.upsertTemplate; nothing here touches storage directly.
import type { Exercise, LoggedExercise, PlannedSet, SupersetGroup, Template, TemplateExercise, WorkoutSession } from '$lib/types';
import { newId } from '$lib/id';
import { normalizeGym, planWeightsApply } from '$lib/gyms';
import { isWarmup, pairWithPlan } from '$lib/setKind';

/**
 * The rest one logged set was PLANNED to get in the workout, and whether the user typed
 * it into the list there (workout.setPlannedRest). The logged set itself only knows the
 * rest that was taken. Parallel to the finished session's exercises and sets
 * (FinishResult.rests); a workout opened later from History has none.
 */
export interface SetRest {
	sec: number | undefined;
	typed: boolean;
	/** The planned set it was started from. It stays with the set however the workout was
	 *  rearranged. Absent for a set the workout added. */
	from?: PlanRow;
}
/** A planned set, named so that it is still the same one after the template was edited
 *  while the workout ran: "the 2nd working set", not "row 2", which is a warm-up once a
 *  ladder was put in front. */
export interface PlanRow {
	/** position of the exercise in the template */
	ex: number;
	warmup: boolean;
	/** counted from 0 among the exercise's sets of that kind */
	nth: number;
}

/** The planned set behind each logged one, for its rest. `counted` (planRowOf) pairs by
 *  position, and is used only where the sets do not know themselves. */
function restRows(
	plan: Template | undefined,
	le: LoggedExercise,
	rests: readonly SetRest[],
	counted: readonly (PlannedSet | undefined)[]
): readonly (PlannedSet | undefined)[] {
	// a workout opened from History, an exercise swapped in, a snapshot of an older build
	if (!plan || !rests.some((r) => r.from)) return counted;
	return le.sets.map((_, i) => {
		const from = rests[i]?.from;
		if (!from) return undefined; // added during the workout: it keeps what it got there
		const tex = plan.exercises[from.ex];
		if (tex?.exerciseId !== le.exerciseId) return counted[i]; // rearranged meanwhile
		return tex.plannedSets.filter((p) => isWarmup(p) === from.warmup)[from.nth];
	});
}

/**
 * The rest a set gets in a template made from a workout: always a PLANNED one, never the
 * one taken. A rest taken says how the day went — a queue for the rack, a phone call, or
 * the four seconds between the last tick and Finish, which used to become "rest 0:04" in
 * the plan. In order: what the user typed in the list during the workout; what the
 * template plans for that set; what the workout gave a set the template never had (it
 * copies its neighbours'); the exercise's default.
 *
 * `row` is the set it was STARTED FROM where that is known (restRows), and only otherwise
 * the one found by counting: with the same exercise in twice and one of them skipped or
 * moved, or a set deleted, counting lands on another set's rest.
 */
function plannedRestFor(row: PlannedSet | undefined, rest: SetRest | undefined, ex: Exercise | undefined): number | undefined {
	if (rest?.typed) return rest.sec;
	if (row) return row.targetRestSec;
	return rest?.sec ?? ex?.defaultRestSec;
}

/** Map a finished session's logged (completed-only) sets into template shape. `rows` are
 *  the planned rows the sets were done for (planRowOf) in `plan`, where there is one. */
function loggedExerciseToTemplateExercise(
	le: LoggedExercise,
	exById: Map<string, Exercise>,
	rows: readonly (PlannedSet | undefined)[] = [],
	rests: readonly SetRest[] = [],
	plan?: Template
): TemplateExercise {
	const ex = exById.get(le.exerciseId);
	const planned = restRows(plan, le, rests, rows);
	const plannedSets: PlannedSet[] = le.sets.map((s, i) => ({
		targetReps: s.reps,
		targetWeight: s.weight,
		targetDurationSec: s.durationSec,
		targetTimeSec: s.timeSec,
		targetIncline: s.incline,
		targetSpeed: s.speed,
		// distance-mode cardio (erg/rower) logs metres directly — it is a first-class
		// target like reps or weight, so it has to survive the round trip back into
		// the template, not be silently dropped by "Update whole template".
		targetDistanceMeters: s.distanceMeters,
		targetRestSec: plannedRestFor(planned[i], rests[i], ex),
		// a warm-up stays a warm-up in the plan (absent key, not undefined, for the rest)
		...(isWarmup(s) ? { kind: 'warmup' as const } : {})
	}));
	return { exerciseId: le.exerciseId, groupId: le.groupId ?? null, setupNote: le.setupNote, plannedSets };
}

/** For each logged set (by position), the planned row it belongs to — the inverse of
 *  setKind.ts pairWithPlan, which decides the pairing. */
function planRowOf(plan: TemplateExercise | undefined, le: LoggedExercise): (PlannedSet | undefined)[] {
	if (!plan) return le.sets.map(() => undefined);
	const paired = pairWithPlan(plan.plannedSets, le.sets);
	return le.sets.map((set) => {
		const row = paired.indexOf(set);
		return row < 0 ? undefined : plan.plannedSets[row];
	});
}

/**
 * Was this exercise lifted on ANOTHER gym's equipment than the template's own? Then
 * its logged weights say nothing about the template's plan (gyms.ts): a 25 on the
 * other gym's cable stack must never overwrite the 40 planned for this one. Its reps,
 * times and structure are still the routine and sync as usual. An exercise the catalog
 * no longer has is treated as not gym-bound, as it always was.
 */
function weightsAreForeign(exerciseId: string, template: Template, session: WorkoutSession, exById?: Map<string, Exercise>): boolean {
	const ex = exById?.get(exerciseId);
	if (!ex) return false;
	return !planWeightsApply(ex, template.gym, session.gym);
}

function byOccurrence<T extends { exerciseId: string }>(rows: readonly T[]): Map<string, T[]> {
	const queues = new Map<string, T[]>();
	for (const row of rows) {
		const q = queues.get(row.exerciseId);
		if (q) q.push(row);
		else queues.set(row.exerciseId, [row]);
	}
	return queues;
}

/** "Replace template with this workout" — the exercise/set structure becomes exactly what
 *  was done this session. Superset groupings are preserved via the template's existing
 *  `groups` (workouts can only drop group members mid-session, never invent new ones).
 *  Rests stay as planned, or as typed in the workout's list (plannedRestFor) — in a
 *  superset that includes the members whose rest nothing times: ungrouping brings it back.
 *  A machine or cable exercise done at another gym keeps the template's own planned
 *  weights (see weightsAreForeign); a set the template never planned gets none. */
export function applyFullSync(template: Template, session: WorkoutSession, exById: Map<string, Exercise>, rests: readonly (readonly SetRest[])[] = []): Template {
	const planned = byOccurrence(template.exercises);
	const exercises = session.exercises.map((le, e) => {
		// the planned row each logged set was done for, exercise by exercise
		const rows = planRowOf(planned.get(le.exerciseId)?.shift(), le);
		const mapped = loggedExerciseToTemplateExercise(le, exById, rows, rests[e], template);
		if (!weightsAreForeign(le.exerciseId, template, session, exById)) return mapped;
		return {
			...mapped,
			plannedSets: mapped.plannedSets.map((ps, i) => ({ ...ps, targetWeight: rows[i]?.targetWeight }))
		};
	});
	return { ...template, exercises, updatedAt: new Date().toISOString() };
}

/** What "Update whole template" would do to the template, counted against what was
 *  logged. Pairs by occurrence order for the same reason applyWeightsOnlySync does —
 *  the same exercise can legitimately appear twice in one session. Weights lifted on
 *  another gym's machines are not a difference: no sync would write them. */
export interface TemplateDiff {
	droppedExercises: number;
	droppedSets: number;
	changed: boolean;
}
export function templateDiff(tpl: Template, s: WorkoutSession, exById?: Map<string, Exercise>): TemplateDiff {
	const queues = byOccurrence(s.exercises);
	let droppedExercises = 0;
	let droppedSets = 0;
	let changed = false;
	for (const tex of tpl.exercises) {
		const le = queues.get(tex.exerciseId)?.shift();
		if (!le) {
			droppedExercises++;
			droppedSets += tex.plannedSets.length;
			changed = true;
			continue;
		}
		// Counted by kind. A working set short or over is a difference; so is a warm-up the
		// plan does not have (one was marked or added today). A planned warm-up that was
		// SKIPPED is not: people skip ramp-ups, and offering to rewrite the template after
		// every such workout is the nag this sheet was cut back to avoid. With no warm-ups
		// on either side this is the plain length comparison it always was.
		const planWarm = tex.plannedSets.filter((ps) => isWarmup(ps)).length;
		const logWarm = le.sets.filter((set) => isWarmup(set)).length;
		const planWork = tex.plannedSets.length - planWarm;
		const logWork = le.sets.length - logWarm;
		droppedSets += Math.max(0, tex.plannedSets.length - le.sets.length);
		if (logWork !== planWork || logWarm > planWarm) changed = true;
		const foreign = weightsAreForeign(tex.exerciseId, tpl, s, exById);
		const paired = pairWithPlan(tex.plannedSets, le.sets);
		tex.plannedSets.forEach((ps, i) => {
			const set = paired[i];
			if (!set) return;
			const differs = [
				(set.reps ?? ps.targetReps) !== ps.targetReps,
				!foreign && (set.weight ?? ps.targetWeight) !== ps.targetWeight,
				(set.durationSec ?? ps.targetDurationSec) !== ps.targetDurationSec,
				(set.timeSec ?? ps.targetTimeSec) !== ps.targetTimeSec,
				(set.incline ?? ps.targetIncline) !== ps.targetIncline,
				(set.speed ?? ps.targetSpeed) !== ps.targetSpeed,
				(set.distanceMeters ?? ps.targetDistanceMeters) !== ps.targetDistanceMeters
			];
			if (differs.includes(true)) changed = true;
		});
	}
	// anything logged that the template doesn't have (added mid-workout) is a change too
	for (const q of queues.values()) if (q.length) changed = true;
	return { droppedExercises, droppedSets, changed };
}

/** "Update weights only" — touch numeric targets on sets that still exist in the
 *  template, matched by exercise + set index. Never changes the exercise list, set
 *  counts, rest targets, or grouping — those stay exactly as the template had them. */
export function applyWeightsOnlySync(template: Template, session: WorkoutSession, exById?: Map<string, Exercise>): Template {
	// The same exercise can appear twice in a session (the workout store allows
	// it), so pair by occurrence order — 1st template occurrence takes the 1st
	// session occurrence's numbers, 2nd takes the 2nd — never collapse by id.
	const queues = new Map<string, LoggedExercise[]>();
	for (const le of session.exercises) {
		const q = queues.get(le.exerciseId);
		if (q) q.push(le);
		else queues.set(le.exerciseId, [le]);
	}
	const exercises = template.exercises.map((tex) => {
		const le = queues.get(tex.exerciseId)?.shift();
		if (!le) return tex;
		// another gym's stack: take the reps, leave this gym's planned weights alone
		const foreign = weightsAreForeign(tex.exerciseId, template, session, exById);
		// Rows pair with logged sets of their OWN kind (setKind.ts pairWithPlan), so this
		// never turns a warm-up into a working set or back: which sets are warm-ups is the
		// routine's structure, and structure is "Update whole template"'s business.
		const paired = pairWithPlan(tex.plannedSets, le.sets);
		const plannedSets = tex.plannedSets.map((ps, i) => {
			const set = paired[i];
			if (!set) return ps;
			return {
				...ps,
				targetReps: set.reps ?? ps.targetReps,
				targetWeight: foreign ? ps.targetWeight : (set.weight ?? ps.targetWeight),
				targetDurationSec: set.durationSec ?? ps.targetDurationSec,
				targetTimeSec: set.timeSec ?? ps.targetTimeSec,
				targetIncline: set.incline ?? ps.targetIncline,
				targetSpeed: set.speed ?? ps.targetSpeed,
				targetDistanceMeters: set.distanceMeters ?? ps.targetDistanceMeters
			};
		});
		return { ...tex, plannedSets };
	});
	return { ...template, exercises, updatedAt: new Date().toISOString() };
}

/** Build a brand-new template from a finished quick-log session. */
export function buildTemplateFromSession(session: WorkoutSession, exById: Map<string, Exercise>, name: string, rests: readonly (readonly SetRest[])[] = []): Template {
	const now = new Date().toISOString();
	const built: Template = {
		id: newId(),
		name,
		exercises: session.exercises.map((le, e) => loggedExerciseToTemplateExercise(le, exById, [], rests[e])),
		groups: [], // quick-log never groups exercises today — no UI path creates a groupId
		createdAt: now,
		updatedAt: now
	};
	// the numbers were lifted there, so that is the gym this routine belongs to
	const gym = normalizeGym(session.gym);
	if (gym) built.gym = gym;
	return built;
}

/**
 * "Save as a new template" — fork a template-sourced workout into a SEPARATE
 * template and leave the source exactly as it was. The use case is a second gym:
 * same routine, but the machines are calibrated differently (or are different
 * machines), so the numbers and sometimes the exercises belong to that gym.
 *
 * The fork is the workout as logged — the same content "Replace template with this
 * workout" would write, minus the destruction. Superset groups survive when at least
 * two of their members were logged (one member alone is not a superset — the editor
 * prunes the same way), and they get FRESH ids so the two templates never share a
 * group identity. Cover image and notes carry over: it is a variant of that routine.
 */
export function forkTemplateFromSession(
	source: Template,
	session: WorkoutSession,
	exById: Map<string, Exercise>,
	name: string,
	rests: readonly (readonly SetRest[])[] = []
): Template {
	const now = new Date().toISOString();
	// A fork is the same routine with different numbers: its rests are the routine's
	// (plannedRestFor), paired by occurrence (the same exercise can appear twice) and then
	// by the row each set was done for — after skipped warm-ups, position 0 is the first
	// WORKING set and must not get a warm-up's rest.
	const planned = byOccurrence(source.exercises);
	const mapped = session.exercises.map((le, e) =>
		loggedExerciseToTemplateExercise(le, exById, planRowOf(planned.get(le.exerciseId)?.shift(), le), rests[e], source)
	);

	const members = new Map<string, number>();
	for (const e of mapped) if (e.groupId) members.set(e.groupId, (members.get(e.groupId) ?? 0) + 1);
	const freshId = new Map<string, string>();
	const groups: SupersetGroup[] = [];
	for (const [oldId, count] of members) {
		if (count < 2) continue;
		const id = newId();
		freshId.set(oldId, id);
		const original = source.groups.find((g) => g.id === oldId);
		// a group the source no longer lists: fall back to its first member's rest
		const fallbackRest = mapped.find((e) => e.groupId === oldId)?.plannedSets[0]?.targetRestSec ?? 60;
		groups.push({ id, restSec: original ? original.restSec : fallbackRest });
	}
	const exercises = mapped.map((e) => ({ ...e, groupId: e.groupId ? (freshId.get(e.groupId) ?? null) : null }));

	const fork: Template = { id: newId(), name, exercises, groups, createdAt: now, updatedAt: now };
	if (source.coverImage) fork.coverImage = source.coverImage;
	if (source.notes) fork.notes = source.notes;
	// A fork is "this routine, at this gym": it belongs where the workout was done,
	// falling back to the source's gym for a workout that names none.
	const gym = normalizeGym(session.gym) ?? normalizeGym(source.gym);
	if (gym) fork.gym = gym;
	return fork;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Is `name` already used by a live template? Two templates that read the same on the
 *  home screen defeat the point of forking one. */
export function templateNameTaken(name: string, existing: string[]): boolean {
	return existing.some((n) => sameName(n, name));
}

/** `base` when no template has it, else the first free "<base> (2)", "<base> (3)", …: two
 *  quick logs saved on one day were both offered the day's date as their name. */
export function freeTemplateName(base: string, existing: string[]): string {
	if (!templateNameTaken(base, existing)) return base;
	for (let n = 2; ; n++) {
		const candidate = `${base} (${n})`;
		if (!templateNameTaken(candidate, existing)) return candidate;
	}
}

/** First free name in the series "<base> copy", "<base> copy 2", "<base> copy 3", … */
export function suggestForkName(base: string, existing: string[]): string {
	const first = `${base} copy`;
	if (!templateNameTaken(first, existing)) return first;
	for (let n = 2; ; n++) {
		const candidate = `${first} ${n}`;
		if (!templateNameTaken(candidate, existing)) return candidate;
	}
}
