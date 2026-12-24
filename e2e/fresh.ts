import { expect, type APIResponse, type Page } from '@playwright/test';

/**
 * Start a spec from a clean, FULLY SEEDED home screen. Shared by every spec so the
 * template name and the 20s budget below get tuned in one place.
 */
export async function freshHome(page: Page) {
	await page.goto('/');
	// clear any in-progress workout so the layout doesn't auto-resume into /workout
	await page.evaluate(() => localStorage.removeItem('buffy:activeWorkout'));
	await page.reload();
	// (the same 20s as below: with four workers on a busy Mac a complete Home has come after 5)
	await expect(page.getByRole('button', { name: /Quick log a workout/ })).toBeVisible({ timeout: 20000 });
	// …and wait for real DATA, not just the static shell. The catalog and default
	// templates seed into IndexedDB on first load and the home list fills from an
	// async onMount, so the Quick-log button paints well before any template exists.
	// Only the COLD first run of a fresh build loses that race, which is precisely
	// the run the ship pipeline performs.
	await expect(page.getByRole('button', { name: /Shoulder Core/ }).first()).toBeVisible({
		timeout: 20000
	});
}

/**
 * Wait until nothing on the page is still moving — and call it only once the screen you
 * mean has rendered (wait for one of its elements first): a URL assertion passes before
 * the new page is in the DOM, when there is nothing yet to wait for. Use it before
 * MEASURING an element
 * for a raw `page.mouse` gesture, and before a click that such a gesture follows.
 *
 * Every navigation eases the new screen in for 240ms ($lib/navMotion). Locator actions
 * cope on their own, but coordinates read from boundingBox() mid-move are stale by the
 * time the mouse gets there — and worse, a locator click that lands mid-move can miss
 * its first hit-test, and Playwright's retry scrolls the page with a forced alignment.
 * A set-row swipe then pressed at y=22, on the top bar, with the row scrolled under it
 * (seen 12 runs in 25 before this existed).
 */
export async function settled(page: Page) {
	await page.evaluate(async () => {
		// a looping animation (the skeleton shimmer) never finishes; a paused one never will
		const moving = () =>
			document
				.getAnimations()
				.filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity);
		// Not one snapshot: an animation can start while the first batch is awaited (the
		// navigation's own, if this ran before it was issued). Go round until a whole
		// frame passes with nothing running.
		for (let quiet = 0; quiet < 2; ) {
			const now = moving();
			if (now.length) {
				quiet = 0;
				await Promise.all(now.map((a) => a.finished.catch(() => undefined)));
			} else {
				quiet++;
				await new Promise((r) => requestAnimationFrame(() => r(null)));
			}
		}
	});
}

/** Two finished Shoulder Core sessions and one from another template ("another gym")
 *  with visibly heavier numbers, written straight into IndexedDB. Three sessions is
 *  also the least Trends needs before it shows its charts. Reload or navigate
 *  afterwards: screens read their sessions on mount. */
export async function seedHistory(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const templates = await new Promise<any[]>((res, rej) => {
			const q = db.transaction('templates').objectStore('templates').getAll();
			q.onsuccess = () => res(q.result);
			q.onerror = () => rej(q.error);
		});
		const tpl = templates.find((t) => t.name === 'Shoulder Core');
		const mk = (id: string, tplId: string, title: string, day: string, weight: number) => ({
			id,
			sourceTemplateId: tplId,
			title,
			startedAt: `2026-10-${day}T10:00:00.000Z`,
			endedAt: `2026-10-${day}T11:00:00.000Z`,
			exercises: tpl.exercises.map((te: any) => ({
				exerciseId: te.exerciseId,
				sets: te.plannedSets.map((_: unknown, i: number) => ({ index: i, completed: true, weight, reps: 10 }))
			}))
		});
		await new Promise<void>((res, rej) => {
			const tx = db.transaction('sessions', 'readwrite');
			const st = tx.objectStore('sessions');
			st.put(mk('seed-a1', tpl.id, 'Seeded A1', '05', 11));
			st.put(mk('seed-a2', tpl.id, 'Seeded A2', '12', 13));
			st.put(mk('seed-b1', 'another-gym', 'Seeded B1', '09', 77));
			tx.oncomplete = () => res();
			tx.onerror = () => rej(tx.error);
		});
		db.close();
	});
}

/** What the native shell does on the iPhone Duo (src/lib/hinge.ts): mark <html> as
 *  hinged, and optionally publish a settled pose. Call before the first navigation. */
export async function asDuo(page: Page, hinge?: 'closed' | 'partial' | 'open'): Promise<void> {
	await page.addInitScript((pose) => {
		const mark = () => {
			document.documentElement.dataset.foldable = '';
			if (pose) document.documentElement.dataset.hinge = pose;
		};
		if (document.documentElement) mark();
		else
			new MutationObserver((_, o) => {
				if (!document.documentElement) return;
				o.disconnect();
				mark();
			}).observe(document, { childList: true });
	}, hinge);
}

/** The iPhone Duo's measured safe-area insets: 84pt down the right, 34 at the bottom. */
export const DUO_INSETS = { top: 0, right: 84, bottom: 34, left: 0 };

/**
 * Simulate safe-area insets. Chromium reports every env(safe-area-inset-*) as 0, so
 * rewrite them in the CSS as it is served — what scripts/verify-duo-layout.mjs does.
 * Call before the first navigation, and block the service worker in that spec
 * (`test.use({ serviceWorkers: 'block' })`): a stylesheet the worker serves never
 * reaches the route.
 */
export async function withInsets(page: Page, inset: { top: number; right: number; bottom: number; left: number }): Promise<void> {
	await page.route('**/*.css', async (route) => {
		let res: APIResponse;
		let text: string;
		try {
			res = await route.fetch();
			text = await res.text();
		} catch (e) {
			// The test ended with a stylesheet still on its way: nothing is left to serve, and
			// it failed a test that had passed. A page still open is missing its styles then.
			if (!/disposed|closed|Test ended/.test(String(e))) throw e;
			await route.abort().catch(() => {});
			return;
		}
		const css = text.replace(
			/env\(\s*safe-area-inset-(top|right|bottom|left)\s*(?:,[^)]*)?\)/g,
			(_m, side: 'top' | 'right' | 'bottom' | 'left') => `${inset[side]}px`
		);
		await route.fulfill({ response: res, body: css });
	});
}

/**
 * Answer the app's "are you sure?" sheet ($lib/stores/confirm.svelte), which replaced
 * window.confirm: check it asks what is expected, press the named button, and wait for
 * it to go.
 */
export async function answerConfirm(page: Page, title: RegExp | string, button: string) {
	const sheet = page.getByRole('alertdialog');
	await expect(sheet).toBeVisible();
	await expect(sheet.getByRole('heading')).toHaveText(title);
	await sheet.getByRole('button', { name: button, exact: true }).click();
	await expect(sheet).toHaveCount(0);
}

/**
 * Stop the page's clock (one second on from now, so that nothing is in the past), for what
 * depends on two taps being CLOSE together: how long a click takes to arrive says how busy
 * this machine is, not how fast the finger was. The test needs `page.clock.install()`
 * before the first page load; move time with `page.clock.runFor(ms)`, and let it run again
 * with `page.clock.resume()`.
 */
export async function stopTheClock(page: Page): Promise<void> {
	await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
}
