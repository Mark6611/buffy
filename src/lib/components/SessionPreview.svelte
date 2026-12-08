<script lang="ts">
	// One finished workout at a glance — the detail half of the History screen on the
	// unfolded iPhone Duo (sessions on the right, this on the left). A preview: editing,
	// deleting and saving as a template stay on the workout's own screen, through "Open".
	import type { Exercise, WorkoutSession } from '$lib/types';
	import { sessionDurationSec, sessionSetCount, sessionVolume } from '$lib/compute';
	import { workSets } from '$lib/setKind';
	import { countOf, durationLabel, hhmm, volK } from '$lib/format';
	import { dayWithYear } from '$lib/historyFormat';
	import { setLabel, type ExerciseKind } from '$lib/exerciseHistory';
	import Button from '$lib/components/Button.svelte';
	import Thumb from '$lib/components/Thumb.svelte';

	let {
		session,
		byId,
		onopen
	}: {
		session: WorkoutSession;
		byId: Map<string, Exercise>;
		onopen: () => void;
	} = $props();

	// An exercise deleted since: its name is gone but its numbers are not, and the
	// workout's own screen still prints them — as weight × reps, the same fallback.
	const FALLBACK_KIND: ExerciseKind = { trackingType: 'weight_reps', loadType: 'total' };

	// what was actually done: completed sets only, and no block left with none
	const blocks = $derived(
		session.exercises
			.map((le) => {
				const done = le.sets.filter((s) => s.completed);
				// the summary lists the training sets; warm-ups are counted, not spelled out
				return { ex: byId.get(le.exerciseId), sets: workSets(le.sets), warmups: done.length - workSets(le.sets).length, any: done.length };
			})
			.filter((b) => b.any > 0)
	);
</script>

<div class="preview">
	<h2 class="h-card pane-title" tabindex="-1" style="font-size:calc(var(--dt-base)*21/17);margin:0 0 4px">{session.title ?? 'Workout'}</h2>
	<div class="txt-sm mono" style="margin-bottom:2px">
		{dayWithYear(session.startedAt)} · {hhmm(session.startedAt)} · {durationLabel(sessionDurationSec(session) ?? 0)}{#if session.gym}{' '}· {session.gym}{/if}
	</div>
	<div class="txt-sm" style="margin-bottom:14px">
		{countOf(sessionSetCount(session), 'set')} · {volK(sessionVolume(session))} kg volume
	</div>

	<div style="margin-bottom:16px">
		<Button variant="bordered" full onclick={onopen}>Open workout</Button>
	</div>

	{#if session.note}
		<div class="card card-pad txt" style="margin-bottom:10px">{session.note}</div>
	{/if}

	{#if blocks.length}
		<div class="card">
			{#each blocks as b, i (i)}
				{#if i > 0}<div class="divider"></div>{/if}
				<div style="display:flex;gap:12px;align-items:flex-start;padding:11px 14px">
					<Thumb equip={b.ex?.equipment ?? 'dumbbell'} />
					<div style="flex:1;min-width:0">
						<div class="ex-name">{b.ex?.name ?? 'Removed exercise'}</div>
						<div class="num preview-sets">
							{#each b.sets as s, si (si)}<span>{setLabel(s, b.ex ?? FALLBACK_KIND)}</span>{/each}{#if b.warmups}<span class="set-warm">+{countOf(b.warmups, 'warm-up')}</span>{/if}
						</div>
					</div>
				</div>
			{/each}
		</div>
	{:else}
		<div class="txt">No sets were logged in this workout.</div>
	{/if}
</div>
