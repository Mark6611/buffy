import { test, expect, type Page } from '@playwright/test';
import { DUO_INSETS, asDuo, freshHome, settled, stopTheClock, withInsets } from './fresh';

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
	await page.clock.install();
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
	await stopTheClock(page);
	await undo.click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	const back = await restLeft(page);
	expect(back).toBeLessThanOrEqual(plus);
	// a double tap on Undo lands on +15, in the same spot: ignored for half a second
	const add15 = timer(page).getByRole('button', { name: 'Add 15 seconds of rest' });
	await add15.click();
	await page.clock.runFor(450);
	await add15.click();
	expect(await restLeft(page)).toBeLessThanOrEqual(back);
	await page.clock.runFor(100); // past it, the same tap counts
	await add15.click();
	expect(await restLeft(page)).toBeGreaterThanOrEqual(back + 13);
	await page.clock.resume();
	await expect(page.locator('.rest-banner')).toBeVisible();
	// Undo lasts five seconds, then goes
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
	await page.clock.install();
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
	// …which raises the "Apply … to more sets" chip, with the typed 0:03
	const chip = page.getByRole('button', { name: /^Apply 00:03 to the 2 unlogged sets/ });
	await expect(chip).toBeVisible();
	await stopTheClock(page);
	await start.click();
	// a double tap on Start lands on Stop, in the same spot: ignored, no 0:00 hold logged
	await timer(page).getByRole('button', { name: /^Stop hold/ }).click();
	await page.clock.resume();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Holding 0:0\d of 0:03\. Show current set$/);
	await expect(page.getByRole('checkbox', { name: 'Set 1 of Plank complete' })).toHaveAttribute('aria-checked', 'false');
	await expect(hold1).toHaveValue('00:03');
	await expect(timer(page).getByRole('button', { name: 'Cancel hold' })).toBeVisible();
	// the target reached: the digits turn, the count goes on
	await expect(timer(page).locator('.workout-timer-pill.is-reached')).toBeVisible({ timeout: 5000 });
	const stop = timer(page).getByRole('button', { name: /^Stop hold and log 0:0\d$/ });
	await stopTheClock(page);
	const said = (await stop.getAttribute('aria-label'))!.replace('Stop hold and log 0:', '');
	await stop.click();
	// a double tap on Stop lands on the next set's Start, in the same spot: ignored, the
	// rest it just started stays — a slow one (0.7 s) too
	const start2nd = timer(page).getByRole('button', { name: /^Start hold, Plank set 2/ });
	await start2nd.click();
	await page.clock.runFor(700);
	await start2nd.click();
	// logged through the normal tick: the set is done, its Hold cell holds the time, a rest runs
	await expect(page.getByRole('checkbox', { name: 'Set 1 of Plank complete' })).toHaveAttribute('aria-checked', 'true');
	const logged = await hold1.inputValue();
	expect(logged).toBe(`00:${said}`); // what Stop's label said
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	// the announcement is the value written, to the second
	await expect(timer(page).getByRole('status')).toHaveText(`Hold logged, 0:${logged.slice(3)}`);
	// the chip would have applied what was held, not the 0:03 it says: gone
	await expect(chip).toHaveCount(0);
	await page.clock.resume();

	// the next set: no target typed, so no length; Cancel writes nothing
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
	// …and nothing left to log: no Done
	await expect(timer(page).getByRole('button', { name: /^Done/ })).toHaveCount(0);
});

