<script lang="ts">
	// The last few sessions of one exercise, set by set. Read-only reference content:
	// the left half of the unfolded iPhone Duo on the workout screen, and a sheet on
	// every other screen size. All of it is derived in $lib/exerciseHistory.
	import type { Exercise, ID, WorkoutSession } from '$lib/types';
	import {
		bestSet,
		entryTrendValue,
		exerciseHistory,
		setLabel,
		shortDay,
		trendCaption,
		type HistoryScope
	} from '$lib/exerciseHistory';
	import { isGymScoped, normalizeGym } from '$lib/gyms';
	import DotTrend from '$lib/components/charts/DotTrend.svelte';
	import Button from '$lib/components/Button.svelte';

	let {
		exercise,
		sessions,
		templateId = null,
		templateName = '',
		gym = undefined,
		nextTarget = '',
		scope = $bindable(null),
		titleId = 'exhist-title',
		onclose
	}: {
		exercise: Exercise | undefined;
		sessions: WorkoutSession[];
		templateId?: ID | null;
		templateName?: string;
		/** the workout's gym. Used only for an exercise tied to its gym (machine, cable):
		 *  its comparable sessions are the ones there, whichever template they came from */
		gym?: string;
		/** auto-progression's next target, already formatted; '' hides the tile */
		nextTarget?: string;
		/** the user's explicit choice, shared by the pane and the sheet; null = automatic */
		scope?: HistoryScope | null;
		titleId?: string;
		/** set when shown as a sheet: puts Done in the header, where it never scrolls away */
		onclose?: () => void;
	} = $props();

	const histGym = $derived(isGymScoped(exercise) ? normalizeGym(gym) : undefined);
	const hist = $derived(
		exercise ? exerciseHistory(sessions, exercise.id, { templateId, gym: histGym, scope: scope ?? undefined }) : null
	);
	const entries = $derived(hist?.entries ?? []);
	const rowCount = $derived(Math.max(0, ...entries.map((e) => e.sets.length)));
	const trend = $derived(exercise ? entries.map((e) => entryTrendValue(e, exercise)) : []);
	const best = $derived(exercise ? bestSet(entries, exercise) : null);
	// The switch only earns its place when the two views differ.
	const canSwitch = $derived(hist ? hist.narrowCount > 0 && hist.allCount > hist.narrowCount : false);
	const scopeLabel = $derived(hist?.scope === 'template' ? templateName : hist?.scope === 'gym' ? (histGym ?? '') : histGym ? 'all gyms' : 'all workouts');
	const narrowLabel = $derived(hist?.narrow === 'gym' ? 'This gym' : 'This template');
	const allLabel = $derived(hist?.narrow === 'gym' ? 'All gyms' : 'All workouts');
</script>

{#if exercise && hist}
	<div class="exhist">
		<div class="exhist-head">
			<div class="h-card" id={titleId} style="font-size:calc(var(--dt-base)*19/17)">{exercise.name}</div>
			{#if onclose}<Button variant="bordered" size="regular" onclick={onclose}>Done</Button>{/if}
		</div>
		{#if entries.length}
			<div class="txt-sm" style="margin-bottom:12px">
				{entries.length === 1 ? 'Last session' : `Last ${entries.length} sessions`} · {scopeLabel}
			</div>
		{/if}

		{#if canSwitch}
			<div class="seg" style="margin-bottom:14px" role="group" aria-label="Which sessions to show">
				<button class={hist.scope === 'all' ? '' : 'on'} aria-pressed={hist.scope !== 'all'} onclick={() => (scope = hist.narrow)}>{narrowLabel}</button>
				<button class={hist.scope === 'all' ? 'on' : ''} aria-pressed={hist.scope === 'all'} onclick={() => (scope = 'all')}>{allLabel}</button>
			</div>
		{/if}

		{#if !entries.length}
			<div class="txt">Nothing logged for {exercise.name} yet. Its sets show up here once you finish a workout that includes it.</div>
		{:else}
			<div class="card exhist-card">
				<div class="exhist-scroll">
					<table class="exhist-table" aria-label="{exercise.name}, set by set">
						<thead>
							<tr>
								<th scope="col" class="l">Set</th>
								{#each entries as e (e.sessionId)}
									<th scope="col">{shortDay(e.startedAt)}</th>
								{/each}
							</tr>
						</thead>
						<tbody>
							{#each { length: rowCount } as _, r (r)}
								<tr>
									<th scope="row" class="l">{r + 1}</th>
									{#each entries as e, c (e.sessionId)}
										<td class={c === entries.length - 1 ? 'latest' : ''}>
											{#if e.sets[r]}{setLabel(e.sets[r], exercise)}{:else}<span aria-hidden="true">·</span>{/if}
										</td>
									{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</div>

			{#if trend.length > 1}
				<div class="card exhist-card exhist-more" style="margin-top:10px">
					<div class="txt-sm" style="margin-bottom:2px">{trendCaption(exercise)}</div>
					<DotTrend data={trend} h={78} label="{trendCaption(exercise)} over the last {trend.length} sessions: {trend.join(', ')}" />
				</div>
			{/if}

			<div class="exhist-tiles exhist-more">
				{#if best}
					<div class="card exhist-card">
						<div class="txt-sm">Best set</div>
						<div class="mono exhist-big">{best.label}</div>
						<div class="txt-sm">{shortDay(best.startedAt)}</div>
					</div>
				{/if}
				{#if nextTarget}
					<div class="card exhist-card">
						<div class="txt-sm">Next target</div>
						<div class="mono exhist-big">{nextTarget}</div>
						<div class="txt-sm">Auto-progression</div>
					</div>
				{/if}
			</div>
		{/if}
	</div>
{/if}
