// Auto-progression suggestion logic — pure & framework-free so it's unit-testable.
import type { Exercise, LoggedSet, PlannedSet, ProgressionIncrements, Template, TemplateExercise, WorkoutSession } from '$lib/types';
import type { ReadinessBand } from '$lib/readiness';
import { countOf, exactKg } from '$lib/format';
import { isWarmup, pairWithPlan, workSets } from '$lib/setKind';
import { weightStepFor } from '$lib/weightStep';

export interface Suggestion {
	last: string;
	nextWeight?: number;
	nextReps?: number;
	nextDurationSec?: number;
	stepLabel: string;
	hit: boolean;
	/** True when reps were hit but we held the load anyway because recovery is low. */
	heldForRecovery?: boolean;
	/** Targets in template order; never spread one exercise-wide load across these.
	 *  A planned warm-up is in here too — it still needs its row filled — flagged so
	 *  that nothing reads it as a training target or adds a step to it. */
	nextSets?: NextSet[];
	/** The plan's targets were edited after the last session, so `nextSets` is the
	 *  plan exactly as written: that session was not an attempt at it. */
	planChanged?: boolean;
	/**
	 * Set when "last time" was at ANOTHER gym: this exercise is tied to its gym's
	 * equipment and has never been logged at the workout's gym (gyms.ts lastTimeFor).
	 * Holds that gym's name, '' when the session names none. The numbers are a place to
	 * start, lifted on different equipment — nothing is added to them.
	 */
	elsewhere?: string;
}

/** One row's target. `warmup` rows keep their own numbers and are never "the target". */
export type NextSet = Pick<LoggedSet, 'weight' | 'reps' | 'durationSec'> & { warmup?: true };

export interface SuggestionOpts {
	/**
	 * Today's readiness band (from lib/readiness). When 'strained', a would-be bump
	 * is held back — you hit your reps, but low recovery says don't add load today.
	 * Omitted/undefined ⇒ progression behaves exactly as before (recovery-agnostic).
	 */
	readiness?: ReadinessBand;
	/** Check the last performance against this plan, rather than catalog defaults. */
	plannedSets?: readonly PlannedSet[];
	/** A template may contain the same exercise more than once. */
	occurrence?: number;
	/** When this exercise's targets were last edited by hand in the template editor
	 *  (TemplateExercise.targetsEditedAt). Later than the last session ⇒ the plan wins. */
	planEditedAt?: string;
	/** See Suggestion.elsewhere — pass LastTime.elsewhere straight through. */
	elsewhere?: string;
	/** Never add a step: return where to START (the plan as written, filled from what
	 *  was lifted where it is blank). For filling rows when auto-progression is off. */
	hold?: boolean;
	/** The user's steps (Settings → Auto-progression): what a barbell, dumbbell or machine
	 *  exercise goes up by (weightStep.ts). Omitted ⇒ every exercise uses its own step. */
	increments?: ProgressionIncrements;
}

/**
 * Given an exercise and the most recent session that logged it, suggest the next
 * target. Double-progression: hit the target reps on all working sets → bump the
 * weight (or +1 rep for bodyweight, +5s for time-holds); otherwise hold. A
 * 'strained' readiness band holds the load even on a hit (see SuggestionOpts).
 */
export function computeSuggestion(
	ex: Exercise,
	last: WorkoutSession | undefined,
	opts: SuggestionOpts = {}
): Suggestion | null {
	if (!last) return null;
	// A block skipped last time is pruned at finish, so that session can hold fewer
	// occurrences than the template: fall back to the first rather than to nothing.
	const logged = last.exercises.filter((e) => e.exerciseId === ex.id);
	const le = logged[opts.occurrence ?? 0] ?? logged[0];
	if (!le) return null;
	// Training sets only: a warm-up neither earns nor loses a step, and it is not what
	// "last time" reports (setKind.ts). A session with only warm-ups logged says nothing.
	const working = workSets(le.sets);
	if (!working.length) return null;
	const done = le.sets.filter((s) => s.completed);

	if (ex.trackingType === 'cardio') return null;
	if (opts.elsewhere !== undefined) return firstTimeHere(suggestFrom(ex, last, working, done, opts, true), opts.elsewhere);
	return suggestFrom(ex, last, working, done, opts, opts.hold === true);
}

/** Another gym's numbers are shown as where to start; they earn and lose nothing here. */
function firstTimeHere(sg: Suggestion | null, elsewhere: string): Suggestion | null {
	if (!sg) return null;
	return { ...sg, hit: false, heldForRecovery: false, planChanged: undefined, stepLabel: 'start at', elsewhere };
}