test('Done logs the current set and starts its rest, again and again from one spot — never two on a double tap', async ({ page }) => {
	await page.clock.install();
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	const done = timer(page).getByRole('button', { name: /^Done, / });
	await expect(done).toHaveAccessibleName('Done, Dumbbell Bicep Curl set 1 of 3');
	const spot = (await done.boundingBox())!;
	await stopTheClock(page);
	await page.clock.runFor(700); // the app's one-second tick then falls between the two taps
	await done.click();
	// ticked as the row's own circle would, and the rest runs
	const ticked = (n: number) => page.getByRole('checkbox', { name: `Set ${n} of Dumbbell Bicep Curl complete` });
	await expect(ticked(1)).toHaveAttribute('aria-checked', 'true');
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	await expect(timer(page).getByRole('status')).toHaveText('Dumbbell Bicep Curl set 1 of 3 logged');
	// it stays put, now for set 2 — a second tap on it inside a second logs nothing
	await expect(done).toHaveAccessibleName('Done, Dumbbell Bicep Curl set 2 of 3');
	expect(await done.boundingBox()).toEqual(spot);
	await page.clock.runFor(900);
	await done.click();
	await expect(ticked(2)).toHaveAttribute('aria-checked', 'false');
	// a second later it does, straight from the rest: no Skip needed
	await page.clock.runFor(200);
	await done.click();
	await expect(ticked(2)).toHaveAttribute('aria-checked', 'true');
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	await page.clock.runFor(1100);
	await done.click();
	await expect(ticked(3)).toHaveAttribute('aria-checked', 'true');
	await expect(done).toHaveCount(0); // all logged
	await expect(page).toHaveURL(/\/workout$/);
});

test('Done follows the workout down: the next set is brought on screen', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Leg Extension/, /Cable Lateral Raise/, /Dumbbell Shoulder Press/]);
	const done = timer(page).getByRole('button', { name: /^Done, / });
	const inView = () =>
		page.evaluate(() => {
			const b = document.querySelector('.screen-body')!.getBoundingClientRect();
			const r = document.querySelector('tr.row-active')!.getBoundingClientRect();
			return r.top >= b.top && r.bottom <= b.bottom;
		});
	for (let i = 0; i < 7; i++) {
		await done.click();
		await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
		await expect.poll(inView, { message: `after set ${i + 1}` }).toBe(true);
		await page.waitForTimeout(1050);
	}
	await expect(done).toHaveAccessibleName('Done, Cable Lateral Raise set 2 of 3');
});

test('…and so does Stop: the set after a hold is brought on screen too', async ({ page }) => {
	await onTheDuo(page, { width: 678, height: 466 }); // on its side: the short list
	await quickLog(page, [/Plank/, /Leg Extension/]);
	await page.locator('.screen-body').evaluate((el) => (el.scrollTop = 0));
	for (let i = 1; i <= 3; i++) {
		await timer(page).getByRole('button', { name: new RegExp(`^Start hold, Plank set ${i}`) }).click();
		await page.waitForTimeout(1100);
		await timer(page).getByRole('button', { name: /^Stop hold/ }).click();
		await expect(page.getByRole('checkbox', { name: `Set ${i} of Plank complete` })).toHaveAttribute('aria-checked', 'true');
		await page.waitForTimeout(1100);
	}
	await expect(timer(page).getByRole('button', { name: 'Done, Leg Extension set 1 of 3' })).toBeVisible();
	await expect
		.poll(() =>
			page.evaluate(() => {
				const b = document.querySelector('.screen-body')!.getBoundingClientRect();
				const r = document.querySelector('tr.row-active')!.getBoundingClientRect();
				return r.top >= b.top && r.bottom <= b.bottom;
			})
		)
		.toBe(true);
});

// The rest's total is a field in place, like the set cells: iOS lifts the page for it and
// puts it back, and nothing in the list may move for it (it was swapped in, focused and
// scrolled to by script: under the keyboard, or with the next set gone off the top).
test('the exact rest time is typed in place, and the timer comes back', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await timer(page).getByRole('button', { name: /^Done, / }).click();
	const field = page.getByRole('textbox', { name: 'Rest time' });
	await expect(field).toHaveValue('01:30');
	await expect(field).toHaveAttribute('inputmode', 'numeric');
	await field.click();
	await expect(timer(page)).toHaveCount(0); // typing: out of the keyboard's way
	await field.fill('130'); // digits are seconds, as in the Rest and Hold cells
	await field.press('Enter');
	await expect(field).toHaveValue('02:10');
	await expect(field).not.toBeFocused();
	await expect(timer(page)).toBeVisible();
	// typed as plain seconds with the length unchanged, it still reads as a time
	await field.click();
	await field.fill('130');
	await field.press('Enter');
	await expect(field).toHaveValue('02:10');
});

