// Syncing a finished workout back into its source template (or saving a fresh
// one from a quick-log session). Pure and testable — the route wires these into
// repo.upsertTemplate; nothing here touches storage directly.
import type { Exercise, LoggedExercise, PlannedSet, SupersetGroup, Template, TemplateExercise, WorkoutSession } from '$lib/types';
import { newId } from '$lib/id';
import { normalizeGym, planWeightsApply } from '$lib/gyms';
import { isWarmup } from '$lib/setKind';

/** Map a finished session's logged (completed-only) sets into template shape.
 *  Rest target prefers what was actually taken; falls back to the exercise's
 *  default for sets that never triggered a rest (e.g. mid-superset-round). */
function loggedExerciseToTemplateExercise(le: LoggedExercise, exById: Map<string, Exercise>): TemplateExercise {
	const ex = exById.get(le.exerciseId);
	const plannedSets: PlannedSet[] = le.sets.map((s) => ({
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
		targetRestSec: s.restTakenSec ?? ex?.defaultRestSec,
		// a warm-up stays a warm-up in the plan (absent key, not undefined, for the rest)
		...(isWarmup(s) ? { kind: 'warmup' as const } : {})
	}));
	return { exerciseId: le.exerciseId, groupId: le.groupId ?? null, setupNote: le.setupNote, plannedSets };
}

/**
 * The logged set that belongs to planned set `i`. finish() drops unticked rows but
 * keeps each survivor's set.index, so a skipped MIDDLE set leaves e.g. indices [0, 2]:
 * pairing by array position would hand set 3's numbers to planned set 2. Pair by
 * index; fall back to position only for a record whose indices are not unique.
 */
export function loggedSetAt(le: LoggedExercise, i: number): LoggedExercise['sets'][number] | undefined {
	const unique = new Set(le.sets.map((s) => s.index)).size === le.sets.length;
	return unique ? le.sets.find((s) => s.index === i) : le.sets[i];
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

/** "Update whole template" — replace the exercise/set structure with exactly what was
 *  done this session. Superset groupings are preserved via the template's existing
 *  `groups` (workouts can only drop group members mid-session, never invent new ones).
 *  A machine or cable exercise done at another gym keeps the template's own planned
 *  weights (see weightsAreForeign); a set the template never planned gets none. */
export function applyFullSync(template: Template, session: WorkoutSession, exById: Map<string, Exercise>): Template {
	const planned = byOccurrence(template.exercises);
	return {
		...template,
		exercises: session.exercises.map((le) => {
			const mapped = loggedExerciseToTemplateExercise(le, exById);
			const plan = planned.get(le.exerciseId)?.shift();
			if (!weightsAreForeign(le.exerciseId, template, session, exById)) return mapped;
			return {
				...mapped,
				plannedSets: mapped.plannedSets.map((ps, i) => ({ ...ps, targetWeight: plan?.plannedSets[le.sets[i].index]?.targetWeight }))
			};
		}),
		updatedAt: new Date().toISOString()
	};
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
		if (le.sets.length !== tex.plannedSets.length) {
			droppedSets += Math.max(0, tex.plannedSets.length - le.sets.length);
			changed = true;
		}
		const foreign = weightsAreForeign(tex.exerciseId, tpl, s, exById);
		tex.plannedSets.forEach((ps, i) => {
			const set = loggedSetAt(le, i);
			if (!set) return;
			const differs = [
				isWarmup(set) !== isWarmup(ps), // re-marked as a warm-up, or as a working set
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
		const plannedSets = tex.plannedSets.map((ps, i) => {
			const set = loggedSetAt(le, i);
			if (!set) return ps;
			// Whether a set is a warm-up is a property of that set, not of the routine's
			// structure, so "weights only" carries it: a set re-marked mid-workout would
			// otherwise be judged against a working target forever.
			const { kind: _kind, ...rest } = ps;
			return {
				...rest,
				...(isWarmup(set) ? { kind: 'warmup' as const } : {}),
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
export function buildTemplateFromSession(session: WorkoutSession, exById: Map<string, Exercise>, name: string): Template {
	const now = new Date().toISOString();
	const built: Template = {
		id: newId(),
		name,
		exercises: session.exercises.map((le) => loggedExerciseToTemplateExercise(le, exById)),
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
	name: string
): Template {
	const now = new Date().toISOString();
	// Rest targets come from the SOURCE plan, not from what was taken today. The shared
	// mapping prefers restTakenSec, and finish() stamps the still-running rest onto the
	// last set logged — so finishing four seconds after the final tick made "rest 4s"
	// the plan, and the fork's next run went red four seconds after that set. A fork is
	// the same routine with different numbers: its rests are the routine's. Paired by
	// occurrence order (the same exercise can appear twice), then by set index; a set
	// or an exercise the source never planned keeps what the mapping gave it.
	const planned = new Map<string, TemplateExercise[]>();
	for (const te of source.exercises) {
		const q = planned.get(te.exerciseId);
		if (q) q.push(te);
		else planned.set(te.exerciseId, [te]);
	}
	const mapped = session.exercises.map((le) => {
		const m = loggedExerciseToTemplateExercise(le, exById);
		const plan = planned.get(le.exerciseId)?.shift();
		if (!plan) return m;
		return {
			...m,
			plannedSets: m.plannedSets.map((ps, i) => {
				const rest = plan.plannedSets[i]?.targetRestSec;
				return rest == null ? ps : { ...ps, targetRestSec: rest };
			})
		};
	});

	const members = new Map<string, number>();
	for (const e of mapped) if (e.groupId) members.set(e.groupId, (members.get(e.groupId) ?? 0) + 1);
	const freshId = new Map<string, string>();
	const groups: SupersetGroup[] = [];
	for (const [oldId, count] of members) {
		if (count < 2) continue;
		const id = newId();
		freshId.set(oldId, id);
		const original = source.groups.find((g) => g.id === oldId);
		// a group the source no longer lists: fall back to the rest its first member took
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

/** First free name in the series "<base> copy", "<base> copy 2", "<base> copy 3", … */
export function suggestForkName(base: string, existing: string[]): string {
	const first = `${base} copy`;
	if (!templateNameTaken(first, existing)) return first;
	for (let n = 2; ; n++) {
		const candidate = `${first} ${n}`;
		if (!templateNameTaken(candidate, existing)) return candidate;
	}
}