function suggestFrom(
	ex: Exercise,
	last: WorkoutSession,
	/** completed training sets */
	working: LoggedSet[],
	/** every completed set, warm-ups included — the planned path fills their rows too */
	done: LoggedSet[],
	opts: SuggestionOpts,
	/** never add a step, whatever was hit (see firstTimeHere) */
	frozen: boolean
): Suggestion | null {
	// Low recovery and a first time at this gym both mean "do not add load today".
	const strained = opts.readiness === 'strained' || frozen;
	if (opts.plannedSets) {
		// ISO strings from toISOString() order lexically. No finish time ⇒ compare the start.
		const lastAt = last.endedAt ?? last.startedAt;
		const planWins = !!opts.planEditedAt && !!lastAt && opts.planEditedAt > lastAt;
		// Frozen: the plan as written (it is this gym's plan, or its weights were already
		// taken out by the caller), filled from the other gym only where it is blank.
		return plannedSuggestion(ex, working, done, opts.plannedSets, strained, planWins || frozen, opts.increments);
	}
	if (ex.trackingType === 'time_hold') {
		const lastDur = Math.max(...working.map((s) => s.durationSec ?? 0));
		// Not format.mmss() — that pads minutes to two digits ("00:45"); holds read as "0:45".
		const m = Math.floor(lastDur / 60);
		const r = lastDur % 60;
		const target = ex.defaultTargetDurationSec;
		// No target duration configured → the historical always-advance behavior.
		const hit = typeof target !== 'number' || lastDur >= target;
		const held = hit && strained;
		const advance = hit && !strained;
		return {
			last: `${m}:${String(r).padStart(2, '0')} hold`,
			nextDurationSec: advance ? lastDur + 5 : lastDur,
			stepLabel: advance ? '+5s' : held ? 'hold (recovery)' : 'hold',
			hit,
			heldForRecovery: held
		};
	}

	const targetReps = ex.defaultTargetReps ?? working[0].reps ?? 0;
	const hit = working.every((s) => (s.reps ?? 0) >= targetReps);
	const lastSet = working[working.length - 1];
	// Reps were earned, but low recovery says don't add load/reps today.
	const held = hit && strained;
	const advance = hit && !strained;

	if (ex.loadType === 'bodyweight') {
		return {
			last: countOf(lastSet.reps ?? 0, 'rep'),
			nextReps: advance ? targetReps + 1 : targetReps,
			stepLabel: advance ? '+1 rep' : held ? 'hold (recovery)' : 'hold',
			hit,
			heldForRecovery: held
		};
	}

	const step = weightStepFor(ex, opts.increments);
	const topWeight = Math.max(...working.map((s) => s.weight ?? 0));
	return {
		last: `${lastSet.reps ?? 0}×${exactKg(lastSet.weight)}kg${ex.loadType === 'per_side' ? ' ×2' : ''}`,
		nextWeight: advance ? increased(topWeight, step) : topWeight,
		stepLabel: advance ? `+${exactKg(step)}` : held ? 'hold (recovery)' : 'hold',
		hit,
		heldForRecovery: held
	};
}

/**
 * Per-set targets for a template exercise. Two rules, in this order:
 *
 *  1. The plan was edited by hand AFTER the last session (`planWins`): the plan is
 *     the target exactly as written — a deload, a new pyramid — and nothing is added
 *     to it, because that session was not an attempt at this plan.
 *  2. Otherwise each set builds on what was actually LIFTED at its own index, never
 *     on a plan the lifter has already outgrown: plan 80 kg, lifted 85 kg for every
 *     rep ⇒ 87.5 kg next, not 82.5. A template nobody updates after each workout
 *     would otherwise propose the same step forever. The plan is still the floor: a
 *     set done lighter than planned holds at the planned weight.
 *
 * Sets stay separate either way — a planned back-off set keeps its own, lighter load.
 * Sessions retain set.index when unchecked rows are pruned, so a missing row cannot
 * shift the following result onto another row's target.
 */