// WebKit sends no focusout when the field in focus is REMOVED (here the rest, and its
// banner, ended from the Lock Screen while typing): data-typing stayed on and the pill
// stayed hidden. Swallowing the event makes Chromium behave the same.
test('a field that goes while it is being typed in brings the timer back', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await timer(page).getByRole('button', { name: /^Done, / }).click();
	await page.evaluate(() => window.addEventListener('focusout', (e) => e.stopImmediatePropagation(), true));
	await page.getByRole('textbox', { name: 'Rest time' }).click();
	await expect(timer(page)).toHaveCount(0);
	await page.locator('.rest-banner [aria-label="skip"]').evaluate((b: HTMLElement) => b.click()); // no tap: the field keeps focus
	await expect(page.locator('.rest-banner')).toHaveCount(0);
	await expect(timer(page)).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.hasAttribute('data-typing'))).toBe(false);
});

// Under 16px iOS zooms the page when a field is focused. Portrait phones and the Duo have
// a floor for every field; an iPhone on its side does not, and text set smaller than the
// default (--dt-base 16px) took this one to 15px.
test('the exact rest time never zooms the page, and stays legible while it is typed', async ({ page }) => {
	await page.setViewportSize({ width: 852, height: 393 });
	await freshHome(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await page.getByRole('checkbox', { name: /^Set 1 of/ }).click();
	const field = page.getByRole('textbox', { name: 'Rest time' });
	await expect(field).toHaveValue('01:30');
	await page.addStyleTag({ content: ':root { --dt-base: 16px !important; }' });
	expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
	// a white wash lifts the banner toward the white digits (3.4:1); it has to darken it
	const wash = await page.locator('.rest-seed-box').evaluate((el) => getComputedStyle(el, '::before').backgroundColor);
	expect(wash).toMatch(/^rgba\(0, 0, 0, /);
});

test('a rest paused after it ran over stays red', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await timer(page).getByRole('button', { name: /^Done, / }).click();
	const tile = () => readout(page).evaluate((el) => getComputedStyle(el).backgroundColor);
	const pause = page.locator('.rest-banner').getByRole('button', { name: 'Pause rest timer' });
	await pause.click();
	await settled(page);
	const inTime = await tile();
	await timer(page).getByRole('button', { name: 'Resume rest' }).click();
	// the shortest rest there is: 5 s
	const length = page.getByRole('textbox', { name: 'Rest time' });
	await length.fill('5');
	await length.press('Enter');
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest over/, { timeout: 9000 });
	await pause.click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest paused, over by/);
	await settled(page);
	expect(await tile()).not.toBe(inTime);
});

test('Start during a rest ends the rest and times the hold', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Plank/]);
	await page.getByRole('checkbox', { name: 'Set 1 of Plank complete' }).click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	await timer(page).getByRole('button', { name: 'Start hold, Plank set 2 of 3' }).click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Holding /);
	await expect(page.locator('.rest-banner')).toHaveCount(0);
	await timer(page).getByRole('button', { name: 'Cancel hold' }).click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Elapsed /);
});

