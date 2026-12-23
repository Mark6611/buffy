import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { freshHome, settled } from './fresh';

// Home is right when you open it. iOS keeps the app in memory for days with its timers
// frozen, so Home opened in the morning on yesterday's date, week and "Last trained today";
// and the Whoop card came in late, over the Start button the thumb was already on.

const top = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().top);
const height = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().height);
const shoulderCore = (page: Page) => page.locator('.tpl-card').filter({ hasText: 'Shoulder Core' });
const firstStart = (page: Page) => page.getByRole('button', { name: /^Start / }).first();

/** One finished Shoulder Core workout, written straight into IndexedDB. */
async function trained(page: Page, startedAt: Date) {
	await page.evaluate(async (iso) => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		await new Promise<void>((res, rej) => {
			const tx = db.transaction(['templates', 'sessions'], 'readwrite');
			const all = tx.objectStore('templates').getAll();
			all.onsuccess = () => {
				const tpl = all.result.find((t: { name: string }) => t.name === 'Shoulder Core');
				tx.objectStore('sessions').put({
					id: 'home-1',
					sourceTemplateId: tpl.id,
					title: 'Shoulder Core',
					startedAt: iso,
					endedAt: new Date(Date.parse(iso) + 3_600_000).toISOString(),
					exercises: [{ exerciseId: tpl.exercises[0].exerciseId, sets: [{ index: 0, completed: true, weight: 10, reps: 10 }] }]
				});
			};
			tx.oncomplete = () => res();
			tx.onerror = () => rej(tx.error);
		});
		db.close();
	}, startedAt.toISOString());
}

/** The app comes back to the front. */
const reopened = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));

// A Sunday, so that the new day is a new week as well (weeks begin on Monday).
const SUNDAY_EVENING = new Date(2026, 11, 20, 22, 0);
const MONDAY_MORNING = new Date(2026, 11, 21, 7, 15);

test.describe('the day turns while the app stays open', () => {
	test.beforeEach(async ({ page }) => {
		await page.clock.install({ time: SUNDAY_EVENING });
		await freshHome(page);
		await trained(page, new Date(2026, 11, 20, 18, 0));
		await page.reload();
		await expect(page.getByText('Sunday, Dec 20')).toBeVisible();
		await expect(page.getByRole('button', { name: /This week/ })).toContainText('1 session');
		await expect(shoulderCore(page)).toContainText('Last trained today');
	});

	async function isMonday(page: Page) {
		await expect(page.getByText('Monday, Dec 21')).toBeVisible();
		await expect(page.getByText('Sunday, Dec 20')).toHaveCount(0);
		const week = page.getByRole('button', { name: /This week/ });
		await expect(week).toContainText('0 sessions');
		await expect(week).toContainText('1-day streak'); // yesterday still counts
		await expect(shoulderCore(page)).toContainText('Last trained yesterday');
		await expect(page.getByText('Last trained today')).toHaveCount(0); // nor in the Duo's left pane
	}

	test('opened in the morning after a night in memory', async ({ page }) => {
		// the clock moves on and no timer fires, as when iOS has the app frozen
		await page.clock.setSystemTime(MONDAY_MORNING);
		await reopened(page);
		await isMonday(page);
	});

	test('on screen as midnight passes', async ({ page }) => {
		await page.clock.fastForward('02:00:30'); // no event at all: the store's own timer
		await isMonday(page);
	});
});

// ── The iPhone's side, played by the test ───────────────────────────────────────────────
//
// Whoop exists only in the app, so the page is made to believe it is in it. Capacitor takes
// a page for iOS when `window.webkit.messageHandlers.bridge` is there before its code runs;
// what the shell does next is done here in the same order (JSExport.swift): the Capacitor
// global, the list of native plugins, then Capacitor's OWN native-bridge.js, from
// node_modules. Calls arrive as messages and are answered through Capacitor.fromNative. A
// plugin that is not in the list rejects as "not implemented", which lib/native.ts takes as
// it takes any failure.

