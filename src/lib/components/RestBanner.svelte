<script lang="ts">
	import Icon from './Icon.svelte';
	import { workout } from '$lib/stores/workout.svelte';
	import { mmss, parsePadTime } from '$lib/format';
	import { selectAll } from '$lib/selectAll';

	/**
	 * `compact`: the folded Duo's timer (WorkoutTimer) is counting this same rest, with +15
	 * and Skip, a thumb away. The banner is then ONE row with only what that lacks: the
	 * exact length, the presets, −15 and pause. The rows are hidden by CSS, not taken out,
	 * so a field being typed in keeps its focus when the pose changes under it.
	 * `onskip`: Skip was pressed (absent: this skips the rest itself).
	 */
	let { compact = false, onskip }: { compact?: boolean; onskip?: (e: MouseEvent) => void } = $props();

	const over = $derived(workout.restOver);
	const pct = $derived(
		workout.restSeedSec > 0 ? Math.max(0, Math.min(1, workout.restRemaining / workout.restSeedSec)) : 0
	);

	// The digits tick at 1 Hz, which would make a live region unusable. Announce
	// STATE TRANSITIONS instead — this string changes ~3 times per rest, not per tick.
	const cue = $derived(
		over
			? 'Rest over — next set'
			: workout.restRemaining <= 10
				? '10 seconds left'
				: `Resting, ${mmss(workout.restSeedSec)}`
	);

	// The "/ 1:30" total IS a field, as the set cells are, not a button that swaps one in:
	// iOS lifts the page for a field that is tapped and puts it back after, and does neither
	// for one focused by script; and nothing changes size as it closes, so a tap on the
	// banner's buttons that closes it still lands.
	function commit(e: FocusEvent & { currentTarget: HTMLInputElement }) {
		const el = e.currentTarget;
		// Chromium also sends the blur when the rest is over and the banner goes
		if (!workout.restForSet) return;
		if (el.value.trim()) workout.setRestSeed(parsePadTime(el.value));
		el.value = mmss(workout.restSeedSec); // "90" → "01:30", also when the length is the same
	}
	// One tap to the two rests that get used, instead of a run of ±15s. They set the
	// rest's LENGTH, like ±15 and the "/ 1:30" field: time already rested still counts
	// (and is what gets recorded), so 1:00 after 20s leaves 40s.
	// Named by their visible text (label-in-name: Voice Control's "tap 1:30" must find
	// them); the group's "Rest length" says what the numbers are.
	const PRESETS = [
		{ sec: 60, label: '1:00' },
		{ sec: 90, label: '1:30' }
	];
</script>

<div class="rest-banner {over ? 'warn' : 'accent'}" class:is-compact={compact} role="timer" aria-label="Rest timer">
	<div class="rest-main">
		<div class="rest-label">{over && !compact ? 'Rest over' : 'Rest'}</div>
		<div class="rest-time-row">
			<span class="rest-time" aria-hidden="true">{mmss(workout.restRemaining)}</span>
			<span class="rest-seed">
				<span class="rest-slash" aria-hidden="true">/</span>
				<span class="rest-seed-box">
					<input
						class="rest-seed-inp"
						type="text"
						inputmode="numeric"
						enterkeyhint="done"
						autocomplete="off"
						aria-label="Rest time"
						value={mmss(workout.restSeedSec)}
						onfocus={selectAll}
						onblur={commit}
						onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
					/>
				</span>
			</span>
		</div>
		<div class="rest-progress"><i style="width:{pct * 100}%"></i></div>
		<div class="rest-presets" role="group" aria-label="Rest length">
			{#each PRESETS as p (p.sec)}
				<button
					class="rest-preset"
					aria-pressed={workout.restSeedSec === p.sec}
					onclick={() => workout.setRestSeed(p.sec)}>{p.label}</button
				>
			{/each}
		</div>
	</div>
	<div class="rest-ctrls">
		<button class="rest-ctrl" onclick={() => workout.adjustRest(-15)}>−15</button>
		<button
			class="rest-ctrl"
			onclick={() => workout.togglePause()}
			aria-label={workout.restRunning ? 'Pause rest timer' : 'Resume rest timer'}
		>
			<Icon name={workout.restRunning ? 'pause' : 'play'} size={14} color="#fff" />
		</button>
		<button class="rest-ctrl is-in-timer" onclick={() => workout.adjustRest(15)}>+15</button>
		<button class="rest-ctrl is-in-timer" onclick={(e) => (onskip ? onskip(e) : workout.skipRest())} aria-label="skip">
			<Icon name="skip" size={14} color="#fff" />
		</button>
	</div>
	<span class="sr-only" role="status" aria-live="polite">{cue}</span>
</div>
