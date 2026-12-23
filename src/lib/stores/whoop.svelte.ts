// Official Whoop API integration (native-only). Tokens live on-device; the
// client secret lives ONLY in the Vercel functions (/api/whoop/*) — Whoop has
// no PKCE and treats every app as a confidential client, so a server-side
// exchange is mandatory, not a choice. Data calls go through the native HTTP
// layer because Whoop's API serves no CORS headers.
//
// Refresh tokens ROTATE: using one invalidates it and returns a replacement,
// with no documented grace window. Hence: single-flight refresh, persist-
// before-first-use ordering, and Preferences (UserDefaults-backed) rather than
// WebView localStorage — the OS can evict WebKit storage under pressure, and
// losing a rotated refresh token means a forced full re-connect.
import { isNative, nativeHttpGet, openAuthBrowser, closeAuthBrowser } from '$lib/native';
import { bestOverlap } from '$lib/whoopMatch';
import { newId } from '$lib/id';
import { localDayKey, nightIsOver } from '$lib/today';
import { today } from './today.svelte';

const SITE = isNative ? 'https://buffy-six.vercel.app' : '';
const AUTH_URL = 'https://api.prod.whoop.com/oauth/oauth2/auth';
const API = 'https://api.prod.whoop.com/developer';
const REDIRECT_URI = 'https://buffy-six.vercel.app/whoop/callback';
const SCOPES = 'read:recovery read:cycles read:sleep read:workout read:profile offline';
const TOKENS_KEY = 'buffy:whoopTokens';
const STATE_KEY = 'buffy:whoopAuthState';
/** "Whoop ended the connection": a mark, not a token and not health data. Beside the
 *  tokens, so that Home can still say so after a relaunch. */
const DROPPED_KEY = 'buffy:whoopDropped';
const DROPPED_ERROR = 'Whoop connection expired — reconnect from Settings.';
const TODAY_TTL_MS = 15 * 60_000;
/** CapacitorHttp waits 600 s by default. Home says "couldn't reach Whoop" well before. */
const GET_TIMEOUT_MS = 20_000;

interface Tokens {
	accessToken: string;
	refreshToken: string;
	/** epoch ms when the access token dies (a safety margin is applied at read) */
	expiresAtMs: number;
}

export interface WhoopToday {
	/** Whoop Recovery %, 0–100 — the real branded score */
	recoveryScore?: number;
	restingHr?: number;
	/** RMSSD ms (NB: different metric from HealthKit's SDNN) */
	hrvMs?: number;
	/** day strain, 0–21 */
	dayStrain?: number;
	/** sleep performance %, 0–100 */
	sleepPerformancePct?: number;
	/** last night's actual sleep (light+SWS+REM), hours */
	sleepHours?: number;
}

export interface WhoopWorkout {
	start: string;
	end: string;
	strain: number;
	avgHr: number;
	maxHr: number;
	/** gross session energy, kJ */
	kilojoule?: number;
	sport?: string;
}

// NB: never return the Preferences plugin proxy from an async function — promise
// resolution probes `.then` on it, which the Capacitor proxy treats as a plugin
// method call and rejects. Await the module, destructure at the call site.
function prefs() {
	return import('@capacitor/preferences');
}

/** Wait for an answer, but no longer than GET_TIMEOUT_MS (then it rejects). Only the
 *  waiting stops. A token exchange carries on: its answer holds the one live refresh token,
 *  it is saved whenever it comes, and the next read joins it (`refreshing`). */
async function inTime<T>(answer: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const tooSlow = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error('Whoop took too long')), GET_TIMEOUT_MS);
	});
	try {
		return await Promise.race([answer, tooSlow]);
	} finally {
		clearTimeout(timer);
	}
}
/** A read of Whoop's API. */
const httpGet = (path: string, token: string): Promise<{ status: number; data: unknown }> =>
	inTime(nativeHttpGet(`${API}${path}`, { Authorization: `Bearer ${token}` }));

/** One answer about today, before it is published. */
interface TodayAnswer {
	/** null: the current cycle was not among it (or nothing came back at all) */
	numbers: WhoopToday | null;
	cycleId: number | null;
	/** something asked for got no answer: offline, a server error, too slow */
	failed: boolean;
}

