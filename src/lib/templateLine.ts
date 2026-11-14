// One template exercise as one line: "4 × 10 · 12kg ×2", "3 × 00:45 hold". Shared by
// the template screen and the template preview pane, so the two cannot drift apart.
import type { Exercise, TemplateExercise } from '$lib/types';
import { kg, mmss } from '$lib/format';

export function plannedLine(te: TemplateExercise, ex: Exercise | undefined): string {
	if (!ex) return '';
	const n = te.plannedSets.length;
	const p = te.plannedSets[0] ?? {};
	if (ex.trackingType === 'time_hold') return `${n} × ${mmss(p.targetDurationSec ?? 0)} hold`;
	if (ex.trackingType === 'cardio') return 'cardio · log-only';
	// a template can legitimately carry no target weight (the editor no longer invents
	// one) — print the reps alone rather than a bare "· kg"
	const w = kg(p.targetWeight);
	return `${n} × ${p.targetReps}${w ? ` · ${w}kg${ex.loadType === 'per_side' ? ' ×2' : ''}` : ''}`;
}
