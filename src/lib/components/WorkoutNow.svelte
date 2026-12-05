<script lang="ts">
	// The rest countdown in type you can read from across a bench, plus what comes
	// next — the top of the workout's reference pane.
	//
	// Unfolded (side by side) it appears only while resting, above the exercise
	// history. In the tabletop pose (half-folded, standing on a surface) it is the
	// raised half's whole job, so there it also shows between rests, as "Next".
	//
	// Display only. The rest banner in the workout column keeps every control and
	// owns the countdown's announcements, so the countdown here is a second rendering
	// of numbers already spoken and is hidden from assistive tech. The "Next" line is
	// NOT hidden: nothing else on the screen says it in one piece.
	import { workout } from '$lib/stores/workout.svelte';
	import { mmss } from '$lib/format';
	import { nextOpenSet, plannedSetLabel } from '$lib/workoutNow';
	import { isWarmup, setNames } from '$lib/setKind';

	const resting = $derived(workout.restForSet != null);
	const next = $derived.by(() => {
		const list = workout.session?.exercises ?? [];
		const at = nextOpenSet(list, workout.activeEx, workout.activeSet);
		if (!at) return null;
		const ex = workout.meta[at.ex];
		if (!ex) return null;
		const sets = list[at.ex].sets;
		// "warm-up 1" or "set 2/3": working sets are counted among themselves (setKind.ts)
		const names = setNames(sets);
		const warm = isWarmup(sets[at.set]);
		const of = sets.filter((x) => !isWarmup(x)).length;
		const which = warm ? names[at.set].name.toLowerCase() : `set ${names[at.set].mark}/${of}`;
		return { name: ex.name, which, label: plannedSetLabel(sets[at.set], ex) };
	});
</script>

{#if workout.session}
	<div class="now" class:tabletop-only={!resting} class:warn={resting && workout.restOver}>
		{#if resting}
			<div aria-hidden="true">
				<div class="now-label">{workout.restOver ? 'Rest over' : 'Rest'}</div>
				<div class="now-time">{mmss(workout.restRemaining)}</div>
			</div>
		{/if}
		{#if next}
			<div class="now-next">
				<span class="now-label">Next</span>
				<span class="now-next-name">{next.name}</span>
				<span class="mono">{next.which}{#if next.label}&nbsp;· {next.label}{/if}</span>
			</div>
		{:else if !resting}
			<div class="now-next"><span class="now-next-name">All sets logged</span></div>
		{/if}
	</div>
{/if}