class WhoopStore {
	connected = $state(false);
	connecting = $state(false);
	/** set when /api/whoop/config says the Vercel env isn't set up yet */
	unconfigured = $state(false);
	/** last user-facing failure — cleared on the next attempt/success */
	lastError = $state('');
	/** Whoop ended the connection, not the user. Kept across launches until they
	 *  reconnect, disconnect or dismiss it. */
	dropped = $state(false);
	/** the stored connection has been read: `connected` and `dropped` can be believed */
	hydrated = $state(false);
	/** today's numbers are being asked for */
	reading = $state(false);

	/** resolves with `hydrated`; never rejects */
	readonly ready: Promise<void>;

	private tokens: Tokens | null = null;
	// What was last fetched and on which day. Read through `today` and `lastRead` only:
	// the app stays in memory overnight, and yesterday's Recovery must not be handed out
	// while this morning's is on its way (or when it never comes).
	private numbers = $state.raw<WhoopToday | null>(null);
	private numbersDay = $state('');
	private readDay = $state('');
	private readResult = $state<'answered' | 'failed'>('answered');
	private numbersCycle: number | null = null;
	private todayFetchedMs = 0;
	private todayRead: Promise<WhoopToday | null> | null = null;
	private refreshing: Promise<string | null> | null = null;

	constructor() {
		this.ready = this.hydrate();
	}

	/** Numbers fetched on the current local day — null the moment the day turns. */
	get today(): WhoopToday | null {
		return today.is(this.numbersDay) ? this.numbers : null;
	}

	/** How the last read finished today ended; null before the first. "Answered" without
	 *  numbers is a score Whoop has not made yet, which is not a failure. */
	get lastRead(): 'answered' | 'failed' | null {
		return today.is(this.readDay) ? this.readResult : null;
	}

	private async hydrate() {
		if (!isNative) {
			this.hydrated = true; // no Whoop on the web, so nothing to wait for
			return;
		}
		let tokens: Tokens | null = null;
		let dropped = false;
		try {
			const { Preferences } = await prefs();
			const [kept, mark] = await Promise.all([
				Preferences.get({ key: TOKENS_KEY }),
				Preferences.get({ key: DROPPED_KEY }).catch(() => ({ value: null }))
			]);
			tokens = kept.value ? (JSON.parse(kept.value) as Tokens) : null;
			dropped = mark.value !== null;
		} catch {
			tokens = null;
		}
		this.tokens = tokens;
		this.connected = tokens !== null;
		// a mark left beside a working connection (killed between the two writes) is old news
		if (tokens === null && dropped) {
			this.dropped = true;
			this.lastError = DROPPED_ERROR; // Settings is where the card leads: it says why
		}
		this.hydrated = true;
	}

	/** `dropped`: with no tokens, whether it was Whoop that ended it. Everything in memory
	 *  changes before the first await, so a caller's check just before still holds. */
	private async save(t: Tokens | null, dropped = false) {
		const wasDropped = this.dropped;
		this.tokens = t;
		this.connected = t !== null;
		this.dropped = dropped;
		const { Preferences } = await prefs();
		if (t) {
			await Preferences.set({ key: TOKENS_KEY, value: JSON.stringify(t) });
			if (wasDropped) await Preferences.remove({ key: DROPPED_KEY }).catch(() => {});
			return;
		}
		// Both asked for at once, the mark first. The bridge keeps their order, a kill between
		// them leaves tokens Whoop will simply refuse again, and a reconnect cannot slip in
		// between and have its new tokens removed.
		await Promise.all([
			(dropped ? Preferences.set({ key: DROPPED_KEY, value: '1' }) : Preferences.remove({ key: DROPPED_KEY })).catch(() => {}),
			Preferences.remove({ key: TOKENS_KEY })
		]);
	}

	/** The user has read "Whoop disconnected" and does not want to hear it again. */
	async dismissDropped(): Promise<void> {
		this.dropped = false;
		if (this.lastError === DROPPED_ERROR) this.lastError = '';
		try {
			const { Preferences } = await prefs();
			await Preferences.remove({ key: DROPPED_KEY });
		} catch {
			/* it comes back at the next launch, and can be dismissed again */
		}
	}

	private forgetToday() {
		this.numbers = null;
		this.numbersDay = '';
		this.numbersCycle = null;
		this.readDay = '';
		this.todayFetchedMs = 0;
	}