function plannedSuggestion(
	ex: Exercise,
	working: LoggedSet[],
	done: LoggedSet[],
	plan: readonly PlannedSet[],
	strained: boolean,
	planWins: boolean,
	increments: ProgressionIncrements | undefined
): Suggestion | null {
	if (!plan.length) return null;
	// Planned warm-ups are rows like any other — they are paired and filled by index —
	// but they are not targets: they take no part in "hit" and never get the step.
	// A plan of nothing but warm-ups has no target at all.
	if (plan.every((ps) => isWarmup(ps))) return null;
	// Row i of the plan ↔ the set that was done for it. Same kind on both sides, always
	// (setKind.ts pairWithPlan): by index for a workout run against this layout, in
	// order when it was not — a template that has since gained a ladder, most often.
	const paired = pairWithPlan(plan, done);
	const byIndex = { get: (i: number) => paired[i] };
	const uniqueIndices = new Set(done.map((set) => set.index)).size === done.length;
	const hold = ex.trackingType === 'time_hold';
	const bodyweight = ex.loadType === 'bodyweight';
	// A plan with no weight of its own inherits the lifted one. When that set was
	// skipped last time, take the nearest completed set rather than leaving a blank
	// that Accept would write into the row.
	const nearestWeight = (i: number): number | undefined => {
		let best: LoggedSet | undefined;
		for (const set of isWarmup(plan[i]) ? done.filter((s) => isWarmup(s)) : working) {
			if (set.weight == null || !Number.isFinite(set.weight)) continue;
			if (!best || Math.abs(set.index - i) < Math.abs(best.index - i)) best = set;
		}
		return best?.weight;
	};
	const targets = plan.map((ps, i) => ({
		weight: ps.targetWeight ?? byIndex.get(i)?.weight ?? nearestWeight(i),
		reps: ps.targetReps ?? ex.defaultTargetReps ?? byIndex.get(i)?.reps,
		durationSec: ps.targetDurationSec ?? ex.defaultTargetDurationSec ?? byIndex.get(i)?.durationSec
	}));
	const lastSet = working[working.length - 1];
	const lastLabel = hold
		? `${Math.floor((lastSet.durationSec ?? 0) / 60)}:${String((lastSet.durationSec ?? 0) % 60).padStart(2, '0')} hold`
		: bodyweight
			? countOf(lastSet.reps ?? 0, 'rep')
			: `${lastSet.reps ?? 0}×${exactKg(lastSet.weight)}kg${ex.loadType === 'per_side' ? ' ×2' : ''}`;
	const metric = (v: Pick<LoggedSet, 'weight' | 'reps' | 'durationSec'> | undefined): number | undefined =>
		hold ? v?.durationSec : bodyweight ? v?.reps : v?.weight;
	const asTarget = (value: number | undefined): NextSet =>
		hold ? { durationSec: value } : bodyweight ? { reps: value } : { weight: value };
	/** A planned warm-up row: its own numbers as planned (else as last done), no step. */
	const warmupTarget = (i: number): NextSet => ({ ...asTarget(increased(metric(targets[i]), 0)), warmup: true });

	if (planWins) {
		return {
			last: lastLabel,
			nextSets: targets.map((target, i) => (isWarmup(plan[i]) ? warmupTarget(i) : asTarget(increased(metric(target), 0)))),
			hit: false,
			heldForRecovery: false,
			planChanged: true,
			stepLabel: 'new plan'
		};
	}

	const hit = uniqueIndices && targets.every((target, i) => {
		if (isWarmup(plan[i])) return true; // not a target
		const set = byIndex.get(i);
		if (!set) return false;
		if (hold) return meetsTarget(set.durationSec, target.durationSec);
		if (!meetsTarget(set.reps, target.reps)) return false;
		if (bodyweight) return true;
		// Meeting the reps at a lighter load does not earn an increase on a heavier plan.
		return meetsTarget(set.weight, target.weight);
	});
	const advance = hit && !strained;
	const step = hold ? 5 : bodyweight ? 1 : weightStepFor(ex, increments);
	const nextSets = targets.map((target, i) => {
		if (isWarmup(plan[i])) return warmupTarget(i);
		const planned = metric(target);
		const lifted = metric(byIndex.get(i));
		const liftedOk = lifted != null && Number.isFinite(lifted);
		const base = planned == null || !Number.isFinite(planned) ? (liftedOk ? lifted : undefined) : liftedOk ? Math.max(planned, lifted) : planned;
		return asTarget(increased(base, advance ? step : 0));
	});
	return {
		last: lastLabel,
		nextSets,
		hit,
		heldForRecovery: hit && strained,
		stepLabel: advance ? `+${exactKg(step)}${hold ? 's' : bodyweight ? ' rep' : ''}` : hit && strained ? 'hold (recovery)' : 'hold'
	};
}

function meetsTarget(actual: number | undefined, target: number | undefined): boolean {
	return actual != null && target != null && Number.isFinite(actual) && Number.isFinite(target) && target >= 0 && actual >= target;
}

function increased(value: number | undefined, step: number): number | undefined {
	if (value == null || !Number.isFinite(value)) return undefined;
	return Math.round((value + step) * 1000) / 1000;
}

/** "8×40kg", plus where it was lifted when that was another gym. */
export function suggestionLastLabel(sg: Suggestion): string {
	if (sg.elsewhere === undefined) return sg.last;
	return sg.elsewhere === '' ? `${sg.last} elsewhere` : `${sg.last} at ${sg.elsewhere}`;
}

