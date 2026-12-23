// Today's recovery state. Two sources, one consumer surface:
//  1. Whoop's official API (when connected) — the REAL branded Recovery %,
//     which always wins because it's the number the user already trusts.
//  2. Apple Health signals (HRV/resting HR/sleep via the wearable's writes),
//     scored by $lib/readiness — the fallback when Whoop isn't connected.
// One store so the home badge, the workout screen and auto-progression all
// agree on the same number. Native-only and opt-in — on web or with both
// sources off, `current` stays null and consumers render nothing.
import { computeReadiness, bandFor, type Readiness } from '$lib/readiness';
import { isNative, readRecoverySignals, type RecoverySignals } from '$lib/native';
import { localDayKey, nightIsOver } from '$lib/today';
import { settings } from './settings.svelte';
import { today } from './today.svelte';
import { whoop } from './whoop.svelte';

// Health data moves slowly (Whoop syncs sleep/HRV once, mornings) — refetching
// more often than this just burns round-trips for identical answers.
const MIN_REFRESH_INTERVAL_MS = 15 * 60_000;

interface Reading {
	current: Readiness | null;
	source: 'whoop' | 'health' | null;
	signals: RecoverySignals;
}
const NOTHING: Reading = { current: null, source: null, signals: {} };

class RecoveryStore {
	// The last reading and the day it was taken, replaced together. Read through the
	// getters: on any later day they answer "nothing", at once and without waiting for a
	// refresh — yesterday's readiness was shown as today's, and could hold a step back.
	private last = $state.raw<Reading>(NOTHING);
	private lastDay = $state('');
	private lastMs = 0;
	private lastFetchMs = 0;
	private inFlight: Promise<void> | null = null;
	private inFlightForced = false;

	get current(): Readiness | null {
		return this.reading().current;
	}
	get source(): 'whoop' | 'health' | null {
		return this.reading().source;
	}
	/** raw signals behind `current` — workout intensity reuses restingHr */
	get signals(): RecoverySignals {
		return this.reading().signals;
	}
	private reading(): Reading {
		return today.is(this.lastDay) ? this.last : NOTHING;
	}

	/** Refresh if due. Cheap to call from any screen; concurrent callers await
	 *  the same pass, so "await refresh()" genuinely means fresh signals. `force` means
	 *  something changed (a source was connected, or turned off), which a pass already
	 *  under way may have missed: it runs again after that one. */
	async refresh(force = false): Promise<void> {
		if (!isNative) return;
		if (this.inFlight) {
			if (!force || this.inFlightForced) return this.inFlight;
			await this.inFlight;
			return this.refresh(true);
		}
		this.inFlightForced = force;
		this.inFlight = this.pass(force).finally(() => {
			this.inFlight = null;
		});
		return this.inFlight;
	}

	/** refresh(), for a caller with someone waiting: comes back after `ms` at the latest and
	 *  never rejects. With Whoop connected a refresh is a network call, and on a gym's weak
	 *  signal the screen looked dead. The refresh carries on, and is there next time. */
	async inTime(ms = 1500): Promise<void> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const enough = new Promise<void>((resolve) => {
			timer = setTimeout(resolve, ms);
		});
		await Promise.race([this.refresh().catch(() => {}), enough]);
		clearTimeout(timer);
	}

	private async pass(force: boolean): Promise<void> {
		// `ready`: at launch this used to run before the stored Whoop connection had been
		// read, take that for "not connected", and read nothing until the next opening.
		// Settings that can't be read are no reason not to ask Whoop.
		await Promise.all([settings.load().catch(() => {}), whoop.ready]);
		const health = settings.current.readRecoveryFromHealth;
		if (!health && !whoop.connected) {
			this.last = NOTHING;
			return;
		}
		const recent = Date.now() - this.lastFetchMs < MIN_REFRESH_INTERVAL_MS;
		if (!force && recent && today.is(this.lastDay)) return; // read at 23:55 is not read for a new day
		if (nightIsOver(this.lastMs)) this.last = NOTHING; // read before bed: not this morning's
		let day: string;
		let askedMs: number;
		let got: Reading;
		do {
			day = localDayKey(new Date());
			askedMs = Date.now();
			got = await this.ask(force);
			// the day turned while it was out, or the night ended: that answer was yesterday's
		} while (!today.is(day) || nightIsOver(askedMs));
		this.last = got;
		this.lastDay = day;
		this.lastMs = Date.now();
	}

	private async ask(force: boolean): Promise<Reading> {
		// Source 1: Whoop's own Recovery % — authoritative when available.
		if (whoop.connected) {
			const t = await whoop.refreshToday(force);
			if (t && typeof t.recoveryScore === 'number') {
				this.lastFetchMs = Date.now();
				return {
					current: { score: t.recoveryScore, band: bandFor(t.recoveryScore), components: {} },
					source: 'whoop',
					signals: { restingHr: t.restingHr }
				};
			}
			// connected but not yet scored this morning — fall through to Health
		}
		// Source 2: Health-derived readiness.
		if (!settings.current.readRecoveryFromHealth) return NOTHING;
		const signals = await readRecoverySignals();
		const current = computeReadiness(signals);
		// Stamp only after a fetch that returned data — an empty answer (Health
		// still indexing, wearable not synced) shouldn't lock in 15 min of null. Nor while
		// Health only stands in for Whoop: this morning's score is asked for until it is there.
		if (Object.keys(signals).length && !whoop.connected) this.lastFetchMs = Date.now();
		return { current, source: current ? 'health' : null, signals };
	}
}

export const recovery = new RecoveryStore();