	/** Kick off the OAuth flow in the in-app browser sheet. */
	async connect(): Promise<void> {
		if (!isNative || this.connecting) return;
		this.connecting = true;
		this.lastError = '';
		this.unconfigured = false;
		// safety valve: if the user closes the sheet without ever hitting the
		// callback, the button un-sticks on its own
		setTimeout(() => (this.connecting = false), 90_000);
		let cfg: { configured?: boolean; clientId?: string } | null = null;
		try {
			const r = await fetch(`${SITE}/api/whoop/config`);
			if (r.ok) cfg = await r.json();
		} catch {
			/* network failure — handled below, distinctly from "not configured" */
		}
		if (!cfg) {
			this.lastError = 'Couldn’t reach the server — check your connection and try again.';
			this.connecting = false;
			return;
		}
		if (!cfg.configured || !cfg.clientId) {
			this.unconfigured = true;
			this.connecting = false;
			return;
		}
		const state = newId().slice(0, 8); // Whoop requires exactly 8 chars
		localStorage.setItem(STATE_KEY, state);
		const url =
			`${AUTH_URL}?response_type=code&client_id=${encodeURIComponent(cfg.clientId)}` +
			`&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&scope=${encodeURIComponent(SCOPES)}&state=${state}`;
		await openAuthBrowser(url);
	}

