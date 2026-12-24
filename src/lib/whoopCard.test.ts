// The Whoop card on Home, and the two stores that feed it: what each state of the
// connection says, and that nothing from another day ever reaches it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { whoopCard, WIDEST_KPIS, type WhoopCardInput } from '$lib/whoopCard';

const base: WhoopCardInput = { connected: true, dropped: false, today: null, lastRead: null, reading: false };
const card = (o: Partial<WhoopCardInput>) => whoopCard({ ...base, ...o });

describe('what the card says', () => {
	it('is not there when Whoop was never connected, or was disconnected by the user', () => {
		expect(card({ connected: false })).toBeNull();
	});
	it('holds its place with dashes until the first read of the day is back', () => {
		for (const reading of [false, true]) {
			const c = card({ reading });
			expect(c).toMatchObject({ kind: 'loading', kpis: [{ v: '—', l: 'recovery' }, { v: '—', l: 'day strain' }, { v: '—', l: 'sleep' }] });
		}
	});
	it('shows the numbers, and a dash for one that is missing', () => {
		expect(card({ today: { recoveryScore: 71, dayStrain: 8.24, sleepHours: 7.2, sleepPerformancePct: 92 }, lastRead: 'answered' })).toEqual({
			kind: 'numbers',
			kpis: [{ v: '71%', l: 'recovery' }, { v: '8.2', l: 'day strain' }, { v: '7:12', l: 'sleep · 92%' }]
		});
		expect(card({ today: { dayStrain: 0 }, lastRead: 'answered' })).toEqual({
			kind: 'numbers',
			kpis: [{ v: '—', l: 'recovery' }, { v: '0.0', l: 'day strain' }, { v: '—', l: 'sleep' }]
		});
	});
	it('keeps today’s numbers while they are read again, and when that fails', () => {
		const today = { recoveryScore: 71 };
		expect(card({ today, lastRead: 'answered', reading: true })?.kind).toBe('numbers');
		expect(card({ today, lastRead: 'failed' })?.kind).toBe('numbers');
	});
	it('tells a score that is not there yet from Whoop out of reach', () => {
		expect(card({ lastRead: 'answered' })).toMatchObject({ kind: 'unscored', title: 'No score yet today' });
		expect(card({ today: {}, lastRead: 'answered' })?.kind).toBe('unscored'); // answered, with nothing in it
		expect(card({ lastRead: 'failed' })).toMatchObject({ kind: 'failed', title: 'Couldn’t reach Whoop' });
	});
	it('a try after a failure shows; asking again for a score does not', () => {
		expect(card({ lastRead: 'failed', reading: true })?.kind).toBe('loading');
		expect(card({ lastRead: 'answered', reading: true })?.kind).toBe('unscored');
	});
	it('says that Whoop ended the connection', () => {
		expect(card({ connected: false, dropped: true })).toMatchObject({ kind: 'dropped', title: 'Whoop disconnected' });
		expect(card({ connected: true, dropped: true })?.kind).toBe('loading'); // connected again
	});
	it('no numbers are wider than the copy that sets its height', () => {
		const most = card({ today: { recoveryScore: 100, dayStrain: 21, sleepHours: 11.99, sleepPerformancePct: 99.6 } });
		const widths = (k: { v: string; l: string }[]) => k.flatMap(({ v, l }) => [v.length, l.length]);
		const [got, widest] = [widths((most as { kpis: { v: string; l: string }[] }).kpis), widths(WIDEST_KPIS)];
		got.forEach((n, i) => expect(n).toBeLessThanOrEqual(widest[i]));
	});
});

// ── The stores ──────────────────────────────────────────────────────────────────────────

