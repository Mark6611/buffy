// Which day it is, by the phone's own clock and time zone. Never toISOString() for this:
// it answers in UTC, where the day turns at 07:00 in Bangkok. The reactive half, which
// notices the day turning while the app is open, is $lib/stores/today.svelte.

/** The local calendar day as a key to compare: "2026-12-23". */
export function localDayKey(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Milliseconds until the next local day begins. By the calendar, not + 24 h: the night
 *  the clocks change is 23 or 25 hours long. */
export function msToNextDay(now: Date): number {
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}

/** Four in the morning: late enough to be asleep, early enough to be before getting up. */
const MORNING_HOUR = 4;

/**
 * Whether something read at `thenMs`, in the small hours, is last night's by now. The date
 * turns at midnight but the body's day does not: opened at 00:10, before bed, Whoop still
 * gives the day that is ending, and at 07:00 that Recovery is not this morning's.
 */
export function nightIsOver(thenMs: number, now = new Date()): boolean {
	const morning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), MORNING_HOUR).getTime();
	return thenMs < morning && now.getTime() >= morning;
}