/** How last time went against its target, in the words the two screens use. */
export function suggestionVerdict(sg: Suggestion, form: 'workout' | 'review'): string {
	if (sg.elsewhere !== undefined) return form === 'workout' ? 'first time at this gym →' : 'first time at this gym';
	if (sg.planChanged) return form === 'workout' ? 'plan changed →' : 'plan changed since';
	if (sg.hit) return form === 'workout' ? 'hit target →' : 'hit target';
	return form === 'workout' ? 'aim again' : 'missed — aim again';
}

/** The hand-set numbers auto-progression compares against: the WORKING sets' targets,
 *  in order. Warm-up rows are not targets, so adding a ladder, or changing a ramp-up
 *  weight, is not "a new plan" — that would throw away the step the last workout
 *  earned, once for every exercise given warm-ups. Turning a working set into a
 *  warm-up does change it: there is one working set fewer. */
function targetSignature(te: TemplateExercise): string {
	return JSON.stringify(
		te.plannedSets.filter((ps) => !isWarmup(ps)).map((ps) => [ps.targetWeight ?? null, ps.targetReps ?? null, ps.targetDurationSec ?? null])
	);
}

/**
 * Stamp every exercise of `draft` whose weight / reps / hold targets differ from the
 * template as it was loaded (`original`; null for a brand-new template). Called by the
 * template editor on save — the one place targets change by hand. Exercises pair by
 * occurrence order, the way the workout store pairs them. Mutates `draft`.
 */
export function stampEditedTargets(draft: Template, original: Template | null, now: string): void {
	const queues = new Map<string, TemplateExercise[]>();
	for (const te of original?.exercises ?? []) {
		const q = queues.get(te.exerciseId);
		if (q) q.push(te);
		else queues.set(te.exerciseId, [te]);
	}
	for (const te of draft.exercises) {
		const before = queues.get(te.exerciseId)?.shift();
		if (!before) {
			te.targetsEditedAt = now;
			continue;
		}
		if (targetSignature(before) !== targetSignature(te)) te.targetsEditedAt = now;
	}
}

/** Apply only the corresponding proposal, and never change a completed record. */
export function applySuggestion(sets: LoggedSet[], suggestion: Suggestion): void {
	sets.forEach((set, i) => {
		if (set.completed) return;
		// One exercise-wide target (an exercise with no plan) is the WORKING weight: it
		// must not be written over a row the user marked as a warm-up.
		if (!suggestion.nextSets && isWarmup(set)) return;
		const target = suggestion.nextSets ? suggestion.nextSets[i] : {
			weight: suggestion.nextWeight, reps: suggestion.nextReps, durationSec: suggestion.nextDurationSec
		};
		if (!target) return;
		if (target.weight != null) set.weight = target.weight;
		if (target.reps != null) set.reps = target.reps;
		if (target.durationSec != null) set.durationSec = target.durationSec;
	});
}

/** The preview and logger display the same per-set targets that Start applies. */
export function suggestionTargetLabel(suggestion: Suggestion): string {
	const sets = suggestion.nextSets?.filter((set) => !set.warmup) ?? [{ weight: suggestion.nextWeight, reps: suggestion.nextReps, durationSec: suggestion.nextDurationSec }];
	const labels = sets.map((set) => set.weight != null ? `${exactKg(set.weight)}kg` : set.reps != null ? countOf(set.reps, 'rep') : set.durationSec != null ? `${set.durationSec}s` : '—');
	return labels.every((label) => label === labels[0]) ? labels[0] ?? '' : labels.join(' / ');
}

/**
 * The load anchor the two primers and the suggestion all share: the heaviest
 * COMPLETED set (or longest completed hold) of the last session that logged this
 * exercise. null when there is nothing to anchor on — no session, no completed
 * sets, a bodyweight or cardio exercise, or a zero load.
 *
 * One definition on purpose. The template editor and the live workout used to
 * hand-roll this separately, and "agree today" is not a guarantee.
 */
export function topCompletedLoad(
	ex: Exercise,
	last: WorkoutSession | undefined
): { weight?: number; durationSec?: number } | null {
	if (!last) return null;
	// the heaviest TRAINING set: a warm-up is lighter by design and is not the anchor
	const done = workSets(last.exercises.find((e) => e.exerciseId === ex.id)?.sets ?? []);
	if (!done?.length) return null;
	if (ex.trackingType === 'weight_reps') {
		if (ex.loadType === 'bodyweight') return null;
		const weight = Math.max(0, ...done.map((s) => s.weight ?? 0));
		return weight ? { weight } : null;
	}
	if (ex.trackingType === 'time_hold') {
		const durationSec = Math.max(0, ...done.map((s) => s.durationSec ?? 0));
		return durationSec ? { durationSec } : null;
	}
	return null;
}
