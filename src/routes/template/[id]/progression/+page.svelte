<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import { getRepository } from '$lib/db';
	import { settings } from '$lib/stores/settings.svelte';
	import { workout } from '$lib/stores/workout.svelte';
	import { computeSuggestion } from '$lib/progression';
	import { suggestionRow } from '$lib/planLabel';
	import { recovery } from '$lib/stores/recovery.svelte';
	import { lastTimeFor } from '$lib/gyms';
	import type { Exercise, TemplateExercise, WorkoutSession } from '$lib/types';
	import TopBar from '$lib/components/TopBar.svelte';
	import Button from '$lib/components/Button.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import LoadFailed from '$lib/components/LoadFailed.svelte';

	const id = $derived($page.params.id ?? '');
	const auto = $derived(settings.current.autoProgression);

	/** One exercise of the template, as read from storage; what it says is derived below. */
	interface Item {
		ex: Exercise;
		te: TemplateExercise;
		occurrence: number;
		last: WorkoutSession | undefined;
		elsewhere: string | undefined;
	}
	let loadState = $state<'loading' | 'ready' | 'failed' | 'missing'>('loading');
	let name = $state('');
	// .raw: read once, never edited here
	let items = $state.raw<Item[]>([]);

	// Today's recovery can hold a step back, and reading it can be a network call (Whoop).
	// The rows do not wait for it: only a target it could still change does, and only for
	// as long as Start itself would wait (recovery.inTime). It used to be awaited before
	// anything was painted, with no limit, so on weak signal this screen stayed blank.
	let bandKnown = $state(false);
	async function readBand() {
		if (bandKnown) return;
		await recovery.inTime();
		bandKnown = true;
	}

	async function load() {
		loadState = 'loading';
		try {
			// Only when nothing has read them yet: a second read here could land on top of a
			// switch flipped meanwhile.
			if (!settings.loaded) await settings.load();
			if (auto) void readBand();
			const repo = getRepository();
			const [t, exAll] = await Promise.all([repo.getTemplate(id), repo.listExercises()]);
			if (!t) {
				loadState = 'missing';
				return;
			}
			const byId = new Map(exAll.map((e) => [e.id, e]));
			const out: Item[] = [];
			const occurrences = new Map<string, number>();
			for (const te of t.exercises) {
				const ex = byId.get(te.exerciseId);
				if (!ex) continue;
				// A workout started from here begins at the template's gym, so this preview reads
				// machine and cable exercises from that gym — the same lookup Start will make.
				const { last, elsewhere } = await lastTimeFor((exId, opts) => repo.lastSessionForExercise(exId, opts), ex, t.gym);
				const occurrence = occurrences.get(ex.id) ?? 0;
				occurrences.set(ex.id, occurrence + 1);
				out.push({ ex, te, occurrence, last, elsewhere });
			}
			name = t.name;
			items = out;
			loadState = 'ready';
		} catch {
			loadState = 'failed';
		}
	}
	onMount(() => {
		void load();
	});

	// Derived, not stored: the switch on this screen changes every row at once, both ways,
	// and a recovery score that arrives late changes the targets it holds back — as it will
	// at Start, which reads the same score.
	const rows = $derived(
		items.map((item) => {
			const sg = computeSuggestion(item.ex, item.last, {
				readiness: recovery.current?.band,
				plannedSets: item.te.plannedSets,
				occurrence: item.occurrence,
				planEditedAt: item.te.targetsEditedAt,
				elsewhere: item.elsewhere,
				increments: settings.current.increments
			});
			return { ex: item.ex, ...suggestionRow(item.te, item.ex, sg, item.last, { auto, bandKnown, occurrence: item.occurrence }) };
		})
	);

	function toggleAuto() {
		const next = !auto;
		void settings.save({ autoProgression: next });
		if (next) void readBand(); // not read yet if the screen opened with it off
	}

	// As the template screen's Start: guarded against a double tap, and with a workout
	// already running it resumes that one — saying so — instead of claiming the
	// suggestions were accepted into a workout that never started.
	let starting = $state(false);
	let startError = $state('');
	const startLabel = $derived.by(() => {
		if (workout.active) return 'Resume workout';
		if (starting) return 'Starting…';
		return auto ? 'Accept all & Start' : 'Start';
	});
	// Until the settings are read it is not known which of the two Start means
	const startDisabled = $derived.by(() => {
		if (starting) return true;
		if (workout.active) return false;
		return loadState !== 'ready';
	});
	/** The message sits at the end of the list: bring it into view, or the button just
	 *  seemed to do nothing. */
	async function showStartError(message: string) {
		startError = message;
		await tick();
		document.getElementById('start-error')?.scrollIntoView({ block: 'nearest' });
	}
	async function start() {
		if (starting) return;
		if (workout.active) {
			goto('/workout');
			return;
		}
		starting = true;
		startError = '';
		try {
			const r = await workout.startFromTemplate(id, auto);
			if (r.ok || r.reason === 'in-progress') {
				goto('/workout');
				return;
			}
			// Deleted while this screen was open. The button goes with it, so focus moves to
			// what replaced the list, not to the top of the page.
			loadState = 'missing';
			await tick();
			document.getElementById('template-missing')?.focus();
		} catch {
			await showStartError('Could not start this workout. Try again.');
		} finally {
			starting = false;
		}
	}
</script>