// Adding an exercise mid-workout (the user's Duo, 2026-12-22): the column went blank on
// Add Exercise and Custom Exercise, and a running rest went out of sight.
test('on the way to a new exercise the timer stays, with the rest controls and nothing that logs or leaves', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	const pillTop = (await page.locator('.workout-timer-pill').boundingBox())!.y;
	await timer(page).getByRole('button', { name: /^Done, / }).click();
	await expect(readout(page)).toHaveAttribute('aria-label', /^Rest, /);
	await page.getByRole('button', { name: /Add exercise/ }).click();
	await expect(page).toHaveURL(/\/picker/);
	for (const next of [/\/picker/, /\/exercise\/new/]) {
		if (next.source.includes('new')) await page.getByRole('button', { name: /Create custom exercise/ }).click();
		await expect(page).toHaveURL(next);
		await settled(page);
		await expect(timer(page)).toBeVisible();
		await expect(readout(page)).toContainText(/Rest, 1:\d\d left/);
		expect((await page.locator('.workout-timer-pill').boundingBox())!.y).toBe(pillTop);
		await expect(timer(page).getByRole('button', { name: /^(Done|Start)/ })).toHaveCount(0);
		await expect(timer(page).getByRole('link')).toHaveCount(0);
		await expect(timer(page).getByRole('button')).toHaveCount(2);
	}
	// a tap on the read-out keeps the form; the rest's controls work from here
	await page.getByPlaceholder('Exercise name').fill('Ring Dip');
	await expect(timer(page)).toBeHidden(); // the keyboard
	await page.getByPlaceholder('Exercise name').blur();
	await readout(page).click();
	await timer(page).getByRole('button', { name: 'Add 15 seconds of rest' }).click();
	await timer(page).getByRole('button', { name: 'Skip rest' }).click();
	await expect(readout(page)).toContainText(/Elapsed \d\d:\d\d, 1 of 3 sets logged/);
	await expect(timer(page).getByRole('button', { name: 'Undo skip' })).toBeVisible();
	await expect(page).toHaveURL(/\/exercise\/new/);
	await expect(page.getByPlaceholder('Exercise name')).toHaveValue('Ring Dip');
	// one focus ring, on the rounded box: the input drew a square one inside it as well
	await page.getByPlaceholder('Exercise name').focus();
	expect(await page.getByPlaceholder('Exercise name').evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
	expect(await page.locator('label.search').evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
	await page.getByPlaceholder('Exercise name').blur();
	// unfolded there is no pill here either, and folding brings it back
	await page.setViewportSize({ width: 951, height: 669 });
	await expect(timer(page)).toHaveCount(0);
	await page.setViewportSize({ width: 466, height: 678 });
	await expect(timer(page)).toBeVisible();
	// adding it goes back to the workout, where Done is
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	await expect(timer(page).getByRole('button', { name: /^Done, / })).toBeVisible();
});

test('no timer on those screens without a workout, or on the way into a template', async ({ page }) => {
	await onTheDuo(page);
	for (const url of ['/picker?to=workout', '/exercise/new']) {
		await page.goto(url);
		await expect(page.getByRole('button', { name: 'Back' })).toBeVisible();
		await settled(page);
		await expect(timer(page)).toHaveCount(0);
	}
	await page.goto('/');
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	for (const url of ['/picker?to=tpl', '/exercise/new?to=tpl']) {
		await page.goto(url);
		await expect(page.getByRole('button', { name: 'Back' })).toBeVisible();
		await settled(page);
		await expect(timer(page)).toHaveCount(0);
	}
});

// The banner's spoken text hung below the list and made the app itself scroll, so the first
// tap down here slid the header off the top.
test('a rest low in a long workout leaves the app itself nothing to scroll', async ({ page }) => {
	await page.setViewportSize({ width: 393, height: 852 });
	await withInsets(page, { top: 59, right: 0, bottom: 34, left: 0 });
	await freshHome(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Dumbbell Shoulder Press/, /Plank/]);
	await page.getByRole('checkbox', { name: 'Set 1 of Plank complete' }).click();
	await expect(page.locator('.rest-banner [role="status"]')).toHaveText(/^Resting/);
	const app = page.locator('.app');
	expect(await app.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
	await page.getByRole('textbox', { name: 'Rest time' }).click();
	expect(await app.evaluate((el) => el.scrollTop)).toBe(0);
});

for (const width of [393, 402]) {
	test(`with the exact rest time open nothing moves, and every tap lands (${width}pt)`, async ({ page }) => {
		await page.setViewportSize({ width, height: 852 });
		await withInsets(page, { top: 59, right: 0, bottom: 34, left: 0 });
		await freshHome(page);
		await quickLog(page, [/Dumbbell Bicep Curl/, /Dumbbell Shoulder Press/, /Plank/]);
		await page.locator('.ex-block').first().getByRole('checkbox', { name: /^Set 1 of/ }).click();
		const banner = page.locator('.rest-banner');
		const field = page.getByRole('textbox', { name: 'Rest time' });
		await expect(field).toHaveValue('01:30');
		await page.waitForTimeout(400); // the banner's entrance
		const where = () =>
			page.evaluate(() => ({
				list: document.querySelector('.screen-body')!.scrollTop,
				banner: document.querySelector('.rest-banner')!.getBoundingClientRect().height,
				next: Math.round(document.querySelector('[aria-label^="Set 2 of"]')!.getBoundingClientRect().top)
			}));
		const before = await where();
		// near the bottom of a button: the first place to be missed if it moves
		const low = async (name: string) => {
			const b = banner.getByRole('button', { name, exact: true });
			const h = (await b.boundingBox())!.height;
			await b.click({ position: { x: 19, y: h - 3 } });
		};
		await field.click();
		expect(await where()).toEqual(before);
		// a preset beats what was typed
		await field.fill('45');
		await low('1:00');
		await expect(field).toHaveValue('01:00');
		// +15 adds to what was typed
		await field.fill('200');
		await low('+15');
		await expect(field).toHaveValue('03:35');
		// left empty, the rest stays as it was
		await field.fill('');
		await field.press('Enter');
		await expect(field).toHaveValue('03:35');
		// on to the next exercise's field: the list stays under the finger
		await field.fill('100');
		await page.locator('.ex-block').nth(1).getByLabel('Set 1 weight in kilograms').click();
		await page.waitForTimeout(900);
		await expect(field).toHaveValue('01:40');
		expect(await where()).toEqual(before);
		// and Skip, with the field open, skips
		await field.fill('5');
		await low('skip');
		await expect(banner).toHaveCount(0);
	});
}

test('with the same exercise twice in a workout, Done keeps the set number', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Dumbbell Shoulder Press/, /Dumbbell Bicep Curl/]);
	const sub = timer(page).getByRole('button', { name: /^Done, / }).locator('.wt-btn-sub');
	const tickAll = async (block: number) => {
		const circles = page.locator('.ex-block').nth(block).getByRole('checkbox');
		for (let n = await circles.count(), i = 0; i < n; i++) await circles.nth(i).click();
	};
	await tickAll(1);
	await expect(sub).toHaveText('Bicep Curl'); // back to the curls passed over: the name says which
	await tickAll(2);
	await expect(sub).toHaveText('set 1'); // the name would now say the curls just done
});

