<script lang="ts">
	import type { Exercise } from '$lib/types';
	import type { DraftSet, SessionEditNumericField } from '$lib/sessionEdit';
	import Icon from './Icon.svelte';
	let { set = $bindable(), exercise, name, path, errors, dropsWhenUnticked = true, onremove }: {
		set: DraftSet; exercise?: Exercise;
		/** what this set is called here and on the workout's own page: "Set 2", "Warm-up 1" */
		name: string; path: string;
		errors: Record<string, string>;
		/** Unticking this set removes it on save (true for every set except one the
		 *  stored workout already held unticked — see validateSessionEdit). */
		dropsWhenUnticked?: boolean;
		onremove: () => void;
	} = $props();
	type Field = { key: SessionEditNumericField; label: string; accessible: string; time?: boolean };
	const fields: Record<SessionEditNumericField, Field> = {
		weight: { key: 'weight', label: 'Weight · kg', accessible: 'weight in kilograms' },
		reps: { key: 'reps', label: 'Reps', accessible: 'reps' },
		durationSec: { key: 'durationSec', label: 'Hold · m:ss', accessible: 'hold time', time: true },
		timeSec: { key: 'timeSec', label: 'Time · m:ss', accessible: 'cardio time', time: true },
		distanceMeters: { key: 'distanceMeters', label: 'Distance · m', accessible: 'distance in meters' },
		speed: { key: 'speed', label: 'Speed · km/h', accessible: 'speed in km/h' },
		incline: { key: 'incline', label: 'Incline · %', accessible: 'incline percent' },
		restTakenSec: { key: 'restTakenSec', label: 'Rest · m:ss', accessible: 'rest time', time: true },
		rpe: { key: 'rpe', label: 'RPE · 6–10', accessible: 'RPE' }
	};
	// Keep legacy inputs present while they are cleared and retyped.
	const initialMetrics = Object.values(fields).filter((field) => set[field.key] !== '');
	const initialRpe = !!set.rpe;
	const primary = $derived.by((): Field[] => {
		if (!exercise) return initialMetrics.filter((field) => {
			if (field.key === 'rpe' || field.key === 'restTakenSec') return false;
			return true;
		});
		if (exercise.trackingType === 'time_hold') return [fields.durationSec];
		if (exercise.trackingType === 'cardio') {
			if (exercise.cardioMetric === 'distance') return [fields.timeSec, fields.distanceMeters];
			return [fields.timeSec, fields.speed, fields.incline];
		}
		if (exercise.loadType === 'bodyweight') return [fields.reps];
		return [fields.weight, fields.reps];
	});
	// a warm-up is a lifting notion: no switch on a cardio row (one already marked keeps it)
	const canWarmup = $derived(exercise?.trackingType !== 'cardio' || set.warmup === true);
	const showRpe = $derived(exercise?.trackingType === 'weight_reps' || initialRpe);
	const extra = $derived(showRpe ? [fields.restTakenSec, fields.rpe] : [fields.restTakenSec]);
	const detailSummary = $derived([set.restTakenSec ? `Rest ${set.restTakenSec}` : '', set.rpe ? `RPE ${set.rpe}` : '', set.note ? 'Note' : ''].filter(Boolean).join(' · '));
	let expanded = $state(false);
	$effect(() => {
		if (extra.some((field) => !!errors[`${path}/${field.key}`])) expanded = true;
	});
</script>

