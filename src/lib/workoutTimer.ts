// The timer pill in the folded iPhone Duo's status column, on the live workout
// (WorkoutTimer.svelte): when it shows, what it shows, and what it says. Pure, so the
// rules are pinned by tests — and plain .ts on purpose: a mixed ||/&& in a .svelte or
// .svelte.ts file ships with its parentheses stripped (CLAUDE.md, "Svelte gotchas").
//
// The status-column rail (StatusRail) steps aside in the live workout: a tap there must
// never leave the workout. This pill takes the empty column instead, and never
// navigates — it reads out the clock that matters now (the workout, the rest, a timed
// hold) and carries the two or three controls a set needs, under the right thumb.
import type { Exercise, LoggedExercise, LoggedSet } from './types';
import { isSkippedWarmup, isWarmup, setNames } from './setKind';
import { elapsedClock, shortClock } from './format';

/**
 * Whether the pill is up. The status column is on the right (`railOn`, the rail's own
 * rule from the insets), the Duo is FOLDED — the hinge itself says 'closed'
 * (`hingeClosed`: <html data-hinge>, $lib/hinge; so not the open display turned
 * upright, not a Split View half, and not before the first hinge report of a cold
 * launch) — it is not the unfolded split (`split`: hinged and 860pt or wider,
 * `isSplitLayout`, which also follows a live resize), no reference pane is on screen
 * (`paneShown`: the split's left half, or the tabletop pose's raised half, which
 * already show the rest countdown), and a workout is live and not being finished. The
 * keyboard is CSS (app.css: :root[data-typing] / [data-kb] .workout-timer).
 */
export function timerPillShown(o: { railOn: boolean; hingeClosed: boolean; split: boolean; paneShown: boolean; live: boolean; finishing: boolean }): boolean {
	if (!o.railOn) return false;
	if (!o.hingeClosed) return false;
	if (o.split || o.paneShown) return false;
	return o.live && !o.finishing;
}

/**
 * A running hold is thrown away (unlogged) when the folded pose that carries the pill
 * goes: unfolded, a pane on screen, the hinge no longer closed. Not on the rail's own
 * flag — the inset probes flicker while the folded Duo turns on its side, and losing a
 * plank mid-hold to that is worse than anything it would prevent.
 */
export function holdPoseLost(o: { hingeClosed: boolean; split: boolean; paneShown: boolean }): boolean {
	return !o.hingeClosed || o.split || o.paneShown;
}

/**
 * <html data-timer-pill>: the top bar's rest digits step back ONLY while the pill is
 * the thing showing the rest — up, not under a sheet's scrim, and not busy with a
 * timed hold (a hold beats a rest in the pill, pillMode).
 */
export function pillHasTheRest(o: { pillShown: boolean; sheetUp: boolean; holding: boolean }): boolean {
	return o.pillShown && !o.sheetUp && !o.holding;
}

/**
 * "3/15 sets": sets ticked, out of the sets of the session still in play. A warm-up
 * skipped for the working weight (setKind.ts isSkippedWarmup) is not in play — it is
 * never coming, and counted it would hold the tally short of the end for good.
 */
export function setTally(exercises: readonly LoggedExercise[]): { done: number; total: number } {
	let done = 0;
	let total = 0;
	for (const le of exercises) {
		le.sets.forEach((set, r) => {
			if (set.completed) {
				done++;
				total++;
			} else if (!isSkippedWarmup(le.sets, r)) total++;
		});
	}
	return { done, total };
}

/** What the pill is doing: a timed hold running beats a rest running (the user started
 *  it on purpose, and Stop logs it); then a rest; then a timed hold waiting to start
 *  (the next set is a hold); else the workout's own clock. */
export type PillMode = 'lifting' | 'resting' | 'hold-ready' | 'holding';

export function pillMode(o: { holding: boolean; resting: boolean; nextIsHold: boolean }): PillMode {
	if (o.holding) return 'holding';
	if (o.resting) return 'resting';
	return o.nextIsHold ? 'hold-ready' : 'lifting';
}

/** A rest is counting down, has run out (the digits count UP), or is paused. */
export type RestPhase = 'running' | 'over' | 'paused';

export function restPhase(o: { running: boolean; remainingSec: number }): RestPhase {
	if (!o.running) return 'paused';
	return o.remainingSec < 0 ? 'over' : 'running';
}

/** How much of the rest is left, 0..1 — RestBanner's formula, so the two bars agree. */
export function restFraction(remainingSec: number, seedSec: number): number {
	return seedSec > 0 ? Math.max(0, Math.min(1, remainingSec / seedSec)) : 0;
}

/** Whether this exercise's sets are timed holds (the Hold column). */
export function isHoldExercise(ex: Pick<Exercise, 'trackingType'> | undefined): boolean {
	return ex?.trackingType === 'time_hold';
}

