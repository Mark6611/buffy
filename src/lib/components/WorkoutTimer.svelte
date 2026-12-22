<script lang="ts">
	// The timer in the folded iPhone Duo's status column, on the live workout. The rail of
	// sections (StatusRail) steps aside here on purpose — a tap in the column must never
	// leave the workout — so this pill takes the empty column instead, and NEVER
	// navigates: it reads out the clock that matters now and carries the few controls a
	// set needs, under the right thumb. When it shows is the page's call
	// ($lib/workoutTimer timerPillShown); what it shows is decided here, from the store.
	//
	//   lifting     workout clock + "3/15 sets"; tap → the current set
	//   resting     rest countdown (counts up once over, frozen while paused) + bar,
	//               +15 (Resume while paused), Skip → Undo for 5 s; tap → the rest banner
	//   hold-ready  the next set is a timed hold: Start, with its target
	//   holding     the hold counting up (accent at the target) + Cancel and Stop
	//
	// Each slot keeps ONE button element across states (the read-out; +15/Resume/Start/
	// Cancel; Skip/Undo), so focus is not lost when the state changes. Stop is its own
	// element: it logs a set and has that haptic, and never carries the light-tick class
	// ($lib/navMotion LIGHT_HAPTIC, checked on the click AFTER the state has moved on).
	// The digits are aria-hidden — RestBanner owns the rest's live region — and the
	// status line below speaks only for the pill's own events.
	import { tick } from 'svelte';
	import Icon from './Icon.svelte';
	import { workout } from '$lib/stores/workout.svelte';
	import { elapsedClock, shortClock } from '$lib/format';
	import { nextOpenSet } from '$lib/workoutNow';
	import {
		PILL_LABELS,
		holdTargetSec,
		holdWhich,
		isHoldExercise,
		pillMode,
		readoutLabel,
		restFraction,
		restPhase,
		setTally,
		startHoldLabel,
		stopHoldLabel,
		tapIgnored,
		type PillTap
	} from '$lib/workoutTimer';

	let { blocked = false, onshow }: { blocked?: boolean; onshow: (what: 'set' | 'rest') => void } = $props();

	const next = $derived(nextOpenSet(workout.session?.exercises ?? [], workout.activeEx, workout.activeSet));
	const nextHold = $derived.by(() => {
		if (!next) return null;
		const ex = workout.meta[next.ex];
		if (!isHoldExercise(ex)) return null;
		const sets = workout.session?.exercises[next.ex]?.sets;
		if (!sets) return null;
		return { ex: next.ex, set: next.set, targetSec: holdTargetSec(sets[next.set], ex), name: ex?.name ?? 'Hold', which: holdWhich(sets, next.set) };
	});
	const mode = $derived(pillMode({ holding: workout.hold != null, resting: workout.restForSet != null, nextIsHold: nextHold != null }));
	const phase = $derived(restPhase({ running: workout.restRunning, remainingSec: workout.restRemaining }));
	const tally = $derived(setTally(workout.session?.exercises ?? []));
	const held = $derived(workout.holdElapsedSec);
	const holdTarget = $derived(workout.hold?.targetSec ?? 0);
	const reached = $derived.by(() => {
		if (mode !== 'holding') return false;
		if (holdTarget <= 0) return false;
		return held >= holdTarget;
	});
	const restOver = $derived.by(() => {
		if (mode !== 'resting') return false;
		return workout.restRemaining < 0;
	});

	const caption = $derived.by(() => {
		if (mode === 'resting') return phase === 'running' ? 'rest' : phase;
		if (mode === 'holding') return 'hold';
		return 'elapsed';
	});
	const digits = $derived.by(() => {
		if (mode === 'resting') return shortClock(workout.restRemaining);
		if (mode === 'holding') return shortClock(held);
		return elapsedClock(workout.elapsedSec);
	});
	const label = $derived.by(() => {
		if (mode === 'resting') return readoutLabel({ mode, phase, remainingSec: workout.restRemaining });
		if (mode === 'holding') return readoutLabel({ mode, heldSec: held, targetSec: holdTarget });
		return readoutLabel({ mode, elapsedSec: workout.elapsedSec, done: tally.done, total: tally.total });
	});

	// slot B: +15 / Resume / Start / Cancel — slot C: Skip / Undo
	type B = 'add15' | 'resume' | 'start' | 'cancel';
	const slotB = $derived.by((): B | null => {
		if (mode === 'resting') return phase === 'paused' ? 'resume' : 'add15';
		if (mode === 'holding') return 'cancel';
		if (mode === 'hold-ready') return 'start';
		return null;
	});
	const undoToken = $derived(workout.skipUndoToken);
	const slotC = $derived.by((): 'skip' | 'undo' | null => {
		if (mode === 'resting') return 'skip';
		if (mode === 'holding') return null;
		return undoToken != null ? 'undo' : null;
	});
	const labelB = $derived.by(() => {
		if (slotB === 'add15') return PILL_LABELS.add15;
		if (slotB === 'resume') return PILL_LABELS.resume;
		if (slotB === 'cancel') return PILL_LABELS.cancelHold;
		if (slotB === 'start' && nextHold) return startHoldLabel(nextHold.targetSec, nextHold.name, nextHold.which);
		return '';
	});

	// ── what VoiceOver hears for the pill's own events (not the countdown: RestBanner's)
	let announce = $state('');
	async function say(text: string) {
		announce = '';
		await tick();
		announce = text;
	}
	let wasReached = false;
	$effect(() => {
		if (reached && !wasReached) void say('Hold target reached');
		wasReached = reached;
	});

	// ── the double-tap guard ($lib/workoutTimer tapIgnored): a tap that changes the pill
	// puts a new button under the same finger (the pill grows up from its bottom), so a
	// second tap on that spot within half a second is ignored. Only taps on the pill arm
	// it: when something else changes the pill (a set ticked on the list, Undo running
	// out) the guard is dropped, so the next tap there is never swallowed.
	let lastTap: PillTap | null = null;
	let pillActing = false;
	$effect(() => {
		void mode;
		void slotB;
		void slotC;
		if (pillActing) pillActing = false;
		else lastTap = null;
	});
	const boxOf = (e: MouseEvent) => (e.currentTarget as HTMLElement).getBoundingClientRect();
	/** false: a double tap landing on the button that took the last one's place */
	function tapAllowed(e: MouseEvent): boolean {
		return !tapIgnored(lastTap, Date.now(), boxOf(e));
	}
	/** this tap changed the pill: arm the guard over the button it pressed */
	function acted(e: MouseEvent) {
		lastTap = { atMs: Date.now(), box: boxOf(e) };
		pillActing = true;
	}

	function tapB(e: MouseEvent) {
		if (!tapAllowed(e)) return;
		if (slotB === 'add15') workout.adjustRest(15); // +15 twice is meant: it does not arm the guard
		else if (slotB === 'resume') {
			workout.togglePause();
			acted(e);
		} else if (slotB === 'cancel') {
			workout.cancelHold();
			acted(e);
		} else if (slotB === 'start' && nextHold) {
			if (workout.startHold(nextHold.ex, nextHold.set)) {
				acted(e);
				void say(nextHold.targetSec > 0 ? `Hold started, ${shortClock(nextHold.targetSec)} to go` : 'Hold started');
			}
		}
	}
	function tapC(e: MouseEvent) {
		if (!tapAllowed(e)) return;
		if (slotC === 'skip') {
			if (workout.skipRestUndoable() != null) {
				acted(e);
				void say('Rest skipped. Undo is available for 5 seconds');
			}
		} else if (slotC === 'undo' && undoToken != null) {
			if (workout.undoSkipRest(undoToken)) {
				acted(e);
				void say('Rest restored');
			}
		}
	}
	let readoutEl = $state<HTMLButtonElement>();
	let slotCEl = $state<HTMLButtonElement>();
	async function tapStop(e: MouseEvent) {
		if (!tapAllowed(e)) return;
		const hadFocus = document.activeElement === e.currentTarget;
		const box = boxOf(e);
		// the seconds Stop WROTE — one clock reading for the cell, the digits and this
		const secs = workout.stopHold();
		if (secs == null) return;
		lastTap = { atMs: Date.now(), box };
		pillActing = true;
		void say(`Hold logged, ${shortClock(secs)}`);
		await tick();
		// Stop goes away with the hold: focus moves on to what took its place (Skip), or the read-out
		if (hadFocus) (slotCEl ?? readoutEl)?.focus({ preventScroll: true });
	}
	function tapReadout() {
		onshow(mode === 'resting' ? 'rest' : 'set');
	}

	// A focused button whose slot just went (Undo after its 5 s, Cancel when a rest takes
	// over…): focus to the read-out rather than to the page's top.
	let focusedEl: HTMLElement | null = null;
	$effect(() => {
		void slotB;
		void slotC;
		void mode;
		void tick().then(() => {
			const el = focusedEl;
			if (!el || el.isConnected) return;
			focusedEl = null;
			if (document.activeElement === document.body) readoutEl?.focus({ preventScroll: true });
		});
	});
