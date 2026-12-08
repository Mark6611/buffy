<script lang="ts">
	// A template at a glance — the detail half of the Home screen on the unfolded
	// iPhone Duo (templates on the right, this on the left). A preview, not a second
	// copy of the template screen: editing, deleting, duplicating and Auto-Progression
	// stay on that screen, one tap away through "Open".
	import type { Exercise, Template } from '$lib/types';
	import type { TemplateStat } from '$lib/templateStats';
	import { templateDerived } from '$lib/compute';
	import { countOf, durationLabel, relativeDayInline } from '$lib/format';
	import { plannedLine } from '$lib/templateLine';
	import Button from '$lib/components/Button.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import Thumb from '$lib/components/Thumb.svelte';

	let {
		template,
		byId,
		stat,
		canStart = true,
		busy = false,
		onstart,
		onopen
	}: {
		template: Template;
		byId: Map<string, Exercise>;
		stat?: TemplateStat;
		/** false while a workout is already running: only one session exists at a time */
		canStart?: boolean;
		busy?: boolean;
		onstart: () => void;
		onopen: () => void;
	} = $props();

	const d = $derived(templateDerived(template, byId));
</script>

<div class="preview">
	<h2 class="h-card pane-title" tabindex="-1" style="font-size:calc(var(--dt-base)*21/17);margin:0 0 4px">{template.name}</h2>
	<div class="txt-sm" style="margin-bottom:2px">
		{template.exercises.length}
		{template.exercises.length === 1 ? 'exercise' : 'exercises'} · {countOf(d.setCount, 'set')} · about {durationLabel(d.estDurationSec)}{#if template.gym}{' '}· {template.gym}{/if}
	</div>
	<div class="txt-sm" style="margin-bottom:14px">
		{#if stat?.lastPerformedAt}
			Last trained {relativeDayInline(stat.lastPerformedAt)} · {stat.timesCompleted}
			{stat.timesCompleted === 1 ? 'time' : 'times'}
		{:else}
			Not trained yet
		{/if}
	</div>

	<div style="display:flex;gap:10px;margin-bottom:16px">
		{#if canStart}
			<Button style="flex:1.2" onclick={onstart} disabled={busy}>
				<Icon name="play" size={15} color="#fff" />Start
			</Button>
		{/if}
		<Button variant="bordered" style="flex:1" onclick={onopen}>Open</Button>
	</div>

	<div class="card">
		{#each template.exercises as te, i (te.exerciseId + ':' + i)}
			{@const ex = byId.get(te.exerciseId)}
			{#if i > 0}<div class="divider"></div>{/if}
			<div style="display:flex;gap:12px;align-items:center;padding:11px 14px">
				<Thumb equip={ex?.equipment ?? 'dumbbell'} />
				<div style="flex:1;min-width:0">
					<div class="ex-name">{ex?.name ?? 'Removed exercise'}</div>
					<div class="num" style="font-size:calc(var(--dt-base)*13/17);color:var(--ink-2);margin-top:3px">{plannedLine(te, ex)}</div>
				</div>
			</div>
		{/each}
	</div>
</div>
