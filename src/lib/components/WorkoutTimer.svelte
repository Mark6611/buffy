<script lang="ts">
	// The timer in the folded iPhone Duo's status column, on the live workout. The rail of
	// sections (StatusRail) steps aside here on purpose — a tap in the column must never
	// leave the workout — so this pill takes the empty column instead, and NEVER
	// navigates: it reads out the clock that matters now and carries the controls a set
	// needs, under the right thumb. When it shows is the page's call ($lib/workoutTimer
	// timerPillShown); what it shows is decided here, from the store.
	//
	//   lifting     workout clock + "3/15 sets" · Done; tap the read-out → the current set
	//   resting     rest countdown on a solid tile (red and counting up once over, pale
	//               while paused) · Done (the next set) · +15 (Resume) · Skip, then Undo
	//               for 5 s; tap the read-out → the rest banner
	//   hold-ready  the next set is a timed hold: Start in Done's place, with its target
	//   holding     the hold counting up (the tile turns solid at the target) · Stop, Cancel
	//
	// Every button keeps its place across states ($lib/workoutTimer pillButtons), so the
	// thumb can stay put: Done, rest, Done. On a detour from the workout (DetourTimer:
	// adding an exercise) there is no set list to act on: no `onshow` makes the read-out
	// plain text, no `ondone` leaves out Done and Start.
	//
	// Done and Stop are ONE element: they log a set and have that haptic, and must never
	// carry the light-tick class ($lib/navMotion LIGHT_HAPTIC, checked on the click AFTER
	// the state has moved on). Start is its own element, which does.
	// The digits are aria-hidden — RestBanner owns the rest's live region — and the
	// status line below speaks only for the pill's own events.
	import { tick } from 'svelte';
	import Icon from './Icon.svelte';
	import { workout } from '$lib/stores/workout.svelte';
	import { elapsedClock, shortClock } from '$lib/format';
	import { nextOpenSet } from '$lib/workoutNow';
	import {
		LOG_GRACE_MS,
		PILL_LABELS,
		buttonName,
		doneLabel,
		holdTargetSec,
		holdWhich,
		isHoldExercise,
		pillButtons,
		pillMode,
		readoutLabel,
		readoutText,
		restFraction,
		restPhase,
		setTally,
		skippedPast,
		startHoldLabel,
		stopHoldLabel,
		tapIgnored,
		tileClock,
		whichShort,
		type PillTap,
		type ReadoutView
	} from '$lib/workoutTimer';

	let {
		blocked = false,
		onshow,
		ondone,
		onlogged
	}: {
		blocked?: boolean;
		/** the read-out was tapped: bring this into view (absent: the read-out is plain text) */
		onshow?: (what: 'set' | 'rest') => void;
		/** log this set (absent: nothing here logs — no Done, no Start) */
		ondone?: (at: { ex: number; set: number }) => void;
		/** Stop has just logged a hold itself (the store's stopHold): the list can follow */
		onlogged?: () => void;
	} = $props();

	const next = $derived(nextOpenSet(workout.session?.exercises ?? [], workout.activeEx, workout.activeSet));
	const nextHold = $derived.by(() => {
		if (!next) return null;
		const ex = workout.meta[next.ex];
		if (!isHoldExercise(ex)) return null;
		const sets = workout.session?.exercises[next.ex]?.sets;
		if (!sets) return null;
		return { ex: next.ex, set: next.set, targetSec: holdTargetSec(sets[next.set], ex), name: ex?.name ?? 'Hold', which: holdWhich(sets, next.set) };
	});
	/** the set Done would log: its exercise and its name, for the button and VoiceOver */
	const nextSet = $derived.by(() => {
		if (!next) return null;
		const sets = workout.session?.exercises[next.ex]?.sets;
		if (!sets) return null;
		return { ex: next.ex, set: next.set, name: workout.meta[next.ex]?.name ?? 'Exercise', which: holdWhich(sets, next.set), short: whichShort(sets, next.set) };
	});
	/** the user has gone past it: the button names the exercise, not only the set */
	const nextIsBehind = $derived(next ? skippedPast(workout.session?.exercises ?? [], next) : false);
	const names = $derived(workout.meta.map((ex) => ex?.name ?? ''));
	const canLog = $derived(ondone != null);
	const nextIsHold = $derived(canLog ? nextHold != null : false);
	const mode = $derived(pillMode({ holding: workout.hold != null, resting: workout.restForSet != null, nextIsHold }));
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
		if (mode === 'resting') return tileClock(workout.restRemaining, shortClock);
		if (mode === 'holding') return tileClock(held, shortClock);
		return tileClock(workout.elapsedSec, elapsedClock);
	});
	const view = $derived.by((): ReadoutView => {
		if (mode === 'resting') return { mode, phase, remainingSec: workout.restRemaining };
		if (mode === 'holding') return { mode, heldSec: held, targetSec: holdTarget };
		return { mode, elapsedSec: workout.elapsedSec, done: tally.done, total: tally.total };
	});

	const undoToken = $derived(workout.skipUndoToken);
	const nextKind = $derived.by((): 'set' | 'hold' | null => {
		if (nextHold) return 'hold';
		return nextSet ? 'set' : null;
	});
	const buttons = $derived(pillButtons({ mode, phase, next: nextKind, undo: undoToken != null, canLog }));
	const main = $derived(buttons.main);
	const side = $derived(buttons.side);
	const end = $derived(buttons.end);
	const labelMain = $derived.by(() => {
		if (main === 'stop') return stopHoldLabel(held);
		if (main === 'start' && nextHold) return startHoldLabel(nextHold.targetSec, nextHold.name, nextHold.which);
		if (main === 'done' && nextSet) return doneLabel(nextSet.name, nextSet.which);
		return '';
	});
	const labelSide = $derived.by(() => {
		if (side === 'add15') return PILL_LABELS.add15;
		if (side === 'resume') return PILL_LABELS.resume;
		return PILL_LABELS.cancelHold;
	});
	// While a rest runs its tile is the solid block and Done steps back; once it is over
	// both call: red, and Done again
	const mainQuiet = $derived.by(() => {
		if (mode !== 'resting') return false;
		return phase !== 'over';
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
	// can leave another button's work under the same finger (Done → the next set's Done),
	// so a second tap on that spot is ignored for a moment. Only taps on the pill arm it:
	// when something else changes the pill (a set ticked on the list, Undo running out)
	// the guard is dropped, so the next tap there is never swallowed.
	let lastTap: PillTap | null = null;
	let pillActing = false;
	$effect(() => {
		void mode;
		void main;
		void side;
		void end;
		if (pillActing) pillActing = false;
		else lastTap = null;
	});
	const boxOf = (e: MouseEvent) => (e.currentTarget as HTMLElement).getBoundingClientRect();
	/** false: a double tap landing on the button that took the last one's place */
	function tapAllowed(e: MouseEvent, graceMs?: number): boolean {
		return !tapIgnored(lastTap, Date.now(), boxOf(e), graceMs);
	}
	/** this tap changed the pill: arm the guard over the button it pressed */
	function acted(box: PillTap['box']) {
		lastTap = { atMs: Date.now(), box };
		pillActing = true;
	}

	let readoutEl = $state<HTMLElement>();
	let mainEl = $state<HTMLButtonElement>();
	/** Done and Stop: both log a set (the store's own haptic) */
	function tapLog(e: MouseEvent) {
		if (!tapAllowed(e, LOG_GRACE_MS)) return;
		const box = boxOf(e);
		if (main === 'stop') {
			// the seconds Stop WROTE — one clock reading for the cell, the digits and this
			const secs = workout.stopHold();
			if (secs == null) return;
			acted(box);
			void say(`Hold logged, ${shortClock(secs)}`);
			onlogged?.();
			return;
		}
		if (main !== 'done') return;
		const at = nextSet;
		if (!at || !ondone) return;
		ondone({ ex: at.ex, set: at.set });
		acted(box);
		void say(`${at.name} ${at.which} logged`);
	}
	async function tapStart(e: MouseEvent) {
		if (!nextHold || !tapAllowed(e, LOG_GRACE_MS)) return;
		const at = nextHold;
		const hadFocus = document.activeElement === e.currentTarget;
		const box = boxOf(e);
		// getting into the next hold ends the rest, as ticking the next set does
		if (workout.restForSet) workout.skipRest();
		if (!workout.startHold(at.ex, at.set)) return;
		acted(box);
		void say(at.targetSec > 0 ? `Hold started, ${shortClock(at.targetSec)} to go` : 'Hold started');
		await tick();
		// Start is its own element: focus moves on to Stop, which took its place
		if (hadFocus) mainEl?.focus({ preventScroll: true });
	}
	function tapSide(e: MouseEvent) {
		if (!tapAllowed(e)) return;
		if (side === 'add15') workout.adjustRest(15); // +15 twice is meant: it does not arm the guard
		else if (side === 'resume') {
			workout.togglePause();
			acted(boxOf(e));
		} else if (side === 'cancel') {
			workout.cancelHold();
			acted(boxOf(e));
		}
	}
	function tapEnd(e: MouseEvent) {
		if (!tapAllowed(e)) return;
		if (end === 'skip') {
			const box = boxOf(e);
			if (workout.skipRestUndoable() != null) {
				acted(box);
				void say('Rest skipped. Undo is available for 5 seconds');
			}
		} else if (end === 'undo' && undoToken != null) {
			const box = boxOf(e);
			if (workout.undoSkipRest(undoToken)) {
				acted(box);
				void say('Rest restored');
			}
		}
	}
	function tapReadout() {
		onshow?.(mode === 'resting' ? 'rest' : 'set');
	}

	// A focused button that just went (Undo after its 5 s, Cancel when a rest takes over…):
	// focus to the read-out rather than to the page's top.
	let focusedEl: HTMLElement | null = null;
	$effect(() => {
		void main;
		void side;
		void end;
		void mode;
		void tick().then(() => {
			const el = focusedEl;
			if (!el || el.isConnected) return;
			focusedEl = null;
			if (document.activeElement === document.body) readoutEl?.focus({ preventScroll: true });
		});
	});
</script>

{#snippet face()}
	<span class="wt-cap" aria-hidden="true">{caption}</span>
	<span class="wt-digits" class:is-mid={digits.length === 5} class:is-long={digits.length > 5} aria-hidden="true">{digits}</span>
	{#if mode === 'resting'}
		<span class="wt-bar" aria-hidden="true"><i style="width:{restFraction(workout.restRemaining, workout.restSeedSec) * 100}%"></i></span>
	{:else if mode === 'holding'}
		{#if holdTarget > 0}<span class="wt-sub" aria-hidden="true">of {shortClock(holdTarget)}</span>{/if}
	{:else}
		<span class="wt-sub wt-tally" aria-hidden="true">{tally.done}/{tally.total}</span>
		<span class="wt-sub" aria-hidden="true">sets</span>
	{/if}
{/snippet}

<section
	class="workout-timer"
	aria-label="Timer"
	inert={blocked}
	aria-hidden={blocked ? 'true' : undefined}
	onfocusin={(e) => (focusedEl = e.target instanceof HTMLElement ? e.target : null)}
>
	<div class="workout-timer-pill glass glass-md" class:is-over={restOver} class:is-paused={phase === 'paused'} class:is-reached={reached} data-mode={mode}>
		{#if onshow}
			<button class="workout-timer-readout" type="button" aria-label={readoutLabel(view)} onclick={tapReadout} bind:this={readoutEl}>
				{@render face()}
			</button>
		{:else}
			<div class="workout-timer-readout" tabindex="-1" bind:this={readoutEl}>
				{@render face()}
				<span class="sr-only">{readoutText(view)}</span>
			</div>
		{/if}
		{#if main === 'start'}
			<button class="workout-timer-btn workout-timer-main workout-timer-tick" class:is-quiet={mainQuiet} type="button" aria-label={labelMain} onclick={tapStart}>
				<Icon name="play" size={nextIsBehind ? 18 : 22} />
				<span class="wt-btn-text" aria-hidden="true">Start</span>
				{#if nextIsBehind && nextHold}<span class="wt-btn-sub is-name" aria-hidden="true">{buttonName(nextHold.name, names)}</span>
				{:else if nextHold && nextHold.targetSec > 0}<span class="wt-btn-sub" aria-hidden="true">{shortClock(nextHold.targetSec)}</span>{/if}
			</button>
		{:else if main}
			<button class="workout-timer-btn workout-timer-main" class:is-quiet={mainQuiet} type="button" aria-label={labelMain} onclick={tapLog} bind:this={mainEl}>
				<Icon name="check" size={nextIsBehind && main === 'done' ? 18 : 24} sw={2.6} />
				<span class="wt-btn-text" aria-hidden="true">{main === 'stop' ? 'Stop' : 'Done'}</span>
				{#if main === 'done' && nextSet}<span class="wt-btn-sub" class:is-name={nextIsBehind} aria-hidden="true">{nextIsBehind ? buttonName(nextSet.name, names) : nextSet.short}</span>{/if}
			</button>
		{/if}
		{#if side}
			<button class="workout-timer-btn workout-timer-tick" type="button" aria-label={labelSide} onclick={tapSide}>
				{#if side === 'add15'}
					<span class="wt-btn-num" aria-hidden="true">+15</span>
				{:else if side === 'resume'}
					<Icon name="play" size={18} />
					<span class="wt-btn-text" aria-hidden="true">Resume</span>
				{:else}
					<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
					<span class="wt-btn-text" aria-hidden="true">Cancel</span>
				{/if}
			</button>
		{/if}
		{#if end}
			<button class="workout-timer-btn workout-timer-tick" class:is-undo={end === 'undo'} type="button" aria-label={end === 'skip' ? PILL_LABELS.skip : PILL_LABELS.undo} onclick={tapEnd}>
				{#if end === 'skip'}
					<Icon name="skip" size={18} />
					<span class="wt-btn-text" aria-hidden="true">Skip</span>
				{:else}
					<span class="wt-btn-num is-word" aria-hidden="true">Undo</span>
				{/if}
			</button>
		{/if}
	</div>
	<span class="sr-only" role="status" aria-live="polite">{announce}</span>
</section>