type Answer = { status: number; data?: unknown };
const h = vi.hoisted(() => ({
	native: true,
	/** what is on the phone; survives a relaunch */
	prefs: new Map<string, string>(),
	prefsGate: null as Promise<void> | null,
	/** every write to the phone and every call to Whoop, in order */
	log: [] as string[],
	http: null as unknown as (path: string, token: string) => Answer | Promise<Answer>,
	health: false,
	healthGate: null as Promise<void> | null,
	signals: {} as Record<string, number>
}));
vi.mock('$lib/native', () => ({
	get isNative() {
		return h.native;
	},
	nativeHttpGet: async (url: string, headers: Record<string, string>) => {
		const path = url.replace('https://api.prod.whoop.com/developer', '');
		const token = headers.Authorization.replace('Bearer ', '');
		h.log.push(`get ${path} ${token}`);
		return h.http(path, token);
	},
	openAuthBrowser: async () => {},
	closeAuthBrowser: async () => {},
	readRecoverySignals: async () => {
		const now = h.signals; // what Health held when it was asked
		await h.healthGate;
		return now;
	}
}));
vi.mock('@capacitor/preferences', () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => {
			await h.prefsGate;
			return { value: h.prefs.get(key) ?? null };
		},
		set: async ({ key, value }: { key: string; value: string }) => {
			h.log.push(`set ${key}`);
			h.prefs.set(key, value);
		},
		remove: async ({ key }: { key: string }) => {
			h.log.push(`remove ${key}`);
			h.prefs.delete(key);
		}
	}
}));
vi.mock('@capacitor/core', () => ({ CapacitorHttp: { delete: async () => ({ status: 204 }) } }));
vi.mock('$lib/stores/settings.svelte', () => ({
	settings: {
		load: async () => {},
		get current() {
			return { readRecoveryFromHealth: h.health };
		}
	}
}));

const TOKENS = 'buffy:whoopTokens';
const DROPPED = 'buffy:whoopDropped';
const EVENING = new Date(2026, 11, 23, 23, 50);
const MORNING = new Date(2026, 11, 24, 7, 0);
const MIN = 60_000;

const tokens = (name: string, expiresAtMs = Date.now() + 100 * 24 * 60 * MIN) =>
	JSON.stringify({ accessToken: name, refreshToken: `${name}-refresh`, expiresAtMs });

/** Whoop's answers for one cycle; a null part is a 404, "failed" a server error. */
function whoopSays(o: { cycle?: number; end?: string | null; strain?: number; recovery?: number | null | 'failed'; sleepH?: number | null | 'failed' }) {
	const part = (v: number | null | undefined | 'failed', data: (n: number) => unknown): Answer => {
		if (v === 'failed') return { status: 503 };
		return typeof v === 'number' ? { status: 200, data: data(v) } : { status: 404, data: 'not found' };
	};
	h.http = (path) => {
		if (path.startsWith('/v2/cycle?')) {
			const score = o.strain == null ? { score_state: 'PENDING_SCORE' } : { score_state: 'SCORED', score: { strain: o.strain } };
			return { status: 200, data: { records: [{ id: o.cycle ?? 1, end: o.end ?? null, ...score }] } };
		}
		if (path.endsWith('/recovery')) return part(o.recovery, (n) => ({ score_state: 'SCORED', score: { recovery_score: n, resting_heart_rate: 52 } }));
		return part(o.sleepH, (n) => ({ score_state: 'SCORED', score: { sleep_performance_percentage: 90, stage_summary: { total_light_sleep_time_milli: n * 3_600_000 } } }));
	};
}
const offline = () => {
	h.http = () => {
		throw new Error('offline');
	};
};
function deferred<T>() {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
}

let doc: EventTarget & { visibilityState: string };
/** Start the app: fresh modules over what the phone kept. */
async function launch() {
	vi.resetModules();
	const { whoop } = await import('$lib/stores/whoop.svelte');
	const { recovery } = await import('$lib/stores/recovery.svelte');
	return { whoop, recovery };
}
const cardOf = (whoop: WhoopCardInput) =>
	whoopCard({ connected: whoop.connected, dropped: whoop.dropped, today: whoop.today, lastRead: whoop.lastRead, reading: whoop.reading });
const cycleReads = () => h.log.filter((l) => l.startsWith('get /v2/cycle?')).length;

