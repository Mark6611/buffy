<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import { getRepository } from '$lib/db';
	import { settings } from '$lib/stores/settings.svelte';
	import { workout } from '$lib/stores/workout.svelte';
	import { computeSuggestion, suggestionLastLabel, suggestionTargetLabel, suggestionVerdict, type Suggestion } from '$lib/progression';
	import { recovery } from '$lib/stores/recovery.svelte';
	import { lastTimeFor } from '$lib/gyms';
	import type { Template, Exercise } from '$lib/types';
	import TopBar from '$lib/components/TopBar.svelte';
	import Button from '$lib/components/Button.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import Icon from '$lib/components/Icon.svelte';

	const id = $derived($page.params.id ?? '');
	let tpl = $state<Template | null>(null);
	let rows = $state<{ ex: Exercise; sg: Suggestion | null }[]>([]);

	onMount(async () => {
		await settings.load();
		const repo = getRepository();
		const [t, exAll] = await Promise.all([repo.getTemplate(id), repo.listExercises()]);
		tpl = t ?? null;
		const byId = new Map(exAll.map((e) => [e.id, e]));
		const out: { ex: Exercise; sg: Suggestion | null }[] = [];
		const occurrences = new Map<string, number>();
		if (settings.current.autoProgression) await recovery.refresh();
		for (const te of t?.exercises ?? []) {
			const ex = byId.get(te.exerciseId);
			if (!ex) continue;
			// A workout started from here begins at the template's gym, so this preview reads
			// machine and cable exercises from that gym — the same lookup Start will make.
			const { last, elsewhere } = await lastTimeFor((exId, opts) => repo.lastSessionForExercise(exId, opts), ex, t?.gym);
			const occurrence = occurrences.get(ex.id) ?? 0;
			occurrences.set(ex.id, occurrence + 1);
			out.push({ ex, sg: computeSuggestion(ex, last, { readiness: recovery.current?.band, plannedSets: te.plannedSets, occurrence, planEditedAt: te.targetsEditedAt, elsewhere }) });
		}
		rows = out;
	});

	// As the template screen's Start: guarded against a double tap, and with a workout
	// already running it resumes that one — saying so — instead of claiming the
	// suggestions were accepted into a workout that never started.
	let starting = $state(false);
	let startError = $state('');
	/** The message sits at the end of the list: bring it into view, or the button just
	 *  seemed to do nothing. */
	async function showStartError(message: string) {
		startError = message;
		await tick();
		document.getElementById('start-error')?.scrollIntoView({ block: 'nearest' });
	}
	async function acceptStart() {
		if (starting) return;
		if (workout.active) {
			goto('/workout');
			return;
		}
		starting = true;
		startError = '';
		try {
			const r = await workout.startFromTemplate(id, true);
			if (r.ok || r.reason === 'in-progress') {
				goto('/workout');
				return;
			}
			await showStartError('This template is no longer there — it may have been deleted.');
		} catch {
			await showStartError('Could not start this workout. Try again.');
		} finally {
			starting = false;
		}
	}
</script>

<div class="screen">
	<TopBar title="Auto-Progression" />
	<div class="screen-body">
		<div class="pad">
			<div class="txt" style="margin:2px 0 14px">
				Each set builds on what you last lifted, checked against the current <b style="color:var(--ink)">{tpl?.name ?? ''}</b> plan. Targets you edit in the plan take over until your next workout.
			</div>
			<div class="card" style="margin-bottom:16px">
				<div class="row" style="justify-content:space-between">
					<div><div style="font-weight:600">Auto-progression</div><div class="txt-sm">+1 step when every planned set meets its target</div></div>
					<button class="toggle {settings.current.autoProgression ? 'on' : ''}" role="switch" aria-checked={settings.current.autoProgression} aria-label="Auto-progression" onclick={() => settings.save({ autoProgression: !settings.current.autoProgression })}><i></i></button>
				</div>
			</div>

			<div style="display:flex;flex-direction:column;gap:10px">
				{#each rows as r, i (r.ex.id + ':' + i)}
					<div class="card card-pad">
						<div style="display:flex;align-items:center;gap:11px">
							<Thumb equip={r.ex.equipment} size="sm" />
							<div style="flex:1;min-width:0">
								<div class="ex-name" style="font-size:calc(var(--dt-base)*14.5/17)">{r.ex.name}</div>
								<div class="lasttime" style="margin-top:3px">
									{r.sg ? `last: ${suggestionLastLabel(r.sg)} · ${suggestionVerdict(r.sg, 'review')}` : 'no history yet'}
								</div>
							</div>
							<span class="setcheck {r.sg?.hit ? 'done' : ''}" style="width:24px;height:24px">
								{#if r.sg?.hit}<Icon name="check" size={14} sw={2.6} color="#fff" />{/if}
							</span>
						</div>
						{#if r.sg}
							<div style="display:flex;align-items:center;gap:10px;margin-top:11px;padding-top:11px;border-top:1px solid var(--line-soft)">
								<Icon name="arrowR" size={16} color={r.sg.hit ? 'var(--accent)' : 'var(--ink-3)'} />
								<span class="num" style="font-size:calc(var(--dt-base)*16/17);font-weight:600;min-width:0;overflow-wrap:anywhere">
									{suggestionTargetLabel(r.sg)}
								</span>
								<span class={r.sg.hit ? 'suggest' : 'chip'} style="font-size:calc(var(--dt-base)*11/17)">
									{r.sg.stepLabel === 'hold' ? 'hold weight' : r.sg.stepLabel}
								</span>
							</div>
						{/if}
					</div>
				{/each}
			</div>
			{#if startError}<div class="txt-sm" role="alert" id="start-error" style="color:var(--warn);margin-top:12px;scroll-margin-bottom:var(--actionbar-clear)">{startError}</div>{/if}
			<div class="actionbar-clear"></div>
		</div>
	</div>
	<div class="actionbar">
		<Button variant="bordered" style="flex:0" onclick={() => goto('/settings')} aria-label="settings"><Icon name="cog" size={18} /></Button>
		<Button variant="dark" style="flex:1" onclick={acceptStart} disabled={starting}><Icon name="play" size={15} color="#fff" />{workout.active ? 'Resume workout' : starting ? 'Starting…' : 'Accept all & Start'}</Button>
	</div>
</div>
