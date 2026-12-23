<script lang="ts">
	// The top of a finished workout: its name, when it was, and its totals. One component
	// for the two places that show it — the screen Finish leaves behind the "Update
	// template?" sheet, and the workout's own page, which is where that sheet leads: the
	// same block in the same place, so going from one to the other moves nothing.
	import type { WorkoutSession } from '$lib/types';
	import { sessionDurationSec, sessionSetCount, sessionVolume } from '$lib/compute';
	import { durationLabel, elapsedClock, hhmm, volK } from '$lib/format';
	import { dayWithYear } from '$lib/historyFormat';
	import Icon from '$lib/components/Icon.svelte';
	import Kpi from '$lib/components/Kpi.svelte';

	let { session, saved = false }: { session: WorkoutSession; saved?: boolean } = $props();
</script>

{#if saved}
	<p class="saved-line" role="status">
		<span class="saved-tick" aria-hidden="true"><Icon name="check" size={13} sw={2.8} color="#fff" /></span>Workout saved
	</p>
{/if}
<h1 class="h-app" style="font-size:calc(var(--dt-base)*26/17)">{session.title ?? 'Workout'}</h1>
<div class="txt-sm mono" style="margin-top:4px;margin-bottom:12px">
	{dayWithYear(session.startedAt)} · {hhmm(session.startedAt)} · {durationLabel(sessionDurationSec(session) ?? 0)}{#if session.gym}{' '}· {session.gym}{/if}
</div>
<div class="card card-pad" style="display:flex;justify-content:space-between;margin-bottom:16px">
	<Kpi v={String(sessionSetCount(session))} l="sets" />
	<span style="width:1px;background:var(--line)"></span>
	<Kpi v={volK(sessionVolume(session))} l="volume kg" mono />
	<span style="width:1px;background:var(--line)"></span>
	<Kpi v={elapsedClock(sessionDurationSec(session) ?? 0)} l="duration" mono />
</div>

<style>
	.saved-line {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 0 12px;
		font-weight: 600;
		color: var(--accent-ink);
	}
	.saved-tick {
		display: grid;
		place-items: center;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		background: var(--accent);
		flex: none;
	}
</style>
