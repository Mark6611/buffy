// One template exercise as one line: "4 × 10 · 12kg ×2", "3 × 00:45 hold". Shared by
// the template screen and the template preview pane, so the two cannot drift apart.
import type { Exercise, TemplateExercise } from '$lib/types';
import { countOf, exactKg, mmss } from '$lib/format';
import { isWarmup } from '$lib/setKind';

export function plannedLine(te: TemplateExercise, ex: Exercise | undefined): string {
	if (!ex) return '';
	// The line describes the WORKING sets. Warm-ups come first in the list, so reading
	// set 1 would print the ramp-up's numbers as the routine's ("5 × 8 · 40kg").
	const work = te.plannedSets.filter((ps) => !isWarmup(ps));
	const warm = te.plannedSets.length - work.length;
	const also = warm ? ` + ${countOf(warm, 'warm-up')}` : '';
	const n = work.length;
	const p = work[0] ?? {};
	if (ex.trackingType === 'cardio') return 'cardio · log-only';
	if (!n) return warm ? countOf(warm, 'warm-up') : '';
	if (ex.trackingType === 'time_hold') return `${n} × ${mmss(p.targetDurationSec ?? 0)} hold${also}`;
	// a template can legitimately carry no target weight (the editor no longer invents
	// one) — print the reps alone rather than a bare "· kg"
	const w = exactKg(p.targetWeight);
	return `${n} × ${p.targetReps}${w ? ` · ${w}kg${ex.loadType === 'per_side' ? ' ×2' : ''}` : ''}${also}`;
}
