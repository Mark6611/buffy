import { test, expect, type Page } from '@playwright/test';
import { DUO_INSETS, asDuo, freshHome, settled, withInsets } from './fresh';

// The timer in the folded iPhone Duo's status column, on the live workout
// (WorkoutTimer.svelte, $lib/workoutTimer): the workout clock and a set tally, the rest
// with +15 and Skip (Undo for 5 s), and timed holds — never a link. Geometry (inside
// the column, clear of the clock, the compact pose, under the confirm scrim, Reduce
// Transparency) is pinned by scripts/verify-duo-layout.mjs; this is the behaviour.

// a worker-served stylesheet would skip the inset rewrite (withInsets)
test.use({ serviceWorkers: 'block' });

const timer = (page: Page) => page.getByRole('region', { name: 'Timer' });
const readout = (page: Page) => timer(page).locator('.workout-timer-readout');

async function onTheDuo(page: Page, size = { width: 466, height: 678 }) {
	await page.setViewportSize(size); // the folded Duo, measured
	await asDuo(page, 'closed'); // folded = the hinge reports closed
	await withInsets(page, DUO_INSETS);
	await freshHome(page);
	await settled(page);
}

/** A quick log with these exercises, on the workout screen. */
async function quickLog(page: Page, names: RegExp[]) {
	await page.getByRole('button', { name: /Quick log a workout/ }).click();
	await expect(page).toHaveURL(/\/workout/);
	for (const name of names) {
		await page.getByRole('button', { name: /Add exercise/ }).click();
		await page.getByRole('button', { name }).first().click();
		await expect(page).toHaveURL(/\/workout$/);
	}
	await expect(page.getByRole('button', { name: 'Finish' })).toBeVisible();
	await settled(page);
}

/** "Rest, 1:29 left. …" → 89 */
async function restLeft(page: Page): Promise<number> {
	const label = (await readout(page).getAttribute('aria-label')) ?? '';
	const m = /^Rest, (\d+):(\d\d) left/.exec(label);
	if (!m) throw new Error(`not a running rest: ${label}`);
	return Number(m[1]) * 60 + Number(m[2]);
}

test('absent on an ordinary iPhone', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await withInsets(page, { top: 59, right: 0, bottom: 34, left: 0 });
	await freshHome(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await expect(timer(page)).toHaveCount(0);
});

test('unfolded (the split) there is no pill; folding brings it, unfolding takes it away', async ({ page }) => {
	await onTheDuo(page, { width: 951, height: 669 });
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await expect(timer(page)).toHaveCount(0);
	await page.setViewportSize({ width: 466, height: 678 }); // folded
	await expect(timer(page)).toBeVisible();
	await page.setViewportSize({ width: 951, height: 669 }); // and open again
	await expect(timer(page)).toHaveCount(0);
});

test('the open display turned upright (hinge open) has no pill; the hinge closing brings it', async ({ page }) => {
	await page.setViewportSize({ width: 669, height: 951 });
	await asDuo(page, 'open');
	await withInsets(page, DUO_INSETS);
	await freshHome(page);
	await settled(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await expect(timer(page)).toHaveCount(0);
	await page.setViewportSize({ width: 466, height: 678 });
	await page.evaluate(() => (document.documentElement.dataset.hinge = 'closed'));
	await expect(timer(page)).toBeVisible();
});

test('lifting: the workout clock and the tally; a tap brings the current set into view, and goes nowhere', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Leg Extension/, /Cable Lateral Raise/, /Dumbbell Shoulder Press/]);
	await expect(timer(page)).toBeVisible();
	// its own landmark — never the rail's "Sections" nav, never a link
	await expect(page.getByRole('navigation', { name: 'Sections' })).toHaveCount(0);
	await expect(timer(page).getByRole('link')).toHaveCount(0);
	await expect(readout(page)).toHaveAttribute('aria-label', /^Elapsed \d\d:\d\d, 0 of 12 sets logged\. Show current set$/);
	await expect(timer(page)).toContainText('0/12');
	// tick two sets, skip their rests: 2 of 12
	for (let i = 0; i < 2; i++) {
		await page.locator('tr.row-active .setcheck').click();
		await timer(page).getByRole('button', { name: 'Skip rest' }).click();
	}
	await expect(readout(page)).toHaveAttribute('aria-label', /2 of 12 sets logged/);

	// the current set off screen (scrolled to the bottom), then the read-out
	const body = page.locator('.screen-body');
	const inView = () =>
		page.evaluate(() => {
			const b = document.querySelector('.screen-body')!.getBoundingClientRect();
			const r = document.querySelector('tr.row-active')!.getBoundingClientRect();
			return r.top >= b.top && r.bottom <= b.bottom;
		});
	await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
	await expect.poll(inView).toBe(false);
	// a finger resting on the list (two hands): the read-out does not scroll under it
	const touch = (type: 'touchstart' | 'touchend') =>
		page.evaluate((t) => {
			// a plain Event carrying the two touch lists: WebKit has no Touch constructor
			const el = document.querySelector('.screen-body')!;
			const finger = { identifier: 7 };
			const ev = new Event(t, { bubbles: true });
			Object.defineProperty(ev, 'changedTouches', { value: [finger] });
			Object.defineProperty(ev, 'touches', { value: t === 'touchstart' ? [finger] : [] });
			(t === 'touchstart' ? el : window).dispatchEvent(ev);
		}, type);
	await touch('touchstart');
	await readout(page).click();
	await page.waitForTimeout(400);
	expect(await inView()).toBe(false);
	await touch('touchend');
	await readout(page).click();
	await expect.poll(inView).toBe(true);
	await expect(page).toHaveURL(/\/workout$/);
});

