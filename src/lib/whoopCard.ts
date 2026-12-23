// What the Whoop card on Home says. It used to exist only when there were numbers: it
// arrived after its network reads and pushed Start down under the thumb, and it vanished
// without a word when Whoop dropped the connection. Now every state of a connection has a
// card, and Home draws them all at one height.
import type { WhoopToday } from '$lib/stores/whoop.svelte';

export interface WhoopCardInput {
	connected: boolean;
	/** Whoop ended the connection, and the user has neither reconnected nor dismissed it */
	dropped: boolean;
	/** numbers fetched today, and never any others */
	today: WhoopToday | null;
	/** how the last read finished TODAY ended; null before the first */
	lastRead: 'answered' | 'failed' | null;
	/** a read is under way */
	reading: boolean;
}

export type WhoopCard =
	/** the three places; dashes in all of them until the first read of the day is back */
	| { kind: 'loading' | 'numbers'; kpis: { v: string; l: string }[] }
	/** two short lines instead */
	| { kind: 'unscored' | 'failed' | 'dropped'; title: string; sub: string };

/** The card to show, or null for none: Whoop was never connected, or was disconnected by
 *  the user. */
export function whoopCard(w: WhoopCardInput): WhoopCard | null {
	if (!w.connected) {
		return w.dropped ? { kind: 'dropped', title: 'Whoop disconnected', sub: 'Tap to reconnect' } : null;
	}
	if (w.today && hasNumbers(w.today)) return { kind: 'numbers', kpis: kpisOf(w.today) };
	// Asked again on every opening until there is a score: the words stay while it asks,
	// or they would blink each time.
	if (w.lastRead === 'answered') {
		return { kind: 'unscored', title: 'No score yet today', sub: 'It shows once Whoop has synced' };
	}
	// …but a try after a failure must show that something is happening
	if (w.lastRead === 'failed' && !w.reading) {
		return { kind: 'failed', title: 'Couldn’t reach Whoop', sub: 'Tap to try again' };
	}
	return { kind: 'loading', kpis: kpisOf({}) };
}

/** The most each place ever holds. Home lays this out unseen behind whatever the card
 *  says, so the card is as tall as its numbers in every state and at every text size
 *  (a label that wraps in one state has already wrapped in all of them). */
export const WIDEST_KPIS = kpisOf({ recoveryScore: 100, dayStrain: 20.9, sleepHours: 10, sleepPerformancePct: 100 });

function hasNumbers(t: WhoopToday): boolean {
	return typeof t.recoveryScore === 'number' || typeof t.dayStrain === 'number' || typeof t.sleepHours === 'number';
}

function kpisOf(t: WhoopToday): { v: string; l: string }[] {
	return [
		{ v: t.recoveryScore != null ? `${Math.round(t.recoveryScore)}%` : '—', l: 'recovery' },
		{ v: t.dayStrain != null ? t.dayStrain.toFixed(1) : '—', l: 'day strain' },
		{
			v: t.sleepHours != null ? hoursClock(t.sleepHours) : '—',
			l: t.sleepPerformancePct != null ? `sleep · ${Math.round(t.sleepPerformancePct)}%` : 'sleep'
		}
	];
}

/** 7.2 hours → "7:12" */
function hoursClock(h: number): string {
	const min = Math.round(h * 60);
	return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
}