const NATIVE_BRIDGE = readFileSync('node_modules/@capacitor/ios/Capacitor/Capacitor/assets/native-bridge.js', 'utf8');

interface NativeCall {
	type?: string;
	callbackId: string;
	pluginId: string;
	methodName: string;
	options: { key?: string; value?: string; url?: string };
}
interface WhoopAnswer {
	status: number;
	data?: unknown;
}

/** Runs in the page, before anything else. Self-contained: it is sent as text. */
function becomeAnApp() {
	const w = window as unknown as Record<string, any>;
	Object.defineProperty(window, 'webkit', {
		configurable: true,
		value: {
			messageHandlers: {
				bridge: {
					postMessage(call: { type?: string; callbackId: string; pluginId: string; methodName: string }) {
						if (call.pluginId === 'Console') return; // the bridge copies every console line
						const { callbackId, pluginId, methodName } = call;
						void w.__native(call).then((data: unknown) => {
							// null: a listener, on which nothing ever happens
							if (data !== null) w.Capacitor.fromNative({ callbackId, pluginId, methodName, success: true, data });
						});
					}
				}
			}
		}
	});
	// asked while it starts: should it take over cookies, and fetch? (capacitor.config: no)
	w.prompt = () => 'false';
	const promise = (...names: string[]) => names.map((name) => ({ name, rtype: 'promise' }));
	const listener = [{ name: 'addListener' }, { name: 'removeListener' }];
	w.Capacitor = {
		DEBUG: false,
		isLoggingEnabled: false,
		Plugins: {},
		PluginHeaders: [
			{ name: 'Preferences', methods: promise('get', 'set', 'remove') },
			{ name: 'CapacitorHttp', methods: promise('get', 'delete') },
			{ name: 'App', methods: listener }
		]
	};
	w.WEBVIEW_SERVER_URL = location.origin;
	// Buffy's own server, which holds the Whoop secret: never the real one from a test
	const realFetch = window.fetch.bind(window);
	window.fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		if (!url.startsWith('https://')) return realFetch(input, init);
		return new Response('{}', { status: await w.__server(url) });
	};
	// Was Start ever on screen in a frame in which the card was not?
	w.__bareFrames = 0;
	const look = () => {
		if (document.querySelector('.tpl-start') && !document.querySelector('[data-whoop]')) w.__bareFrames++;
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
}

/** The phone and Whoop's servers, as the test wants them. Kept across reloads. */
class Phone {
	prefs = new Map<string, string>();
	/** how long a native read of the stored connection takes */
	prefsDelayMs = 0;
	/** Whoop's answer to a path; a promise keeps the app waiting for it */
	whoop: (path: string) => WhoopAnswer | Promise<WhoopAnswer> = () => ({ status: 503 });

	async plugIn(page: Page) {
		await page.exposeFunction('__native', async ({ pluginId, methodName, options }: NativeCall) => {
			switch (`${pluginId}.${methodName}`) {
				case 'Preferences.get':
					if (this.prefsDelayMs) await new Promise((r) => setTimeout(r, this.prefsDelayMs));
					return { value: this.prefs.get(options.key!) ?? null };
				case 'Preferences.set':
					this.prefs.set(options.key!, options.value!);
					return {};
				case 'Preferences.remove':
					this.prefs.delete(options.key!);
					return {};
				case 'CapacitorHttp.get':
					return this.whoop(new URL(options.url!).pathname);
			}
			return null;
		});
		// the token exchange: Whoop has revoked everything it is asked about
		await page.exposeFunction('__server', async () => 400);
		await page.addInitScript({ content: `(${becomeAnApp.toString()})();\n${NATIVE_BRIDGE}` });
	}

	connect() {
		this.prefs.set('buffy:whoopTokens', JSON.stringify({ accessToken: 'test', refreshToken: 'test', expiresAtMs: 9e15 }));
	}
}

