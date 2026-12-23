// The timer pill in the folded iPhone Duo's status column, on the live workout
// (WorkoutTimer.svelte): when it shows, what it shows, and what it says. Pure, so the
// rules are pinned by tests.
//
// The status-column rail (StatusRail) steps aside in the live workout: a tap there must
// never leave the workout. This pill takes the empty column instead, and never
// navigates — it reads out the clock that matters now (the workout, the rest, a timed
// hold) and carries the controls a set needs, under the right thumb: Done first, so a
// whole workout can be logged from one spot.
import type { Exercise, LoggedExercise, LoggedSet } from './types';
import { isSkippedWarmup, isWarmup, setNames } from './setKind';
import { elapsedClock, shortClock } from './format';
import { groupBounds, workRows } from './workoutOrder';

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

/**
 * A rest's length after −15 or +15. Adding to one that has run out starts from now: at 0:40
 * over, +15 is fifteen seconds more, as the Lock Screen's +30 already is. Never under 5 s.
 */
export function restSeedAfter(seedSec: number, elapsedSec: number, delta: number): number {
	const from = delta > 0 ? Math.max(seedSec, elapsedSec) : seedSec;
	return Math.max(5, Math.round(from + delta));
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

/** The same, short enough for the Done button: "set 2", "warm-up". */
export function whichShort(sets: readonly LoggedSet[], index: number): string {
	const name = setNames(sets)[index];
	if (!name) return '';
	return isWarmup(sets[index]) ? 'warm-up' : `set ${name.mark}`;
}

/**
 * Whether the workout has gone past the set `at`: one that comes after it in the logging
 * order is done. The machine was busy, say, so the user went on, finished that exercise,
 * and what comes next is the one passed over ($lib/workoutOrder nextUp).
 *
 * In a superset the order is every warm-up, one exercise after the other, then rounds
 * (workoutOrder.ts): A1, B1, A2 is the usual way round; A2 done before B1 (straight
 * sets), or B1 before A1, has gone past.
 */
export function skippedPast(exercises: readonly LoggedExercise[], at: { ex: number; set: number }): boolean {
	const { start, end } = groupBounds(exercises, at.ex);
	if (exercises.slice(end + 1).some((le) => le.sets.some((set) => set.completed))) return true;
	if (start === end) return false;
	const round = workRows(exercises[at.ex].sets).indexOf(at.set); // −1: a warm-up, before every round
	if (round < 0) {
		const partners = exercises.slice(at.ex + 1, end + 1);
		if (partners.some((le) => le.sets.some((set) => isWarmup(set) && set.completed))) return true;
	}
	for (let g = start; g <= end; g++) {
		const { sets } = exercises[g];
		const past = workRows(sets).some((row, k) => {
			if (!sets[row].completed) return false;
			return k > round || (k === round && g > at.ex);
		});
		if (past) return true;
	}
	return false;
}

/**
 * Whether Done and Start name the exercise they act on: when the workout has gone past it,
 * "set 1" reads as the one being trained. Not once the same exercise is under way again
 * further down (heavy, then lighter): its name would say just that, and "set 3" tells more.
 */
export function namesExercise(exercises: readonly LoggedExercise[], at: { ex: number; set: number }): boolean {
	if (!skippedPast(exercises, at)) return false;
	const { exerciseId } = exercises[at.ex];
	const again = exercises.slice(at.ex + 1).some((le) => le.exerciseId === exerciseId && le.sets.some((set) => set.completed));
	return !again;
}

const EQUIPMENT = /^(?:barbell|dumbbell|kettlebell|cable|machine|smith machine|ez[- ]bar)\s+(?=\S+\s+\S)/i;

/** An exercise's name for a 64pt button: without the equipment it starts with, which tells
 *  the least ("Dumbbell…" is half the list), as long as two words are left to know it by —
 *  and none of the workout's `others` comes down to the same: the cable and the dumbbell
 *  lateral raise keep theirs. VoiceOver always gets the whole name. */
export function buttonName(name: string, others: readonly string[] = []): string {
	const whole = name.trim();
	const short = whole.replace(EQUIPMENT, '');
	const key = short.toLowerCase();
	const twin = others.some((o) => {
		const other = o.trim();
		return other.toLowerCase() !== whole.toLowerCase() && other.replace(EQUIPMENT, '').toLowerCase() === key;
	});
	return twin ? whole : short;
}

/**
 * The pill's buttons, top to bottom under the read-out — each in its own place, so the
 * thumb learns them:
 *
 *   main   Done (logs the next set and starts its rest) — or Start / Stop when that set
 *          is a timed hold. There in EVERY state, a running rest included: after a rest
 *          the next set is done and logged without pressing Skip first.
 *   side   +15 while a rest runs or has run out, Resume while it is paused, Cancel
 *          while a hold runs
 *   end    Skip while a rest is on, then Undo for a few seconds
 *
 * `canLog` is false on the detours from the workout (DetourTimer): the set list is not on
 * screen, so nothing there may log to it — the rest's own controls stay.
 */
export interface PillButtons {
	main: 'done' | 'start' | 'stop' | null;
	side: 'add15' | 'resume' | 'cancel' | null;
	end: 'skip' | 'undo' | null;
}

export function pillButtons(o: { mode: PillMode; phase: RestPhase; next: 'set' | 'hold' | null; undo: boolean; canLog: boolean }): PillButtons {
	if (o.mode === 'holding') return { main: 'stop', side: 'cancel', end: null };
	let main: PillButtons['main'] = null;
	if (o.canLog && o.next) main = o.next === 'hold' ? 'start' : 'done';
	if (o.mode === 'resting') return { main, side: o.phase === 'paused' ? 'resume' : 'add15', end: 'skip' };
	return { main, side: null, end: o.undo ? 'undo' : null };
}

/** "Done, Dumbbell Bicep Curl set 1 of 3" — starts with the word on the button (Voice
 *  Control), and names the set, which may be scrolled out of sight. */
export function doneLabel(exerciseName: string, which: string): string {
	return `Done, ${`${exerciseName} ${which}`.trim()}`;
}

/** "45-second", "1-minute", "90-second": how a hold's length is spoken. */
export function holdLengthWords(sec: number): string {
	const s = Math.max(0, Math.round(sec));
	if (s >= 60 && s % 60 === 0) return `${s / 60}-minute`;
	return `${s}-second`;
}

/** The read-out's digits. The tile takes 7 characters ("1:02:03"); a workout or a rest left
 *  running overnight has 8 and more, and from ten hours the seconds say nothing: "11 h".
 *  The header and the spoken label keep the full time. */
export function tileClock(sec: number, clock: (sec: number) => string): string {
	const s = Math.abs(sec);
	return s >= 36_000 ? `${Math.floor(s / 3600)} h` : clock(sec);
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
	return `${readoutText(v)}. ${v.mode === 'resting' ? 'Show rest controls' : 'Show current set'}`;
}

/** The first half alone: the read-out where a tap does nothing (DetourTimer). */
export function readoutText(v: ReadoutView): string {
	if (v.mode === 'resting') {
		const left = shortClock(Math.max(0, v.remainingSec));
		const over = shortClock(Math.abs(v.remainingSec));
		if (v.phase === 'over') return `Rest over by ${over}`;
		if (v.phase === 'paused') return v.remainingSec < 0 ? `Rest paused, over by ${over}` : `Rest paused, ${left} left`;
		return `Rest, ${left} left`;
	}
	if (v.mode === 'holding') {
		const held = shortClock(v.heldSec);
		return v.targetSec > 0 ? `Holding ${held} of ${shortClock(v.targetSec)}` : `Holding ${held}`;
	}
	return `Elapsed ${elapsedClock(v.elapsedSec)}, ${v.done} of ${v.total} sets logged`;
}

/** Skip's Undo lasts this long. */
export const UNDO_WINDOW_MS = 5000;

/**
 * The pill hangs from the status items and its buttons keep their places, but one tap can
 * still leave a button that does something else under the same finger: Done → the NEXT
 * set's Done, Start → Stop, Stop → Done, Undo → +15, Resume → +15. A quick second tap
 * ("did it register?") must not press it. `last` is the tap that changed the pill (its
 * time, and the box of the button it pressed); a tap within the grace on a button over
 * the same spot is ignored.
 */
export const TAP_GRACE_MS = 500;

/** Longer for the main button, whatever it says: no set is done, held or started within a
 *  second of the last tap there, and a slow double tap would log two (Done), throw away
 *  the rest that just began (Stop → Start) or log a hold of nothing (Start → Stop). */
export const LOG_GRACE_MS = 1000;

export interface PillTap {
	atMs: number;
	box: { left: number; top: number; right: number; bottom: number };
}

export function tapIgnored(last: PillTap | null, nowMs: number, box: { left: number; top: number; right: number; bottom: number }, graceMs: number = TAP_GRACE_MS): boolean {
	if (!last) return false;
	if (nowMs - last.atMs >= graceMs) return false;
	const x = (box.left + box.right) / 2;
	const y = (box.top + box.bottom) / 2;
	if (x < last.box.left) return false;
	if (x > last.box.right) return false;
	if (y < last.box.top) return false;
	return y <= last.box.bottom;
}
