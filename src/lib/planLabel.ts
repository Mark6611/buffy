// What the suggestions screen (template → Auto-Progression) says about one exercise.
//
// With auto-progression on, a row proposes the next target. With it off, Start puts the
// plan in the rows and nothing else — but the screen went on offering "+2.5" and "Accept
// all & Start", which Start then ignored. So a row is described here, for both, by what
// Start will really do. Plain .ts so that tests can pin it.
import type { Exercise, PlannedSet, TemplateExercise, WorkoutSession } from '$lib/types';
import { setLabel } from '$lib/exerciseHistory';
import { countOf, exactKg, mmss } from '$lib/format';
import { suggestionLastLabel, suggestionTargetLabel, suggestionVerdict, type Suggestion } from '$lib/progression';
import { isWarmup, workSets } from '$lib/setKind';

const allSame = (values: readonly unknown[]): boolean => values.every((v) => v === values[0]);

/** One cardio set's planned numbers: "10:00 · 6% · 6 km/h", "2000 m · 08:00". '' = none. */
function cardioLabel(ps: PlannedSet, ex: Pick<Exercise, 'cardioMetric'>): string {
	const parts: string[] = [];
	if (ex.cardioMetric === 'distance') {
		if (ps.targetDistanceMeters) parts.push(`${Math.round(ps.targetDistanceMeters)} m`);
		if (ps.targetTimeSec) parts.push(mmss(ps.targetTimeSec));
		return parts.join(' · ');
	}
	if (ps.targetTimeSec) parts.push(mmss(ps.targetTimeSec));
	if (ps.targetIncline) parts.push(`${exactKg(ps.targetIncline)}%`);
	if (ps.targetSpeed) parts.push(`${exactKg(ps.targetSpeed)} km/h`);
	return parts.join(' · ');
}

/** The working sets' weights and reps in as few words as say all of them. */
function loadLabel(work: readonly PlannedSet[], x2: string): string {
	const n = work.length;
	const reps = work.map((ps) => ps.targetReps);
	const weights = work.map((ps) => exactKg(ps.targetWeight));
	const weighted = weights.some((w) => w !== '');
	const kgs = (allSame(weights) ? weights.slice(0, 1) : weights).map((w) => (w === '' ? '—' : `${w}kg`)).join(' / ');
	if (allSame(reps)) {
		const count = reps[0] == null ? countOf(n, 'set') : `${n} × ${reps[0]}`;
		return weighted ? `${count} · ${kgs}${x2}` : count;
	}
	const each = work.map((ps, i) => {
		if (ps.targetReps == null) return weights[i] === '' ? '—' : `${weights[i]}kg`;
		return weights[i] === '' ? countOf(ps.targetReps, 'rep') : `${ps.targetReps}×${weights[i]}kg`;
	});
	return each.join(' / ') + (weighted ? x2 : '');
}

/**
 * The plan of one template exercise as Start will put it in the rows. For a flat plan it
 * is the template screen's own line ("4 × 8 · 40kg", templateLine.ts); where the sets
 * differ that line gives only the first, and this one gives each: "3 × 5 · 10kg / 12kg /
 * 14kg", "12×40kg / 10×45kg". A blank stays blank — Start fills nothing in. '' when
 * nothing is planned.
 */
export function planLabel(te: Pick<TemplateExercise, 'plannedSets'>, ex: Exercise): string {
	const work = te.plannedSets.filter((ps) => !isWarmup(ps));
	const warm = te.plannedSets.length - work.length;
	if (!work.length) return warm ? countOf(warm, 'warm-up') : '';
	const also = warm ? ` + ${countOf(warm, 'warm-up')}` : '';
	const n = work.length;
	if (ex.trackingType === 'cardio') {
		const each = work.map((ps) => cardioLabel(ps, ex));
		if (each.every((label) => label === '')) return '';
		if (!allSame(each)) return each.map((label) => label || '—').join(' / ');
		return n === 1 ? each[0] : `${n} × ${each[0]}`;
	}
	if (ex.trackingType === 'time_hold') {
		const each = work.map((ps) => (ps.targetDurationSec ? mmss(ps.targetDurationSec) : '—'));
		if (each.every((label) => label === '—')) return countOf(n, 'set') + also;
		return (allSame(each) ? `${n} × ${each[0]}` : each.join(' / ')) + ' hold' + also;
	}
	return loadLabel(work, ex.loadType === 'per_side' ? ' ×2' : '') + also;
}

/** One exercise on the suggestions screen, in words. */
export interface SuggestionRow {
	/** "last: 8×40kg · hit target", "last: 8×40kg", "no history yet" */
	last: string;
	/** Tick: every planned set met its target last time. Never with auto-progression off. */
	hit: boolean;
	/** The numbers Start will put in the rows. '' = nothing planned. */
	target: string;
	/** What the numbers are: "+2.5", "hold weight", "as planned". '' = nothing to add. */
	note: string;
	/** The target still depends on today's recovery, which is not known yet: a step may
	 *  become a hold. The screen must not show the number as settled. */
	pending: boolean;
}

/**
 * Describe one exercise.
 *
 * `sg` is its suggestion, null when it has none: never logged, or cardio, which has no
 * target to progress (its last time is still a last time, hence `last`). Without a
 * suggestion Start uses the plan, so the plan is what the row shows.
 */
export function suggestionRow(
	te: Pick<TemplateExercise, 'plannedSets'>,
	ex: Exercise,
	sg: Suggestion | null,
	last: WorkoutSession | undefined,
	opts: { auto: boolean; bandKnown: boolean; occurrence?: number }
): SuggestionRow {
	if (!sg) {
		const target = planLabel(te, ex);
		// the treadmill to warm up and again to finish: each row its own last time
		const blocks = last?.exercises.filter((le) => le.exerciseId === ex.id) ?? [];
		const block = blocks[opts.occurrence ?? 0] ?? blocks[0];
		const done = ex.trackingType === 'cardio' ? workSets(block?.sets ?? []) : [];
		return {
			last: done.length ? `last: ${setLabel(done[done.length - 1], ex)}` : 'no history yet',
			hit: false,
			target,
			// with the switch off every row is the plan, and the screen says so once, at the top
			note: opts.auto && target ? 'as planned' : '',
			pending: false
		};
	}
	const lastTime = `last: ${suggestionLastLabel(sg)}`;
	if (!opts.auto) return { last: lastTime, hit: false, target: planLabel(te, ex), note: '', pending: false };
	return {
		last: `${lastTime} · ${suggestionVerdict(sg, 'review')}`,
		hit: sg.hit,
		target: suggestionTargetLabel(sg),
		note: sg.stepLabel === 'hold' ? 'hold weight' : sg.stepLabel,
		// low recovery only ever takes a step away, and only a hit earns one
		pending: sg.hit && !opts.bandKnown
	};
}
