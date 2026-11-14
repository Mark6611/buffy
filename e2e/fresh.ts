import { expect, type Page } from '@playwright/test';

/**
 * Start a spec from a clean, FULLY SEEDED home screen. Shared by every spec so the
 * template name and the 20s budget below get tuned in one place.
 */
export async function freshHome(page: Page) {
	await page.goto('/');
	// clear any in-progress workout so the layout doesn't auto-resume into /workout
	await page.evaluate(() => localStorage.removeItem('buffy:activeWorkout'));
	await page.reload();
	await expect(page.getByRole('button', { name: /Quick log a workout/ })).toBeVisible();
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