// The machine was busy, so the user went on: Done stays with the exercise being trained
// (their choice, 2026-12-23; until then it went back to the skipped one after every set).
test('after skipping ahead, Done stays with that exercise, then names the one it goes back to', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Dumbbell Shoulder Press/]);
	const done = timer(page).getByRole('button', { name: /^Done, / });
	const sub = done.locator('.wt-btn-sub');
	await expect(sub).toHaveText('set 1');
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	await expect(done).toHaveAccessibleName(/^Done, Dumbbell Shoulder Press set 2/);
	await expect(sub).toHaveText('set 2');
	await done.click();
	await expect(page.getByRole('checkbox', { name: 'Set 2 of Dumbbell Shoulder Press complete' })).toBeChecked();
	await page.waitForTimeout(1050); // past the double-tap guard
	await done.click();
	// that exercise is finished: now the one passed over, by name
	await expect(sub).toHaveText('Bicep Curl');
	await expect(done).toHaveAccessibleName(/^Done, Dumbbell Bicep Curl set 1/);
	const cut = async () =>
		done.evaluate((b) => {
			const box = b.getBoundingClientRect();
			const s = b.querySelector('.wt-btn-sub')!.getBoundingClientRect();
			return { side: Math.min(s.left - box.left, box.right - s.right), below: box.bottom - s.bottom, height: box.height };
		});
	const upright = await cut();
	expect(upright.side).toBeGreaterThanOrEqual(2);
	expect(upright.below).toBeGreaterThanOrEqual(4);
	expect(upright.height).toBe(80); // the button keeps its size, and the ones under it their places
	await page.setViewportSize({ width: 678, height: 466 }); // on its side: one line
	await expect(sub).toBeVisible();
	const side = await cut();
	expect(side.below).toBeGreaterThanOrEqual(4);
	expect(side.height).toBe(44);
});