test('resting: +15 adds 15 s, Skip can be undone, and the top bar leaves the digits to the pill', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	// the Rest cell takes the number pad, with Done
	const planned = page.getByRole('textbox', { name: /planned rest$/ }).first();
	await expect(planned).toHaveAttribute('inputmode', 'numeric');
	await expect(planned).toHaveAttribute('enterkeyhint', 'done');
	await page.locator('tr.row-active .setcheck').click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, \d+:\d\d left\. Show rest controls$/);
	// the top bar's rest digits step back while the pill shows them
	await expect(page.locator('.topbar-rest')).toBeHidden();
	const before = await restLeft(page);
	await timer(page).getByRole('button', { name: 'Add 15 seconds of rest' }).click();
	await expect.poll(() => restLeft(page)).toBeGreaterThanOrEqual(before + 13);
	const plus = await restLeft(page);
	expect(plus).toBeLessThanOrEqual(before + 15); // fifteen, not thirty
	// a sheet over the pill hands the digits back to the top bar
	await page.getByRole('button', { name: 'History for Dumbbell Bicep Curl' }).click();
	await expect(page.getByRole('button', { name: 'Close history' })).toBeVisible();
	await expect(page.locator('.topbar-rest')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('button', { name: 'Close history' })).toHaveCount(0);
	await expect(page.locator('.topbar-rest')).toBeHidden();
	// Skip, then Undo puts the same countdown back (it kept running meanwhile)
	await timer(page).getByRole('button', { name: 'Skip rest' }).click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Elapsed /);
	const undo = timer(page).getByRole('button', { name: 'Undo skip' });
	await expect(undo).toBeVisible();
	// a double tap on Skip lands on Undo, in the same spot: ignored for half a second…
	await undo.click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Elapsed /);
	await page.waitForTimeout(600);
	await undo.click(); // …then it undoes
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	const back = await restLeft(page);
	expect(back).toBeLessThanOrEqual(plus);
	expect(back).toBeGreaterThanOrEqual(plus - 6);
	await expect(page.locator('.rest-banner')).toBeVisible();
	// Undo lasts five seconds, then goes
	await page.waitForTimeout(600); // Skip is back where Undo was: the same guard
	await timer(page).getByRole('button', { name: 'Skip rest' }).click();
	await expect(undo).toBeVisible();
	await expect(undo).toHaveCount(0, { timeout: 7000 });
});

test('hidden while a set field has focus (the keyboard), back on blur — the top bar digits return meanwhile', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await page.locator('tr.row-active .setcheck').click();
	await expect(timer(page)).toBeVisible();
	await expect(page.locator('.topbar-rest')).toBeHidden();
	const reps = page.getByLabel('Set 2 reps');
	await reps.focus();
	await expect(timer(page)).toBeHidden();
	await expect(page.locator('.topbar-rest')).toBeVisible();
	await reps.blur();
	await expect(timer(page)).toBeVisible();
	await expect(page.locator('.topbar-rest')).toBeHidden();
});

test('inert and under the scrim while the confirm sheet is up', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await expect(timer(page)).toBeVisible();
	// the stacking order itself: Chromium skips inert nodes when hit-testing, so inert
	// is taken off for the measurement (inert is asserted on its own below)
	const hitsPill = () =>
		page.evaluate(() => {
			const sec = document.querySelector('section.workout-timer') as HTMLElement;
			const was = sec.inert;
			sec.inert = false;
			const r = sec.querySelector('.workout-timer-pill')!.getBoundingClientRect();
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			sec.inert = was;
			return !!hit?.closest('.workout-timer');
		});
	expect(await hitsPill()).toBe(true);
	await page.getByRole('button', { name: 'Discard workout' }).click();
	const sheet = page.getByRole('alertdialog');
	await expect(sheet).toBeVisible();
	await settled(page);
	// under the scrim (z 40 < 49) — what iOS before 15.5, which has no inert, relies on…
	expect(await hitsPill()).toBe(false);
	// …and inert, for VoiceOver and the keyboard
	await expect(page.locator('section.workout-timer')).toHaveAttribute('inert', '');
	await sheet.getByRole('button', { name: 'Keep going' }).click();
	await expect(sheet).toHaveCount(0);
	await expect(page.locator('section.workout-timer')).not.toHaveAttribute('inert', '');
	expect(await hitsPill()).toBe(true);
});