/** The hold to aim for: the set's own Hold cell, else the exercise's default target;
 *  0 = none (the hold just counts up, with no buzz). */
export function holdTargetSec(set: Pick<LoggedSet, 'durationSec'> | undefined, ex: Pick<Exercise, 'defaultTargetDurationSec'> | undefined): number {
	const own = set?.durationSec ?? 0;
	if (own > 0) return Math.round(own);
	const dflt = ex?.defaultTargetDurationSec ?? 0;
	return dflt > 0 ? Math.round(dflt) : 0;
}

/** Whole seconds held, as logged: a stopwatch's floor, so the digits on screen and the
 *  number Stop writes are the same number. */
export function heldSeconds(startedAtMs: number, nowMs: number): number {
	return Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
}

/** "set 2 of 3" / "warm-up 1" — working sets numbered among themselves (setKind.ts). */
export function holdWhich(sets: readonly LoggedSet[], index: number): string {
	const name = setNames(sets)[index];
	if (!name) return '';
	if (isWarmup(sets[index])) return name.name.toLowerCase();
	const of = sets.filter((set) => !isWarmup(set)).length;
	return `set ${name.mark} of ${of}`;
}

/** "45-second", "1-minute", "90-second": how a hold's length is spoken. */
export function holdLengthWords(sec: number): string {
	const s = Math.max(0, Math.round(sec));
	if (s >= 60 && s % 60 === 0) return `${s / 60}-minute`;
	return `${s}-second`;
}

export const PILL_LABELS = {
	add15: 'Add 15 seconds of rest',
	skip: 'Skip rest',
	undo: 'Undo skip',
	resume: 'Resume rest',
	cancelHold: 'Cancel hold'
} as const;

/** "Start 45-second hold, Plank set 2 of 3" — no length when there is no target. */
export function startHoldLabel(targetSec: number, exerciseName: string, which: string): string {
	const what = `${exerciseName} ${which}`.trim();
	return targetSec > 0 ? `Start ${holdLengthWords(targetSec)} hold, ${what}` : `Start hold, ${what}`;
}

/** "Stop hold and log 0:47" — the number it is about to write. */
export function stopHoldLabel(heldSec: number): string {
	return `Stop hold and log ${shortClock(heldSec)}`;
}

/** The read-out's name for VoiceOver: what it says, then what a tap does. */
export type ReadoutView =
	| { mode: 'lifting' | 'hold-ready'; elapsedSec: number; done: number; total: number }
	| { mode: 'resting'; phase: RestPhase; remainingSec: number }
	| { mode: 'holding'; heldSec: number; targetSec: number };

export function readoutLabel(v: ReadoutView): string {
	if (v.mode === 'resting') {
		const left = shortClock(Math.max(0, v.remainingSec));
		const over = shortClock(Math.abs(v.remainingSec));
		if (v.phase === 'over') return `Rest over by ${over}. Show rest controls`;
		if (v.phase === 'paused') {
			return v.remainingSec < 0 ? `Rest paused, over by ${over}. Show rest controls` : `Rest paused, ${left} left. Show rest controls`;
		}
		return `Rest, ${left} left. Show rest controls`;
	}
	if (v.mode === 'holding') {
		const held = shortClock(v.heldSec);
		return v.targetSec > 0 ? `Holding ${held} of ${shortClock(v.targetSec)}. Show current set` : `Holding ${held}. Show current set`;
	}
	return `Elapsed ${elapsedClock(v.elapsedSec)}, ${v.done} of ${v.total} sets logged. Show current set`;
}

/** Skip's Undo lasts this long. */
export const UNDO_WINDOW_MS = 5000;

/**
 * The pill is anchored at the bottom and its buttons stack upward, so one tap that
 * changes what the pill shows puts a NEW button under the same finger: Start → Stop
 * (or Cancel), Stop → Skip, Skip → Undo, Undo → Skip, Resume → +15. A quick second
 * tap ("did it register?") must not press that new button. `last` is the tap that
 * changed the pill (its time, and the box of the button it pressed); a tap within
 * TAP_GRACE_MS on a button over the same spot is ignored.
 */
export const TAP_GRACE_MS = 500;

export interface PillTap {
	atMs: number;
	box: { left: number; top: number; right: number; bottom: number };
}

export function tapIgnored(last: PillTap | null, nowMs: number, box: { left: number; top: number; right: number; bottom: number }): boolean {
	if (!last) return false;
	if (nowMs - last.atMs >= TAP_GRACE_MS) return false;
	const x = (box.left + box.right) / 2;
	const y = (box.top + box.bottom) / 2;
	if (x < last.box.left) return false;
	if (x > last.box.right) return false;
	if (y < last.box.top) return false;
	return y <= last.box.bottom;
}