/** Whoop with everything scored: 71%, strain 8.2, 7:12 of sleep. */
function scored(path: string): WhoopAnswer {
	if (path.endsWith('/v2/cycle')) {
		return { status: 200, data: { records: [{ id: 1, end: null, score_state: 'SCORED', score: { strain: 8.2 } }] } };
	}
	if (path.endsWith('/recovery')) {
		return { status: 200, data: { score_state: 'SCORED', score: { recovery_score: 71, resting_heart_rate: 52, hrv_rmssd_milli: 60 } } };
	}
	return {
		status: 200,
		data: {
			score_state: 'SCORED',
			score: { sleep_performance_percentage: 92, stage_summary: { total_light_sleep_time_milli: 7.2 * 3_600_000 } }
		}
	};
}
/** Whoop before the morning's sync: a cycle, and nothing for it yet. */
const unscored = (path: string): WhoopAnswer =>
	path.endsWith('/v2/cycle') ? { status: 200, data: { records: [{ id: 1, end: null, score_state: 'PENDING_SCORE' }] } } : { status: 404 };
/** The same answers, once `release()` is called. */
function held(answer: (path: string) => WhoopAnswer) {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	return { release, whoop: async (path: string) => (await gate, answer(path)) };
}

test.describe('the Whoop card', () => {
	// what the worker serves never reaches the page as the app would load it, and the app
	// itself has no service worker
	test.use({ serviceWorkers: 'block' });

	let phone: Phone;
	const card = (page: Page) => page.locator('[data-whoop]');
	const readiness = (page: Page) => page.getByRole('button', { name: /^Readiness fresh 71/ });
	/** Load Home again, as after a relaunch, and wait until it stands still. */
	async function relaunch(page: Page) {
		await page.reload();
		await expect(firstStart(page)).toBeVisible();
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await settled(page);
	}

	test.beforeEach(async ({ page }) => {
		phone = new Phone();
		await phone.plugIn(page);
	});

	test('never connected: no card', async ({ page }) => {
		await freshHome(page);
		// the page really took itself for the app, or nothing below would mean anything
		expect(await page.evaluate(() => (window as unknown as { Capacitor: { getPlatform(): string } }).Capacitor.getPlatform())).toBe('ios');
		await expect(card(page)).toHaveCount(0);
	});

	test('it is there before Start is, and Start does not move when the numbers land', async ({ page }) => {
		phone.connect();
		await freshHome(page);
		const slow = held(scored);
		phone.whoop = slow.whoop;
		phone.prefsDelayMs = 100; // slower than the list's own reads: Home has to wait for it
		// It waits 300 ms at most (WHOOP_WAIT_MS; the next test). A busy Mac alone can use
		// that up, and then two frames without the card said nothing about the app.
		await page.addInitScript(() => {
			const real = window.setTimeout.bind(window);
			window.setTimeout = ((f: () => void, ms?: number) => real(f, ms === 300 ? 20_000 : ms)) as typeof window.setTimeout;
		});
		await relaunch(page);
		await expect(card(page)).toHaveAttribute('data-whoop', 'loading');
		await expect(card(page)).toContainText('—');
		await expect(readiness(page)).toHaveCount(0);
		const before = { start: await top(firstStart(page)), title: await top(page.getByRole('heading', { name: 'Workouts' })) };

		slow.release();
		await expect(card(page)).toHaveAttribute('data-whoop', 'numbers');
		for (const text of ['71%', '8.2', '7:12']) await expect(card(page).getByText(text, { exact: true })).toBeVisible();
		await expect(readiness(page)).toBeVisible(); // the chip in the date line came in as well
		expect(await top(firstStart(page))).toBe(before.start);
		expect(await top(page.getByRole('heading', { name: 'Workouts' }))).toBe(before.title);
		expect(await page.evaluate(() => (window as unknown as { __bareFrames: number }).__bareFrames)).toBe(0);
	});

	test('a phone slow to say whether Whoop is connected does not hold up the templates', async ({ page }) => {
		phone.connect();
		await freshHome(page);
		phone.whoop = scored;
		phone.prefsDelayMs = 4_000;
		await page.reload();
		await expect(firstStart(page)).toBeVisible({ timeout: 3_500 });
		await expect(card(page)).toHaveCount(0);
		await expect(card(page)).toHaveAttribute('data-whoop', 'numbers', { timeout: 10_000 });
	});

	test('out of reach: it says so, and a tap tries again', async ({ page }) => {
		phone.connect();
		await freshHome(page);
		await relaunch(page);
		await expect(card(page)).toHaveAttribute('data-whoop', 'failed');
		await expect(card(page)).toContainText('Couldn’t reach Whoop');
		const before = await top(firstStart(page));
		phone.whoop = scored;
		await card(page).click();
		await expect(card(page)).toHaveAttribute('data-whoop', 'numbers');
		await expect(page).toHaveURL(/\/$/); // …and it did not open Settings
		expect(await top(firstStart(page))).toBe(before);
	});

	test('disconnected by Whoop: it says so after a relaunch too, until it is dismissed', async ({ page }) => {
		phone.connect();
		phone.whoop = () => ({ status: 401 });
		await freshHome(page);
		await expect(card(page)).toContainText('Whoop disconnected');
		await relaunch(page);
		await expect(card(page)).toContainText('Whoop disconnected');
		// it leads to where Whoop is connected, which says what happened
		await card(page).getByRole('button', { name: /Tap to reconnect/ }).click();
		await expect(page).toHaveURL(/\/settings$/);
		await expect(page.getByText('Whoop connection expired')).toBeVisible();
		await page.goBack();
		await expect(card(page)).toBeVisible();
		await settled(page);

		await card(page).getByRole('button', { name: 'Dismiss' }).click();
		await expect(card(page)).toHaveCount(0);
		await expect(page.getByRole('heading', { name: 'Workouts' })).toBeFocused();
		await expect.poll(() => phone.prefs.has('buffy:whoopDropped')).toBe(false); // written, before the page goes
		await relaunch(page);
		await expect(card(page)).toHaveCount(0);
	});

	test('one height in every state, also on a small phone at the largest text', async ({ page }) => {
		phone.connect();
		await freshHome(page);
		const loading = held(scored);
		const states: [string, (path: string) => WhoopAnswer | Promise<WhoopAnswer>][] = [
			['numbers', scored],
			['loading', loading.whoop],
			['unscored', unscored],
			['failed', () => ({ status: 503 })],
			['dropped', () => ({ status: 401 })] // last: it ends the connection
		];
		const seen: Record<string, number[]> = { ordinary: [], largest: [] };
		for (const [kind, whoop] of states) {
			phone.whoop = whoop;
			await page.setViewportSize({ width: 390, height: 844 });
			await relaunch(page);
			await expect(card(page)).toHaveAttribute('data-whoop', kind);
			seen.ordinary.push(await height(card(page)));
			await page.setViewportSize({ width: 320, height: 700 });
			// app.css clamps the system's text size to 26px here
			await page.evaluate(() => document.documentElement.style.setProperty('--dt-base', '26px'));
			seen.largest.push(await height(card(page)));
		}
		loading.release();
		for (const heights of Object.values(seen)) {
			expect(heights).toEqual(heights.map(() => heights[0]));
			expect(heights[0]).toBeGreaterThan(50);
		}
	});

	test('yesterday’s numbers are gone in the morning, before today’s are in', async ({ page }) => {
		await page.clock.install({ time: SUNDAY_EVENING });
		phone.connect();
		phone.whoop = scored;
		await freshHome(page);
		await expect(card(page)).toContainText('71%');
		await expect(readiness(page)).toBeVisible();
		const title = page.getByRole('heading', { name: 'Workouts' });
		await settled(page);
		const before = await top(title);

		const morning = held(scored);
		phone.whoop = morning.whoop;
		await page.clock.setSystemTime(MONDAY_MORNING);
		await reopened(page);
		await expect(card(page)).toHaveAttribute('data-whoop', 'loading');
		await expect(readiness(page)).toHaveCount(0);
		expect(await top(title)).toBe(before);
		morning.release();
		await expect(card(page)).toHaveAttribute('data-whoop', 'numbers');
		await expect(readiness(page)).toBeVisible();
	});
});