test('a timed hold: Start, the target, Stop logs the time held and starts the rest; Cancel logs nothing', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Plank/]);
	// a short target in set 1's Hold cell (number pad entry: "3" is 0:03)
	const hold1 = page.getByLabel('Set 1 hold time');
	await expect(hold1).toHaveAttribute('inputmode', 'numeric');
	await expect(hold1).toHaveAttribute('enterkeyhint', 'done');
	await hold1.fill('3');
	await hold1.press('Enter');
	await hold1.blur();
	await expect(hold1).toHaveValue('00:03');
	const start = timer(page).getByRole('button', { name: 'Start 3-second hold, Plank set 1 of 3' });
	await expect(start).toBeVisible();
	await start.click();
	// a double tap on Start lands on Stop, in the same spot: ignored, no 0:00 hold logged
	await timer(page).getByRole('button', { name: /^Stop hold/ }).click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Holding 0:0\d of 0:03\. Show current set$/);
	await expect(page.getByRole('checkbox', { name: 'Set 1 of Plank complete' })).toHaveAttribute('aria-checked', 'false');
	await expect(hold1).toHaveValue('00:03');
	await expect(timer(page).getByRole('button', { name: 'Cancel hold' })).toBeVisible();
	// the target reached: the digits turn, the count goes on
	await expect(timer(page).locator('.workout-timer-pill.is-reached')).toBeVisible({ timeout: 5000 });
	const stop = timer(page).getByRole('button', { name: /^Stop hold and log 0:0\d$/ });
	const said = (await stop.getAttribute('aria-label'))!.replace('Stop hold and log 0:', '');
	await stop.click();
	// a double tap on Stop lands on Skip, in the same spot: the rest it just started stays
	await timer(page).getByRole('button', { name: 'Skip rest' }).click();
	// logged through the normal tick: the set is done, its Hold cell holds the time, a rest runs
	await expect(page.getByRole('checkbox', { name: 'Set 1 of Plank complete' })).toHaveAttribute('aria-checked', 'true');
	const logged = await hold1.inputValue();
	expect(logged).toMatch(/^00:0[3-9]$/);
	// what Stop's label said, or a second or two on while the tap landed (real time)
	const diff = Number(logged.slice(3)) - Number(said);
	expect(diff).toBeGreaterThanOrEqual(0);
	expect(diff).toBeLessThanOrEqual(2);
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	// the announcement is the value written, to the second
	await expect(timer(page).getByRole('status')).toHaveText(`Hold logged, 0:${logged.slice(3)}`);

	// the next set: no target typed, so no length; Cancel writes nothing
	await page.waitForTimeout(600);
	await timer(page).getByRole('button', { name: 'Skip rest' }).click();
	const start2 = timer(page).getByRole('button', { name: 'Start hold, Plank set 2 of 3' });
	await start2.click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Holding 0:0\d\. Show current set$/);
	await page.waitForTimeout(1200);
	await timer(page).getByRole('button', { name: 'Cancel hold' }).click();
	await expect(start2).toBeVisible();
	await expect(page.getByRole('checkbox', { name: 'Set 2 of Plank complete' })).toHaveAttribute('aria-checked', 'false');
	await expect(page.getByLabel('Set 2 hold time')).toHaveValue('00:00');
});

test('unfolding mid-hold throws the hold away, unlogged: folded again, it is waiting to start', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Plank/]);
	await timer(page).getByRole('button', { name: /^Start hold, Plank set 1 of 3$/ }).click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Holding /);
	await page.setViewportSize({ width: 951, height: 669 }); // unfolded: the split
	await expect(timer(page)).toHaveCount(0);
	await page.setViewportSize({ width: 466, height: 678 });
	await expect(timer(page).getByRole('button', { name: /^Start hold, Plank set 1 of 3$/ })).toBeVisible();
	await expect(page.getByRole('checkbox', { name: 'Set 1 of Plank complete' })).toHaveAttribute('aria-checked', 'false');
});

test('a warm-up skipped for the working sets is never the highlighted row', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	// sets 2 and 3 first, then row 1 turns out to have been a warm-up: it is skipped
	await page.getByRole('checkbox', { name: 'Set 2 of Dumbbell Bicep Curl complete' }).click();
	await page.getByRole('checkbox', { name: 'Set 3 of Dumbbell Bicep Curl complete' }).click();
	await expect(page.locator('tr.row-active')).toHaveCount(1); // row 1, still open
	await page.getByRole('button', { name: 'Warm-up sets for Dumbbell Bicep Curl', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Warm-up sets' });
	await sheet.getByRole('switch', { name: /^Row 1\b.*: warm-up$/ }).click();
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(sheet).toHaveCount(0);
	// nothing is next: no row lit, and the pill's tally has left the warm-up out
	await expect(page.locator('tr.row-active')).toHaveCount(0);
	const skip = timer(page).getByRole('button', { name: 'Skip rest' });
	if (await skip.count()) await skip.click();
	await expect(readout(page)).toHaveAttribute('aria-label', /2 of 2 sets logged/);
});