	/** Handle the buffy://whoop-callback deep link. Returns true when connected. */
	async handleCallback(url: string): Promise<boolean> {
		void closeAuthBrowser();
		this.connecting = false;
		let params: URLSearchParams;
		try {
			params = new URL(url).searchParams;
		} catch {
			this.lastError = 'Connection failed — try again.';
			return false;
		}
		if (params.get('error')) {
			// user tapped Cancel/Deny on Whoop's consent screen — not an error state
			this.lastError = params.get('error') === 'access_denied' ? 'Whoop sign-in was cancelled.' : 'Whoop refused the connection — try again.';
			localStorage.removeItem(STATE_KEY);
			return false;
		}
		const code = params.get('code');
		const state = params.get('state');
		const expected = localStorage.getItem(STATE_KEY);
		localStorage.removeItem(STATE_KEY);
		if (!code || !expected || state !== expected) {
			// The relay page delivers the same deep link twice (an auto-redirect AND a
			// manual "Open Buffy" link that appears after 1.5s), so a second call arrives
			// after the first already consumed STATE_KEY and connected. Don't flip an
			// established connection into 'Connection failed'.
			if (this.connected && !expected) return true;
			this.lastError = 'Connection failed — try again.';
			return false;
		}
		const r = await fetch(`${SITE}/api/whoop/token`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ grant_type: 'authorization_code', code })
		}).catch(() => null);
		const body = r?.ok ? await r.json() : null;
		if (!body?.access_token || !body?.refresh_token) {
			this.lastError = 'Whoop connection failed — try again.';
			return false;
		}
		await this.save({
			accessToken: body.access_token,
			refreshToken: body.refresh_token,
			expiresAtMs: Date.now() + (body.expires_in ?? 3600) * 1000
		});
		this.lastError = '';
		void this.refreshToday(true);
		return true;
	}

	/** Drop the connection (and best-effort revoke server-side). */
	async disconnect(): Promise<void> {
		await this.ready;
		const token = this.tokens?.accessToken ?? null;
		this.forgetToday();
		await this.save(null); // the user's choice: no "Whoop disconnected" on Home
		if (token) {
			try {
				const { CapacitorHttp } = await import('@capacitor/core');
				await CapacitorHttp.delete({ url: `${API}/v2/user/access`, headers: { Authorization: `Bearer ${token}` } });
			} catch {
				/* revoke is a courtesy */
			}
		}
	}

	/** Valid access token; refreshes (single-flight) near expiry, or immediately
	 *  when `force` — the 401 path needs that, since a server-side revocation
	 *  doesn't respect our local expiry clock. */
	private async accessToken(force = false): Promise<string | null> {
		await this.ready;
		const t = this.tokens;
		if (!t) return null;
		if (!force && Date.now() < t.expiresAtMs - 60_000) return t.accessToken;
		if (!this.refreshing) {
			this.refreshing = (async () => {
				try {
					const r = await fetch(`${SITE}/api/whoop/token`, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: t.refreshToken })
					});
					if (!r.ok) {
						// Rotated-away or revoked refresh token — there is no recovery
						// besides reconnecting, so surface the disconnected state honestly.
						// Guard against a concurrent reconnect: if this.tokens no longer holds
						// the grant we set out to refresh, a fresh connect already replaced it —
						// don't wipe the new tokens (or flip to disconnected) on our stale 400.
						//
						// Two named statements, NOT `(a || b) && c`: esrap 2.2.10, the printer inside
						// Svelte's compiler, dropped those parentheses (fixed by 2.2.11 on 2026-12-23,
						// pinned by compilerParens.test.ts), which turned this guard into
						// `400 || (401 && ours)`: a stale 400 wiped a grant a concurrent reconnect
						// had just installed.
						const rejected = r.status === 400 || r.status === 401;
						const stillOurGrant = this.tokens?.refreshToken === t.refreshToken;
						if (rejected && stillOurGrant) {
							this.forgetToday(); // stop rendering a now-revoked connection's stats
							this.lastError = DROPPED_ERROR;
							await this.save(null, true);
						}
						return null;
					}
					const body = await r.json();
					if (!body.access_token || !body.refresh_token) return null;
					// A reconnect landing mid-refresh already installed a newer grant — use it
					// rather than overwriting it with the one we just rotated.
					if (this.tokens?.refreshToken !== t.refreshToken) return this.tokens?.accessToken ?? null;
					// Persist the ROTATED refresh token before anyone uses the access
					// token — the old one is already dead on Whoop's side.
					await this.save({
						accessToken: body.access_token,
						refreshToken: body.refresh_token,
						expiresAtMs: Date.now() + (body.expires_in ?? 3600) * 1000
					});
					return body.access_token as string;
				} catch {
					return null;
				} finally {
					this.refreshing = null;
				}
			})();
		}
		return this.refreshing;
	}

	/** `undefined`: no answer (offline, a server error, too slow, no longer connected).
	 *  `null`: Whoop answered that there is nothing there — a cycle has no recovery or sleep
	 *  until it is scored, and asking for one is a 404, not a fault. */
	private async get(path: string): Promise<unknown> {
		try {
			const token = await inTime(this.accessToken());
			if (!token) return undefined;
			let r = await httpGet(path, token);
			if (r.status === 401) {
				// dead before its local expiry (revoked server-side) — force a refresh;
				// if the grant is truly gone this 400s and flips `connected` honestly
				const fresh = await inTime(this.accessToken(true));
				if (!fresh) return undefined;
				r = await httpGet(path, fresh);
			}
			if (r.status === 404) return null;
			return r.status >= 200 && r.status < 300 ? r.data : undefined;
		} catch {
			return undefined;
		}
	}

	/** Today's recovery + day strain (null when disconnected or not yet scored).
	 *  Memoized only briefly AND only once fully scored AND only same-day —
	 *  a pending morning must keep re-asking, and yesterday's Recovery must
	 *  never be served as today's. Asked for while it is already being read, it
	 *  waits for that answer. */
	async refreshToday(force = false): Promise<WhoopToday | null> {
		if (!isNative) return null;
		await this.ready;
		if (!this.connected) return null;
		if (nightIsOver(this.todayFetchedMs)) this.forgetToday();
		const have = this.today; // fetched today, or null
		const memoValid = have !== null && have.recoveryScore != null && Date.now() - this.todayFetchedMs < TODAY_TTL_MS;
		if (memoValid && !force) return have;
		if (!this.todayRead) {
			this.reading = true;
			this.todayRead = this.readToday().finally(() => {
				this.todayRead = null;
				this.reading = false;
			});
		}
		return this.todayRead;
	}

	private async readToday(): Promise<WhoopToday | null> {
		const day = localDayKey(new Date());
		const askedMs = Date.now();
		const got = await this.askToday();
		if (!this.connected) return null; // ended meanwhile, by the user or by Whoop
		// The day turned while this was out (iOS froze the app mid-request at night): the
		// answer is about yesterday. Ask again for today.
		if (!today.is(day)) return this.readToday();
		// So did the night: asked before bed, answered in the morning, on the same date.
		if (nightIsOver(askedMs)) return this.readToday();
		// Cut off by the app going to the background, not by the network: try once more
		// rather than say Whoop can't be reached.
		if (got.failed && today.openedMs > askedMs) return this.readToday();

		this.readDay = day;
		this.readResult = got.failed ? 'failed' : 'answered';
		if (!got.numbers) {
			// A failed fetch keeps what was fetched earlier today (`today` never hands out
			// anything older); an answer without a current cycle clears it.
			if (!got.failed) {
				this.numbers = null;
				this.numbersCycle = null;
				this.todayFetchedMs = Date.now();
			}
			return this.today;
		}
		// Preserve same-day fields whose sub-fetch failed this round rather than blanking
		// a value already on screen — a transient recovery/sleep miss shouldn't wipe the
		// Recovery % the user is looking at. Of the same cycle only: read just after
		// midnight, "today" was still the last cycle, and its Recovery is not this morning's.
		const prev = got.cycleId === this.numbersCycle ? this.today : null;
		this.numbers = { ...prev, ...got.numbers };
		this.numbersDay = day;
		this.numbersCycle = got.cycleId;
		this.todayFetchedMs = Date.now();
		return this.numbers;
	}

	private async askToday(): Promise<TodayAnswer> {
		// current physiological cycle = the one with end: null
		const cycles = (await this.get('/v2/cycle?limit=1')) as
			| { records?: { id: number; start?: string; end?: string | null; score_state?: string; score?: { strain?: number } }[] }
			| null
			| undefined;
		// anything but a list (a hotel Wi-Fi's sign-in page, say) is no answer
		const records = cycles?.records;
		if (!Array.isArray(records)) return { numbers: null, cycleId: null, failed: true };
		const cycle = records[0];
		// Only the CURRENT cycle (end === null) is "today". If the strap hasn't synced,
		// `limit=1` returns the latest COMPLETED cycle instead, whose recovery/strain were
		// scored days ago — publishing it would show stale physiology as today's readiness.
		if (!cycle || cycle.end != null) return { numbers: null, cycleId: null, failed: false };
		const out: WhoopToday = {};
		if (cycle.score_state === 'SCORED' && typeof cycle.score?.strain === 'number') {
			out.dayStrain = cycle.score.strain;
		}
		const rec = (await this.get(`/v2/cycle/${cycle.id}/recovery`)) as
			| {
					score_state?: string;
					score?: { recovery_score?: number; resting_heart_rate?: number; hrv_rmssd_milli?: number };
			  }
			| null
			| undefined;
		// recovery stays PENDING_SCORE until the user wakes + syncs — treat as absent
		if (rec?.score_state === 'SCORED' && rec.score) {
			out.recoveryScore = rec.score.recovery_score;
			out.restingHr = rec.score.resting_heart_rate;
			out.hrvMs = rec.score.hrv_rmssd_milli;
		}
		const sleep = (await this.get(`/v2/cycle/${cycle.id}/sleep`)) as
			| {
					score_state?: string;
					score?: {
						sleep_performance_percentage?: number;
						stage_summary?: {
							total_light_sleep_time_milli?: number;
							total_slow_wave_sleep_time_milli?: number;
							total_rem_sleep_time_milli?: number;
						};
					};
			  }
			| null
			| undefined;
		if (sleep?.score_state === 'SCORED' && sleep.score) {
			out.sleepPerformancePct = sleep.score.sleep_performance_percentage;
			const st = sleep.score.stage_summary;
			const ms =
				(st?.total_light_sleep_time_milli ?? 0) +
				(st?.total_slow_wave_sleep_time_milli ?? 0) +
				(st?.total_rem_sleep_time_milli ?? 0);
			if (ms > 0) out.sleepHours = ms / 3_600_000;
		}
		return { numbers: out, cycleId: cycle.id, failed: rec === undefined || sleep === undefined };
	}

	/** The Whoop workout matching a Buffy session's time window, if any. */
	async workoutFor(startISO: string, endISO: string): Promise<WhoopWorkout | null> {
		if (!isNative) return null;
		await this.ready;
		if (!this.connected) return null;
		// pad the query window — Whoop's auto-detection trims/extends the edges
		const qs = new URLSearchParams({
			start: new Date(Date.parse(startISO) - 30 * 60_000).toISOString(),
			end: new Date(Date.parse(endISO) + 30 * 60_000).toISOString(),
			limit: '25'
		});
		const res = (await this.get(`/v2/activity/workout?${qs}`)) as
			| {
					records?: {
						start: string;
						end: string;
						sport_name?: string;
						score_state?: string;
						score?: { strain?: number; average_heart_rate?: number; max_heart_rate?: number; kilojoule?: number };
					}[];
			  }
			| null
			| undefined;
		const scored = (res?.records ?? [])
			.filter((w) => w.score_state === 'SCORED' && typeof w.score?.strain === 'number')
			.map((w) => ({
				start: w.start,
				end: w.end,
				strain: w.score!.strain!,
				avgHr: w.score!.average_heart_rate ?? 0,
				maxHr: w.score!.max_heart_rate ?? 0,
				kilojoule: w.score!.kilojoule,
				sport: w.sport_name
			}));
		return bestOverlap({ start: startISO, end: endISO }, scored);
	}
}

export const whoop = new WhoopStore();