test('the rest shows once: beside the timer the banner is one row, with what the timer lacks', async ({ page }) => {
	await onTheDuo(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Plank/]);
	await page.locator('.ex-block').first().getByRole('checkbox').first().click();
	const banner = page.locator('.rest-banner');
	const field = banner.getByRole('textbox', { name: 'Rest time' });
	await expect(banner).toBeVisible();
	await page.waitForTimeout(400); // its entrance
	const height = () => banner.evaluate((b) => b.getBoundingClientRect().height);
	expect(await height()).toBeLessThanOrEqual(62);
	// one row: everything on it shares the banner's middle, and nothing sticks out
	const row = await banner.evaluate((b) => {
		const box = b.getBoundingClientRect();
		const parts = [...b.querySelectorAll<HTMLElement>('.rest-label, .rest-seed-box, .rest-preset, .rest-ctrl')].filter((el) => el.offsetParent !== null);
		return {
			parts: parts.length,
			off: Math.max(...parts.map((el) => Math.abs((el.getBoundingClientRect().top + el.getBoundingClientRect().bottom) / 2 - (box.top + box.bottom) / 2))),
			out: Math.max(...parts.map((el) => Math.max(el.getBoundingClientRect().right - box.right, box.left - el.getBoundingClientRect().left)))
		};
	});
	expect(row.parts).toBe(6);
	expect(row.off).toBeLessThanOrEqual(2);
	expect(row.out).toBeLessThan(0);
	await expect(banner.locator('.rest-time')).toBeHidden();
	await expect(banner.getByRole('button', { name: '+15' })).toHaveCount(0);
	await expect(banner.getByRole('button', { name: 'skip' })).toHaveCount(0);
	// what it keeps works
	await banner.getByRole('button', { name: '1:00', exact: true }).click();
	await expect(field).toHaveValue('01:00');
	await banner.getByRole('button', { name: '−15' }).click();
	await expect(field).toHaveValue('00:45');
	await banner.getByRole('button', { name: 'Pause rest timer' }).click();
	await expect(timer(page).getByRole('button', { name: 'Resume rest' })).toBeVisible();
	await banner.getByRole('button', { name: 'Resume rest timer' }).click();
	// the exact length: the keyboard hides the timer, the top bar counts, the banner stays put
	const before = await height();
	await field.click();
	await expect(timer(page)).toBeHidden();
	await expect(page.locator('.topbar-rest')).toBeVisible();
	expect(await height()).toBe(before);
	await field.fill('120');
	await field.press('Enter');
	await expect(timer(page)).toBeVisible();
	await expect(field).toHaveValue('02:00');
	// unfolded there is no timer: the whole banner again
	await page.setViewportSize({ width: 951, height: 669 });
	await expect(banner.locator('.rest-time')).toBeVisible();
	await expect(banner.getByRole('button', { name: 'skip' })).toBeVisible();
	await page.setViewportSize({ width: 466, height: 678 });
	await expect(banner.locator('.rest-time')).toBeHidden();
	// a hold takes the timer: then the banner is whole, with +15 and Skip
	await page.locator('.ex-block').first().getByRole('checkbox').nth(1).click();
	await page.locator('.ex-block').first().getByRole('checkbox').nth(2).click();
	await timer(page).getByRole('button', { name: /^Start/ }).click();
	await expect(banner).toHaveCount(0);
	await page.locator('.ex-block').first().getByRole('checkbox').nth(2).click();
	await page.locator('.ex-block').first().getByRole('checkbox').nth(2).click();
	await expect(banner.getByRole('button', { name: '+15' })).toBeVisible();
	await expect(banner.getByRole('button', { name: 'skip' })).toBeVisible();
	await timer(page).getByRole('button', { name: /^Cancel/ }).click();
	await expect(banner.locator('.rest-time')).toBeHidden();
	// Skip is the timer's here, and so is its Undo: no message at the bottom as well
	await timer(page).getByRole('button', { name: 'Skip rest' }).click();
	await expect(timer(page).getByRole('button', { name: 'Undo skip' })).toBeVisible();
	await expect(page.locator('.undo-toast-pill')).toHaveCount(0);
});
