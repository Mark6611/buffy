// The day on screen. iOS keeps the app in memory for days, so "now" read once when a
// screen was built is yesterday by the morning: Home opened on yesterday's date, week and
// "Last trained today", and yesterday's Whoop recovery stood in for today's. What depends
// on the day derives from this store, and is drawn again when the day turns.
import { localDayKey, msToNextDay } from '$lib/today';

class TodayStore {
	/** the local day, "2026-12-23" — changes once a day */
	key = $state(localDayKey(new Date()));
	/** a moment in that day, for what takes a `now` (kpis, relativeDayInline) */
	date = $state.raw(new Date());
	/** When the app last came to the front (epoch ms). A request that was out before then
	 *  was cut off by iOS, so its failure says nothing about the connection. */
	openedMs = 0;

	private timer: ReturnType<typeof setTimeout> | null = null;

	constructor() {
		if (typeof document === 'undefined') return; // unit tests, the server
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') this.opened();
		});
		if (typeof window !== 'undefined') {
			// `persisted`: brought back whole from the browser's cache. The ordinary pageshow of
			// a first load is not a return to anything.
			window.addEventListener('pageshow', (e) => (e.persisted ? this.opened() : this.look()));
		}
		this.armMidnight();
	}

	/** Is it still this day? Asks the clock itself, so the answer is right even between
	 *  midnight and the moment this store hears of it; reading `key` as well is what has
	 *  whatever shows the answer drawn again when the day turns. */
	is(day: string): boolean {
		void this.key;
		return day === localDayKey(new Date());
	}

	private opened() {
		this.openedMs = Date.now();
		this.look();
	}

	private look() {
		const now = new Date();
		const key = localDayKey(now);
		if (key !== this.key) {
			this.date = now;
			this.key = key;
		}
		this.armMidnight();
	}

	/** For midnight passing with the app open. iOS freezes timers while it is not, so this
	 *  is set again, from the real time, on every return. */
	private armMidnight() {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = setTimeout(() => this.look(), msToNextDay(new Date()));
	}
}

export const today = new TodayStore();