{#snippet input(field: Field)}
	{@const error = errors[`${path}/${field.key}`]}
	<label class="field">
		<span>{field.label}{#if field.key === 'weight'}{#if set.perSide}{' '}<small>· each side</small>{/if}{/if}</span>
		<input class="inp" type="text" inputmode={field.time ? 'text' : field.key === 'reps' ? 'numeric' : 'decimal'}
			aria-label={`${name} ${field.accessible}${field.key === 'weight' && set.perSide ? ', each side' : ''}`} aria-invalid={!!error}
			aria-describedby={error ? `${path}/${field.key}/error` : undefined}
			placeholder={field.time ? '0:00' : '—'} autocomplete="off" bind:value={set[field.key]} />
		{#if error}<span class="error" id={`${path}/${field.key}/error`}>{error}</span>{/if}
	</label>
{/snippet}

<div class="set-card" class:skipped={!set.completed}>
	<div class="set-head">
		<strong>{name}</strong>
		<label class="completion"><input type="checkbox" aria-label={`${name} completed`} bind:checked={set.completed} /> Completed</label>
		{#if canWarmup}<label class="completion"><input type="checkbox" aria-label={`${name} is a warm-up`} bind:checked={set.warmup} /> Warm-up</label>{/if}
		<button class="icon-btn" type="button" aria-label={`Remove ${name.toLowerCase()}`} onclick={onremove}><Icon name="minus" size={17} /></button>
	</div>
	{#if errors[path]}<p class="error">{errors[path]}</p>{/if}
	{#if !set.completed}{#if dropsWhenUnticked}<p class="hint drop-hint">Not completed — this set is removed when you save.</p>{/if}{/if}
	<div class="fields">{#each primary as field (field.key)}{@render input(field)}{/each}</div>
	<details bind:open={expanded}>
		<summary>{showRpe ? 'Rest, effort & note' : 'Rest & note'}{#if !expanded}<span class="detail-preview" aria-hidden="true">{detailSummary}</span>{/if}</summary>
		<div class="fields extras">{#each extra as field (field.key)}{@render input(field)}{/each}</div>
		<label class="field note"><span>Set note</span><textarea class="inp" rows="2" aria-label={`${name} note`} placeholder="How did this set feel?" bind:value={set.note}></textarea></label>
		<p class="hint">Times accept seconds or minutes:seconds.</p>
	</details>
</div>

<style>
	.set-card { padding: 12px; background: var(--surface-2); border: 1px solid var(--line); border-radius: 16px; }
	/* wraps: with the Warm-up switch beside Completed the row no longer fits a narrow
	   phone at the largest text size */
	.set-head { display:flex; flex-wrap:wrap; gap: 4px 10px; align-items:center; min-height: 36px; margin: -4px -4px 8px 0; }
	.set-head strong { font-size: calc(var(--dt-base)*13/17); margin-right:auto; }
	.completion { display:flex; align-items:center; gap:6px; min-height:44px; font-size:calc(var(--dt-base)*11/17); color: var(--ink-2); }
	.completion input { accent-color:var(--accent); width:17px; height:17px; }
	.fields { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
	.field { display:flex; min-width:0; flex-direction:column; gap:6px; font-size:calc(var(--dt-base)*12/17); color:var(--ink-2); }
	.field small { font-size:inherit; }
	.field .inp { width:100%; min-width:0; min-height:46px; font-size:max(16px, var(--dt-base)); background:var(--surface); text-align:left; padding:10px; }
	.field textarea { resize:vertical; font-family:var(--font-ui); }
	.inp[aria-invalid="true"] { border-color:var(--warn); }
	summary { cursor:pointer; color:var(--ink-2); font-size:calc(var(--dt-base)*12/17); padding:14px 0 4px; min-height:44px; }
	.detail-preview { display:block; padding-left:13px; margin-top:4px; font-size:calc(var(--dt-base)*11/17); color:var(--ink-3); }
	.extras { margin:8px 0 12px; }
	.hint { font-size:calc(var(--dt-base)*11/17); color:var(--ink-3); margin:10px 0 0; }
	.drop-hint { margin:0 0 8px; color:var(--ink-2); }
	.error { color:var(--warn); font-size:calc(var(--dt-base)*12/17); }
	.skipped { border-style:dashed; }
	@media (max-width:340px) { .fields { grid-template-columns:1fr; } }
</style>