</script>

<section
	class="workout-timer"
	aria-label="Timer"
	inert={blocked}
	aria-hidden={blocked ? 'true' : undefined}
	onfocusin={(e) => (focusedEl = e.target instanceof HTMLElement ? e.target : null)}
>
	<div class="workout-timer-pill glass glass-md" class:is-over={restOver} class:is-reached={reached} data-mode={mode}>
		<button class="workout-timer-readout" type="button" aria-label={label} onclick={tapReadout} bind:this={readoutEl}>
			<span class="wt-cap" aria-hidden="true">{caption}</span>
			<span class="wt-digits" class:is-long={digits.length > 5} aria-hidden="true">{digits}</span>
			{#if mode === 'resting'}
				<span class="wt-bar" aria-hidden="true"><i style="width:{restFraction(workout.restRemaining, workout.restSeedSec) * 100}%"></i></span>
			{:else if mode === 'holding'}
				{#if holdTarget > 0}<span class="wt-sub" aria-hidden="true">/&nbsp;{shortClock(holdTarget)}</span>{/if}
			{:else}
				<span class="wt-sub" aria-hidden="true">{tally.done}/{tally.total}</span>
				<span class="wt-sub" aria-hidden="true">sets</span>
			{/if}
		</button>
		{#if slotB}
			<button class="workout-timer-btn workout-timer-tick" class:is-start={slotB === 'start'} type="button" aria-label={labelB} onclick={tapB}>
				{#if slotB === 'add15'}
					<span class="wt-btn-text" aria-hidden="true">+15</span>
				{:else if slotB === 'resume'}
					<Icon name="play" size={16} />
				{:else if slotB === 'cancel'}
					<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
				{:else}
					<Icon name="play" size={13} />
					{#if nextHold && nextHold.targetSec > 0}<span class="wt-btn-sub" aria-hidden="true">{shortClock(nextHold.targetSec)}</span>{/if}
				{/if}
			</button>
		{/if}
		{#if slotC}
			<button class="workout-timer-btn workout-timer-tick" class:is-undo={slotC === 'undo'} type="button" aria-label={slotC === 'skip' ? PILL_LABELS.skip : PILL_LABELS.undo} onclick={tapC} bind:this={slotCEl}>
				{#if slotC === 'skip'}
					<Icon name="skip" size={16} />
				{:else}
					<span class="wt-btn-text" aria-hidden="true">Undo</span>
				{/if}
			</button>
		{/if}
		{#if mode === 'holding'}
			<button class="workout-timer-btn workout-timer-stop" type="button" aria-label={stopHoldLabel(held)} onclick={tapStop}>
				<Icon name="check" size={18} sw={2.6} color="#fff" />
			</button>
		{/if}
	</div>
	<span class="sr-only" role="status" aria-live="polite">{announce}</span>
</section>
