// What Finish asks before it saves. Pure, so the conditions live in .ts (the Svelte
// files must not mix || and &&) and are unit-tested.
import type { LoggedExercise } from '$lib/types';
import { isWarmup } from '$lib/setKind';

/**
 * Working sets left unticked in exercises the user had STARTED (at least one set
 * ticked). Finish keeps only ticked sets, so these are dropped — and a set done but
 * not ticked (the last set of the last exercise, typically) looked saved and was not.
 * Exercises never started and skipped warm-ups are deliberate and do not count.
 */
export function untickedInStarted(exercises: readonly LoggedExercise[]): number {
	let count = 0;
	for (const le of exercises) {
		if (!le.sets.some((set) => set.completed)) continue;
		for (const set of le.sets) {
			if (set.completed) continue;
			if (isWarmup(set)) continue;
			count++;
		}
	}
	return count;
}

/** Past this long since the last set, the workout was probably left running. */
export const IDLE_AFTER_LAST_SET_MS = 2 * 3600 * 1000;

/**
 * Whether Finish should offer to end the workout at its last set instead of now: a
 * forgotten Finish otherwise saved — and wrote to Apple Health, with a calorie
 * estimate that scales with duration — a workout many hours long.
 */
export function leftRunning(lastSetAtMs: number, nowMs: number): boolean {
	if (!(lastSetAtMs > 0)) return false;
	return nowMs - lastSetAtMs > IDLE_AFTER_LAST_SET_MS;
}

/** Open this long with no record of when its last set was logged, a workout was left
 *  running too — one restored from an older build, which did not keep that time. */
export const LONG_OPEN_MS = 6 * 3600 * 1000;

/** Finish this soon after ticking a set that ended a >2 h gap, and that tick was the
 *  forgotten last set — not a workout resumed after a long break. */
export const CATCH_UP_MS = 15 * 60 * 1000;

export type EndQuestion =
	| { kind: 'lastSet'; at: number; afterBreak: boolean }
	| { kind: 'longOpen' }
	| null;

/**
 * What Finish asks about the END of the workout, if anything:
 * - "lastSet": end at the last set — it was over 2 h ago; or a set was just ticked after
 *   a gap of over 2 h (the forgotten last one, ticked on the way out: afterBreak, `at` is
 *   the last set before the gap);
 * - "longOpen": the last set's time is unknown (a snapshot from build ≤26 — still unknown
 *   after a set is ticked on the way out: lastSetUnknown) but the workout has been open
 *   for over 6 h — warn that ending now saves all of it.
 * Nothing when no set is ticked: Finish saves nothing then, and asks to discard instead.
 */
export function endQuestion(
	w: {
		lastSetAtMs: number;
		idleFromMs?: number;
		resumedAtMs?: number;
		lastSetUnknown?: boolean;
		startedAtMs: number;
		anySetLogged: boolean;
	},
	nowMs: number
): EndQuestion {
	if (!w.anySetLogged) return null;
	if (leftRunning(w.lastSetAtMs, nowMs)) return { kind: 'lastSet', at: w.lastSetAtMs, afterBreak: false };
	const idleFrom = w.idleFromMs ?? 0;
	const resumedAt = w.resumedAtMs ?? 0;
	if (idleFrom > 0 && resumedAt > 0 && nowMs - resumedAt <= CATCH_UP_MS) {
		return { kind: 'lastSet', at: idleFrom, afterBreak: true };
	}
	if (w.lastSetAtMs > 0 && !w.lastSetUnknown) return null;
	if (!(nowMs - w.startedAtMs > LONG_OPEN_MS)) return null;
	return { kind: 'longOpen' };
}

/** "19:10", or "Sat 19:10" when it was not today. */
export function clockAt(ms: number, nowMs: number): string {
	const at = new Date(ms);
	const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	if (at.toDateString() === new Date(nowMs).toDateString()) return time;
	return `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}