beforeEach(() => {
	vi.useFakeTimers({ now: EVENING, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	h.native = true;
	h.prefs.clear();
	h.prefs.set(TOKENS, tokens('old'));
	h.prefsGate = null;
	h.log.length = 0;
	h.health = false;
	h.healthGate = null;
	h.signals = {};
	whoopSays({ strain: 12.3, recovery: 71, sleepH: 7 });
	doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	vi.stubGlobal('document', doc);
	const kept = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => kept.set(k, v),
		removeItem: (k: string) => kept.delete(k)
	});
	vi.stubGlobal('fetch', async () => {
		throw new Error('no token exchange expected');
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('Whoop’s numbers are today’s or none', () => {
	it('reads null the moment the day turns, with no event and no refresh', async () => {
		const { whoop } = await launch();
		await whoop.refreshToday();
		expect(whoop.today).toMatchObject({ recoveryScore: 71, dayStrain: 12.3, sleepHours: 7 });
		expect(cardOf(whoop)?.kind).toBe('numbers');
		vi.setSystemTime(MORNING);
		expect(whoop.today).toBeNull();
		expect(cardOf(whoop)?.kind).toBe('loading');
		// …and it stays that way when this morning's read fails
		offline();
		await expect(whoop.refreshToday()).resolves.toBeNull();
		expect(whoop.today).toBeNull();
		expect(cardOf(whoop)?.kind).toBe('failed');
	});

	it('an answer asked for last night is not this morning’s: it asks again', async () => {
		const { whoop } = await launch();
		const night = deferred<Answer>();
		const answer = h.http;
		h.http = () => night.promise; // iOS froze the app with the request out
		const read = whoop.refreshToday();
		await vi.waitFor(() => expect(cycleReads()).toBe(1));
		vi.setSystemTime(MORNING);
		const lastNight = await answer('/v2/cycle?limit=1', 'old');
		whoopSays({ cycle: 2, strain: 0.4, recovery: 38, sleepH: 6 });
		night.resolve(lastNight);
		await expect(read).resolves.toMatchObject({ recoveryScore: 38 });
		expect(whoop.today?.recoveryScore).toBe(38);
	});

	it('a completed cycle is never today: no numbers, and not a failure', async () => {
		const { whoop } = await launch();
		whoopSays({ end: '2026-12-23T01:00:00Z', strain: 14, recovery: 80, sleepH: 8 });
		await expect(whoop.refreshToday()).resolves.toBeNull();
		expect(whoop.today).toBeNull();
		expect(cardOf(whoop)?.kind).toBe('unscored');
	});

	it('keeps a value of today’s when reading it again fails', async () => {
		const { whoop } = await launch();
		await whoop.refreshToday();
		whoopSays({ strain: 13, recovery: 'failed', sleepH: 'failed' });
		await whoop.refreshToday(true);
		expect(whoop.today).toMatchObject({ dayStrain: 13, recoveryScore: 71, sleepHours: 7 });
		offline();
		await expect(whoop.refreshToday(true)).resolves.toMatchObject({ recoveryScore: 71 });
	});

	it('does not carry the last cycle’s Recovery into the one that began after midnight', async () => {
		vi.setSystemTime(new Date(2026, 11, 24, 0, 10)); // still up: the cycle is yesterday's
		const { whoop } = await launch();
		await whoop.refreshToday();
		expect(whoop.today?.recoveryScore).toBe(71);
		vi.setSystemTime(MORNING);
		whoopSays({ cycle: 2, strain: 0.2 }); // awake, not scored yet
		await whoop.refreshToday();
		expect(whoop.today).toEqual({ dayStrain: 0.2 });
	});
});

describe('no answer, and an answer without a score', () => {
	it('nothing scored yet (Whoop answers 404 for recovery and sleep) is not a failure', async () => {
		const { whoop } = await launch();
		whoopSays({});
		await whoop.refreshToday();
		expect(whoop.lastRead).toBe('answered');
		expect(cardOf(whoop)?.kind).toBe('unscored');
	});
	it('offline, a server error, or a page that is not Whoop’s is', async () => {
		const { whoop } = await launch();
		offline();
		await whoop.refreshToday();
		expect(cardOf(whoop)?.kind).toBe('failed');
		h.http = () => ({ status: 200, data: '<html>Hotel Wi-Fi</html>' });
		await whoop.refreshToday();
		expect(cardOf(whoop)?.kind).toBe('failed');
		whoopSays({ recovery: 'failed', sleepH: 'failed' });
		await whoop.refreshToday();
		expect(cardOf(whoop)?.kind).toBe('failed');
		whoopSays({ strain: 3, recovery: 60, sleepH: 7 });
		await whoop.refreshToday();
		expect(cardOf(whoop)?.kind).toBe('numbers');
	});
	it('gives up on a read that never answers', async () => {
		const { whoop } = await launch();
		h.http = () => new Promise(() => {});
		const read = whoop.refreshToday();
		await vi.waitFor(() => expect(cycleReads()).toBe(1));
		expect(whoop.reading).toBe(true);
		await vi.advanceTimersByTimeAsync(20_000);
		await expect(read).resolves.toBeNull();
		expect(whoop.reading).toBe(false);
		expect(cardOf(whoop)?.kind).toBe('failed');
	});
	it('gives up waiting for a token exchange too, but keeps its answer: never a second one', async () => {
		h.prefs.set(TOKENS, JSON.stringify({ accessToken: 'old', refreshToken: 'r1', expiresAtMs: 0 }));
		const exchange = deferred<Response>();
		let asked = 0;
		vi.stubGlobal('fetch', async () => {
			asked++;
			return exchange.promise;
		});
		const { whoop } = await launch();
		const read = whoop.refreshToday();
		await vi.waitFor(() => expect(asked).toBe(1));
		await vi.advanceTimersByTimeAsync(20_000);
		await expect(read).resolves.toBeNull();
		expect(cardOf(whoop)?.kind).toBe('failed'); // "Tap to try again", not dashes for minutes
		const again = whoop.refreshToday();
		exchange.resolve(new Response(JSON.stringify({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 })));
		await expect(again).resolves.toMatchObject({ recoveryScore: 71 });
		expect(asked).toBe(1);
		expect(JSON.parse(h.prefs.get(TOKENS)!)).toMatchObject({ accessToken: 'new', refreshToken: 'r2' });
	});
	it('tries once more when it was iOS that cut the read off, not the network', async () => {
		const { whoop } = await launch();
		const cut = deferred<Answer>();
		const works = h.http;
		h.http = () => cut.promise;
		const read = whoop.refreshToday();
		await vi.waitFor(() => expect(cycleReads()).toBe(1));
		vi.setSystemTime(EVENING.getTime() + 5 * MIN); // away, and back
		doc.dispatchEvent(new Event('visibilitychange'));
		h.http = works;
		cut.resolve({ status: 0 }); // "the network connection was lost"
		await expect(read).resolves.toMatchObject({ recoveryScore: 71 });
	});
	it('asked for twice at once, it reads once', async () => {
		const { whoop } = await launch();
		await Promise.all([whoop.refreshToday(true), whoop.refreshToday(true)]);
		expect(cycleReads()).toBe(1);
	});
});

describe('a connection that ends', () => {
	/** Whoop turns down the token, and then the refresh token. */
	function revoked() {
		h.http = () => ({ status: 401 });
		vi.stubGlobal('fetch', async () => ({ ok: false, status: 400 }));
	}

	it('by Whoop: the card says so, also after a relaunch, until it is dismissed', async () => {
		revoked();
		let { whoop } = await launch();
		await expect(whoop.refreshToday()).resolves.toBeNull();
		expect(whoop.connected).toBe(false);
		expect(cardOf(whoop)?.kind).toBe('dropped');
		expect(whoop.lastError).toContain('expired');
		expect(h.prefs.has(TOKENS)).toBe(false);

		({ whoop } = await launch());
		await whoop.ready;
		expect(cardOf(whoop)?.kind).toBe('dropped');
		expect(whoop.lastError).toContain('expired'); // the card opens Settings: it says why

		await whoop.dismissDropped();
		expect(cardOf(whoop)).toBeNull();
		expect(whoop.lastError).toBe('');
		({ whoop } = await launch());
		await whoop.ready;
		expect(cardOf(whoop)).toBeNull();
	});

	it.each([
		['is busy (429)', async () => ({ ok: false, status: 429 })],
		['has a fault (500)', async () => ({ ok: false, status: 500 })],
		['is down (503)', async () => ({ ok: false, status: 503 })],
		['has moved (404)', async () => ({ ok: false, status: 404 })],
		['cannot be reached', async () => Promise.reject(new TypeError('Load failed'))],
		['answers without tokens', async () => ({ ok: true, status: 200, json: async () => ({}) })],
		['answers with a page', async () => ({ ok: true, status: 200, json: async () => JSON.parse('<html>') })]
	])('never by Buffy itself: when the exchange %s, the connection is kept', async (_, answer) => {
		const before = h.prefs.get(TOKENS);
		h.http = () => ({ status: 401 });
		vi.stubGlobal('fetch', answer);
		const { whoop } = await launch();
		await expect(whoop.refreshToday()).resolves.toBeNull();
		expect(whoop.connected).toBe(true);
		expect(h.prefs.get(TOKENS)).toBe(before);
		expect(cardOf(whoop)?.kind).toBe('failed'); // "Tap to try again", not "disconnected"
	});

	it('in the middle of a read: what had been read is not shown', async () => {
		vi.stubGlobal('fetch', async () => ({ ok: false, status: 400 }));
		const { whoop } = await launch();
		const works = h.http;
		h.http = (path, token) => (path.endsWith('/recovery') ? { status: 401 } : works(path, token));
		await expect(whoop.refreshToday()).resolves.toBeNull();
		expect(whoop.today).toBeNull();
		expect(cardOf(whoop)?.kind).toBe('dropped');
	});

	it('by the user: no card, not even with an old mark on the phone', async () => {
		h.prefs.set(DROPPED, '1'); // the app was killed while reconnecting, between the two writes
		let { whoop } = await launch();
		await whoop.ready;
		expect(whoop.connected).toBe(true);
		expect(whoop.dropped).toBe(false);
		await whoop.disconnect();
		expect(cardOf(whoop)).toBeNull();
		({ whoop } = await launch());
		await whoop.ready;
		expect(cardOf(whoop)).toBeNull();
	});

	/** Come back from Whoop's sign-in page with a new grant. */
	async function reconnect(whoop: { handleCallback(url: string): Promise<boolean> }, name: string) {
		vi.stubGlobal('fetch', async () => ({
			ok: true,
			status: 200,
			json: async () => ({ access_token: name, refresh_token: `${name}-refresh`, expires_in: 3600 })
		}));
		localStorage.setItem('buffy:whoopAuthState', 'abcd1234');
		expect(await whoop.handleCallback('buffy://whoop-callback?code=x&state=abcd1234')).toBe(true);
	}

	it('reconnecting clears it, for good', async () => {
		revoked();
		let { whoop } = await launch();
		await whoop.refreshToday();
		expect(h.prefs.has(DROPPED)).toBe(true);
		whoopSays({ strain: 5, recovery: 66, sleepH: 7 });
		await reconnect(whoop, 'new');
		expect(whoop.dropped).toBe(false);
		expect(h.prefs.has(DROPPED)).toBe(false);
		await vi.waitFor(() => expect(cardOf(whoop)?.kind).toBe('numbers'));
		({ whoop } = await launch());
		await whoop.ready;
		expect(whoop.connected).toBe(true);
		expect(whoop.dropped).toBe(false);
	});

	it('a late "rejected" for the old grant leaves a new one alone', async () => {
		const { whoop } = await launch();
		const rejected = deferred<{ ok: boolean; status: number }>();
		const exchange = vi.fn(() => rejected.promise);
		vi.stubGlobal('fetch', exchange);
		h.http = (_path, token) => (token === 'old' ? { status: 401 } : { status: 503 });
		const read = whoop.refreshToday();
		await vi.waitFor(() => expect(exchange).toHaveBeenCalled()); // the old grant is on its way
		await reconnect(whoop, 'new');
		rejected.resolve({ ok: false, status: 400 });
		await read;
		expect(whoop.connected).toBe(true);
		expect(whoop.dropped).toBe(false);
		expect(JSON.parse(h.prefs.get(TOKENS)!).accessToken).toBe('new');
		expect(h.prefs.has(DROPPED)).toBe(false);
	});

	it('a rotated token is on the phone before it is used', async () => {
		h.prefs.set(TOKENS, tokens('old', Date.now() - MIN)); // expired
		vi.stubGlobal('fetch', async () => ({
			ok: true,
			status: 200,
			json: async () => ({ access_token: 'next', refresh_token: 'next-refresh', expires_in: 3600 })
		}));
		const { whoop } = await launch();
		await whoop.refreshToday();
		expect(h.log.slice(0, 2)).toEqual([`set ${TOKENS}`, 'get /v2/cycle?limit=1 next']);
	});
});

describe('where there is no Whoop', () => {
	it('the web is ready at once and reads nothing', async () => {
		h.native = false;
		h.prefsGate = new Promise(() => {});
		const { whoop } = await launch();
		expect(whoop.hydrated).toBe(true); // before anything is awaited: Home never waits
		await whoop.ready;
		expect(cardOf(whoop)).toBeNull();
	});
});

describe('readiness', () => {
	it('is today’s or none, and reading it at 23:50 does not count for the new day', async () => {
		const { recovery } = await launch();
		await recovery.refresh();
		expect(recovery.current).toMatchObject({ score: 71, band: 'fresh' });
		expect(recovery.source).toBe('whoop');
		expect(recovery.signals).toEqual({ restingHr: 52 });
		await recovery.refresh();
		expect(cycleReads()).toBe(1); // recent: not asked again

		vi.setSystemTime(new Date(2026, 11, 24, 0, 1)); // 11 minutes on, inside the 15
		expect(recovery.current).toBeNull();
		expect(recovery.source).toBeNull();
		expect(recovery.signals).toEqual({});
		whoopSays({ cycle: 2, strain: 0.1, recovery: 25, sleepH: 5 });
		await recovery.refresh();
		expect(recovery.current).toMatchObject({ score: 25, band: 'strained' });
	});

	it('read at 00:10, before bed, it is last night’s by the morning', async () => {
		vi.setSystemTime(new Date(2026, 11, 24, 0, 10));
		const { whoop, recovery } = await launch();
		await recovery.refresh();
		expect(recovery.current?.score).toBe(71);
		vi.setSystemTime(new Date(2026, 11, 24, 7, 0));
		const works = h.http;
		offline();
		await recovery.refresh();
		expect(recovery.current).toBeNull();
		expect(cardOf(whoop)?.kind).toBe('failed');
		h.http = works;
		whoopSays({ cycle: 2, strain: 0.1, recovery: 20, sleepH: 5 });
		vi.setSystemTime(new Date(2026, 11, 24, 7, 5)); // asked again at once, not in 15 minutes
		await recovery.refresh();
		expect(recovery.current).toMatchObject({ score: 20, band: 'strained' });
	});
	it('…also while the morning’s answer is slow: Start must not go by last night', async () => {
		vi.setSystemTime(new Date(2026, 11, 24, 0, 10));
		const { recovery } = await launch();
		await recovery.refresh();
		vi.setSystemTime(new Date(2026, 11, 24, 7, 0));
		h.http = () => new Promise(() => {});
		const waited = recovery.inTime();
		await vi.advanceTimersByTimeAsync(1_500);
		await waited;
		expect(recovery.current).toBeNull();
	});
	it('…and when the read itself slept through the night: it is asked again', async () => {
		vi.setSystemTime(new Date(2026, 11, 24, 0, 10));
		const { whoop, recovery } = await launch();
		const lastNight = h.http;
		whoopSays({ cycle: 2, strain: 0.1, recovery: 20, sleepH: 5 });
		const thisMorning = h.http;
		let wake = () => {};
		const asleep = new Promise<void>((resolve) => (wake = resolve));
		let asked = 0;
		h.http = async (path, token) => {
			await asleep;
			return asked++ < 3 ? lastNight(path, token) : thisMorning(path, token);
		};
		const out = recovery.refresh();
		await vi.advanceTimersByTimeAsync(10);
		vi.setSystemTime(new Date(2026, 11, 24, 7, 0));
		wake();
		await out;
		expect(asked).toBe(6);
		expect(recovery.current?.score).toBe(20);
		expect(whoop.today?.recoveryScore).toBe(20);
	});
	it('…from Health alone too', async () => {
		h.prefs.delete(TOKENS);
		h.health = true;
		h.signals = { restingHr: 48, restingHrBaseline: 50 };
		vi.setSystemTime(new Date(2026, 11, 24, 0, 10));
		const { recovery } = await launch();
		let wake = () => {};
		h.healthGate = new Promise<void>((resolve) => (wake = resolve));
		const out = recovery.refresh();
		await vi.advanceTimersByTimeAsync(10);
		h.signals = { restingHr: 61, restingHrBaseline: 50 };
		vi.setSystemTime(new Date(2026, 11, 24, 7, 0));
		wake();
		await out;
		expect(recovery.signals.restingHr).toBe(61);
	});
	it('…but not while the night lasts: offline at 00:40 it stays', async () => {
		vi.setSystemTime(new Date(2026, 11, 24, 0, 10));
		const { recovery } = await launch();
		await recovery.refresh();
		vi.setSystemTime(new Date(2026, 11, 24, 0, 40));
		offline();
		await recovery.refresh();
		expect(recovery.current?.score).toBe(71);
	});

	it('asks Whoop at launch even when the stored connection is slow to be read', async () => {
		const gate = deferred<void>();
		h.prefsGate = gate.promise;
		const { recovery } = await launch();
		const first = recovery.refresh();
		await vi.advanceTimersByTimeAsync(50);
		gate.resolve();
		await first;
		expect(recovery.current?.score).toBe(71);
	});

	it('Health standing in does not stop it asking Whoop for this morning’s score', async () => {
		h.health = true;
		h.signals = { restingHr: 50, restingHrBaseline: 50 };
		offline();
		const { recovery } = await launch();
		await recovery.refresh();
		expect(recovery.source).toBe('health');
		whoopSays({ strain: 1, recovery: 71, sleepH: 7 });
		await recovery.refresh();
		expect(recovery.source).toBe('whoop');
	});

	it('a forced refresh runs after one that was already under way', async () => {
		const { recovery } = await launch();
		const first = recovery.refresh();
		const forced = recovery.refresh(true);
		await Promise.all([first, forced]);
		expect(cycleReads()).toBe(2);
	});

	it('inTime() comes back on time from a slow network, and the reading lands later', async () => {
		const { recovery } = await launch();
		const slow = deferred<Answer>();
		const works = h.http;
		h.http = (path, token) => (path.startsWith('/v2/cycle?') ? slow.promise : works(path, token));
		let back = false;
		const wait = recovery.inTime(1500).then(() => (back = true));
		await vi.advanceTimersByTimeAsync(1499);
		expect(back).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await wait;
		expect(recovery.current).toBeNull();
		slow.resolve(await works('/v2/cycle?limit=1', 'old'));
		await vi.waitFor(() => expect(recovery.current?.score).toBe(71));
	});

	it('inTime() is over as soon as the refresh is, and never rejects', async () => {
		const { recovery } = await launch();
		await recovery.inTime();
		expect(recovery.current?.score).toBe(71);
		expect(Date.now() - EVENING.getTime()).toBeLessThan(1500); // did not sit out the limit
		vi.spyOn(recovery, 'refresh').mockRejectedValue(new Error('storage'));
		await expect(recovery.inTime()).resolves.toBeUndefined();
	});
});
