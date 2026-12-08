<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import type { Snapshot } from './$types';
	import { ensureSeeded, getRepository } from '$lib/db';
	import { sessionVolume, sessionSetCount, sessionDurationSec } from '$lib/compute';
	import { hhmm, durationLabel, volK, hoursMinutes } from '$lib/format';
	import { dayWithYear } from '$lib/historyFormat';
	import type { Exercise, WorkoutSession } from '$lib/types';
	import Icon from '$lib/components/Icon.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import Kpi from '$lib/components/Kpi.svelte';
	import SessionPreview from '$lib/components/SessionPreview.svelte';
	import { isSplitLayout, watchSplit } from '$lib/split';
	import { sessionsThisWeek } from '$lib/analytics';
	import { markNextNavBack } from '$lib/navMotion';
	import LoadFailed from '$lib/components/LoadFailed.svelte';

	let sessions = $state<WorkoutSession[]>([]);
	let loaded = $state(false);
	// a failed read is not "0 sessions" — say so, with a retry
	let failed = $state(false);

	onMount(load);
	async function load() {
		failed = false;
		loaded = false;
		try {
			await ensureSeeded();
			const repo = getRepository();
			// together: the preview pane names exercises, and a pane drawn before the names
			// arrive showed every block as "Removed exercise" for a beat on each visit
			const [all, exercises] = await Promise.all([repo.listSessions(), repo.listExercises()]);
			byId = new Map(exercises.map((e) => [e.id, e]));
			sessions = all;
		} catch {
			failed = true;
		} finally {
			loaded = true;
		}
	}

	// ── Unfolded iPhone Duo: sessions on the right, the picked one on the left
	// ("DUO SPLIT" in app.css). There a tap picks; everywhere else it opens the
	// workout's own screen. Until something is picked the pane shows the latest.
	let byId = $state<Map<string, Exercise>>(new Map());
	let pickedId = $state<string | null>(null);
	const shown = $derived(sessions.find((s) => s.id === pickedId) ?? sessions[0] ?? null);
	// In the split a row SELECTS; `split` is live so the current-item mark is only
	// ever there when a pane is (see watchSplit)
	let split = $state(false);
	onMount(() => watchSplit((v) => (split = v)));
	const currentId = $derived(split ? (shown?.id ?? null) : null);
	let paneEl = $state<HTMLElement>();
	function openSession(id: string) {
		if (!isSplitLayout()) {
			goto(`/history/${id}`);
			return;
		}
		pickedId = id;
		void tick().then(() => paneEl?.querySelector<HTMLElement>('.pane-title')?.focus());
	}
	// Open workout → Back returns to the session that was picked
	export const snapshot: Snapshot<string | null> = {
		capture: () => pickedId,
		restore: (v) => (pickedId = v)
	};

	// the calendar week from Monday, the same "this week" as Trends and the widget
	const thisWeek = $derived(sessionsThisWeek(sessions));
	const totalSec = $derived(sessions.reduce((a, s) => a + (sessionDurationSec(s) ?? 0), 0));
	const totalVol = $derived(sessions.reduce((a, s) => a + sessionVolume(s), 0));
	// hoursMinutes, not a hand-rolled floor/round pair: flooring the hours while
	// rounding the minutes independently prints "11:60" for anything from 11h59m30s.
	const totalTime = $derived(hoursMinutes(totalSec));
</script>

<div class="screen screen-split">
	<div class="screen-body">
		<div style="display:flex;align-items:flex-end;justify-content:space-between;padding:8px 20px 14px">
			<div>
				<div class="txt-sm" style="margin-bottom:2px">{#if loaded && !failed}{sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}{:else}&nbsp;{/if}</div>
				<h1 class="h-app" style="font-size:calc(var(--dt-base)*28/17)">History</h1>
			</div>
			<button
				class="icon-btn"
				onclick={() => {
					markNextNavBack(); // up to Home: it slides in from the left, like going back
					goto('/');
				}}
				aria-label="Home"><Icon name="back" size={18} /></button
			>
		</div>

		{#if failed}
			<LoadFailed noun="workouts" onretry={load} />
		{:else}
		<div class="pad" style="margin-bottom:14px">
			<div class="card card-pad" style="display:flex;justify-content:space-between">
				<Kpi v={String(thisWeek)} l="this week" />
				<span style="width:1px;background:var(--line)"></span>
				<!-- every workout ever, unlike the first figure — the labels say so -->
				<Kpi v={totalTime} l="time, all-time" mono />
				<span style="width:1px;background:var(--line)"></span>
				<Kpi v={volK(totalVol)} l="kg, all-time" mono />
			</div>
		</div>

		<div class="pad" style="display:flex;flex-direction:column;gap:10px;padding-bottom:28px">
			<!-- the seed no longer fabricates demo history, so a fresh install genuinely
			     lands here with nothing — say so rather than showing a blank column -->
			{#if loaded && sessions.length === 0}
				<div class="card card-pad txt" style="text-align:center">
					No workouts logged yet — finish one and it'll show up here.
				</div>
			{/if}
			{#each sessions as s (s.id)}
				{@const adhoc = s.sourceTemplateId == null}
				<button
					class="card card-pad"
					class:is-picked={shown?.id === s.id}
					aria-current={currentId === s.id ? 'true' : undefined}
					style="display:flex;align-items:center;gap:13px;width:100%;text-align:left"
					onclick={() => openSession(s.id)}
				>
					<Thumb equip={adhoc ? 'dumbbell' : 'machine'} />
					<div style="flex:1;min-width:0">
						<div style="display:flex;align-items:center;gap:7px">
							<span class="h-card" style="font-size:calc(var(--dt-base)*16/17)">{s.title ?? 'Workout'}</span>
							{#if adhoc}<span class="chip" style="font-size:calc(var(--dt-base)*10/17);padding:2px 7px">ad-hoc</span>{/if}
						</div>
						<div class="txt-sm mono" style="margin-top:3px">
							{dayWithYear(s.startedAt)} · {hhmm(s.startedAt)} · {durationLabel(sessionDurationSec(s) ?? 0)}{#if s.gym}{' '}· {s.gym}{/if}
						</div>
						<div style="display:flex;gap:12px;margin-top:7px;align-items:center">
							<span class="txt-sm"><span class="num" style="color:var(--ink)">{sessionSetCount(s)}</span> {sessionSetCount(s) === 1 ? 'set' : 'sets'}</span>
							<span class="txt-sm"><span class="num" style="color:var(--ink)">{volK(sessionVolume(s))}</span> kg vol</span>
							{#if s.note}<span class="suggest" style="font-size:calc(var(--dt-base)*10.5/17)">{s.note}</span>{/if}
						</div>
					</div>
					<!-- "opens to the right" — untrue beside the pane, which is on the left and
					     which a tap fills without leaving this screen; hidden there (.nav-chev) -->
					<span class="nav-chev"><Icon name="chevR" size={18} color="var(--ink-3)" /></span>
				</button>
			{/each}
		</div>
		{/if}
	</div>
</div>

<!-- The left half of the unfolded iPhone Duo; display:none everywhere else. -->
<aside class="split-aside" aria-label="Selected workout" bind:this={paneEl}>
	<div class="split-aside-body">
		{#if shown}
			<SessionPreview session={shown} {byId} onopen={() => goto(`/history/${shown.id}`)} />
		{:else if failed}
			<div class="txt">Couldn’t load your workouts.</div>
		{:else if loaded}
			<div class="txt">No workouts logged yet — finish one and it'll show up here.</div>
		{/if}
	</div>
</aside>