{#snippet intro(plan: string, color: string)}
	{#if auto}
		Each set builds on what you last lifted, checked against the current <b style="color:{color}">{plan}</b> plan. Targets you edit in the plan take over until your next workout.
	{:else}
		Auto-progression is off. These are the numbers in your <b style="color:{color}">{plan}</b> plan, and Start uses them as they are.
	{/if}
{/snippet}

<div class="screen">
	<TopBar title="Auto-Progression" />
	<div class="screen-body">
		{#if loadState === 'failed'}
			<LoadFailed noun="suggestions" onretry={() => void load()} />
		{:else if loadState === 'missing'}
			<div class="pad" id="template-missing" tabindex="-1" style="padding-top:48px;text-align:center;outline:none" role="alert">
				<div class="h-card">This template is no longer here.</div>
				<p class="txt">It may have been deleted on this device or another.</p>
				<Button variant="bordered" onclick={() => goto('/', { replaceState: true })}>Back to Workouts</Button>
			</div>
		{:else}
			<div class="pad">
				<div class="txt" style="margin:2px 0 14px">
					{#if loadState === 'loading'}
						<!-- the sentence itself, unseen: it takes the lines the real one will -->
						<span class="skel" style="color:transparent" aria-hidden="true">{@render intro('template', 'inherit')}</span>
					{:else}
						{@render intro(name, 'var(--ink)')}
					{/if}
				</div>
				<div class="card" style="margin-bottom:16px">
					<div class="row" style="justify-content:space-between">
						<div><div style="font-weight:600">Auto-progression</div><div class="txt-sm">+1 step when every planned set meets its target</div></div>
						<!-- before the settings are read it shows a guess: not one to flip -->
						<button class="toggle {auto ? 'on' : ''}" role="switch" aria-checked={auto} aria-label="Auto-progression" disabled={!settings.loaded} onclick={toggleAuto}><i></i></button>
					</div>
				</div>

				<div style="display:flex;flex-direction:column;gap:10px">
					{#if loadState === 'loading'}
						{#each [0, 1, 2, 3] as i (i)}
							<div class="card card-pad" aria-hidden="true">
								<div style="display:flex;align-items:center;gap:11px">
									<div class="skel" style="width:42px;height:42px;border-radius:11px;flex:0 0 auto"></div>
									<div style="flex:1;min-width:0">
										<div class="ex-name" style="font-size:calc(var(--dt-base)*14.5/17)"><span class="skel" style="color:transparent">Exercise name</span></div>
										<div class="lasttime" style="margin-top:3px"><span class="skel" style="color:transparent">last: 8×40kg</span></div>
									</div>
								</div>
								<div style="margin-top:11px;padding-top:11px;border-top:1px solid var(--line-soft)">
									<span class="num skel" style="font-size:calc(var(--dt-base)*16/17);color:transparent">4 × 8 · 40kg</span>
								</div>
							</div>
						{/each}
						<span class="sr-only" role="status">Loading suggestions</span>
					{:else}
						{#each rows as r, i (r.ex.id + ':' + i)}
							<div class="card card-pad">
								<div style="display:flex;align-items:center;gap:11px">
									<Thumb equip={r.ex.equipment} size="sm" />
									<div style="flex:1;min-width:0">
										<div class="ex-name" style="font-size:calc(var(--dt-base)*14.5/17)">{r.ex.name}</div>
										<div class="lasttime" style="margin-top:3px">{r.last}</div>
									</div>
									{#if auto}
										<span class="setcheck {r.hit ? 'done' : ''}" style="width:24px;height:24px">
											{#if r.hit}<Icon name="check" size={14} sw={2.6} color="#fff" />{/if}
										</span>
									{/if}
								</div>
								{#if r.target}
									<div style="display:flex;align-items:center;gap:10px;margin-top:11px;padding-top:11px;border-top:1px solid var(--line-soft)" aria-busy={r.pending ? 'true' : undefined}>
										<Icon name="arrowR" size={16} color={r.hit ? 'var(--accent)' : 'var(--ink-3)'} />
										{#if r.pending}
											<!-- waiting on today's recovery: the step may yet become a hold -->
											<span class="num skel" style="font-size:calc(var(--dt-base)*16/17);font-weight:600;min-width:0;overflow-wrap:anywhere;color:transparent" aria-hidden="true">{r.target}</span>
											<span class="sr-only">Checking today’s recovery</span>
										{:else}
											<span class="num" style="font-size:calc(var(--dt-base)*16/17);font-weight:600;min-width:0;overflow-wrap:anywhere">
												{r.target}
											</span>
											{#if r.note}
												<span class={r.hit ? 'suggest' : 'chip'} style="font-size:calc(var(--dt-base)*11/17)">{r.note}</span>
											{/if}
										{/if}
									</div>
								{/if}
							</div>
						{/each}
					{/if}
				</div>
				{#if startError}<div class="txt-sm" role="alert" id="start-error" style="color:var(--warn);margin-top:12px;scroll-margin-bottom:var(--actionbar-clear)">{startError}</div>{/if}
				<div class="actionbar-clear"></div>
			</div>
		{/if}
	</div>
	{#if loadState === 'loading' || loadState === 'ready'}
		<div class="actionbar">
			<Button variant="bordered" style="flex:0" onclick={() => goto('/settings')} aria-label="settings"><Icon name="cog" size={18} /></Button>
			<Button variant="dark" style="flex:1" onclick={start} disabled={startDisabled}><Icon name="play" size={15} color="#fff" />{startLabel}</Button>
		</div>
	{/if}
</div>
