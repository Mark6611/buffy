import { test, expect } from '@playwright/test';
import { answerConfirm, freshHome, settled } from './fresh';

// The production-polish pass (2026-12): each test pins one behaviour that used to be
// wrong in a way only a person using the app would notice.

test.beforeEach(({ page }) => freshHome(page));

async function startShoulderCore(page: import('@playwright/test').Page) {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
}

test('Finish asks before dropping a set left unticked, and Cancel keeps the workout', async ({ page }) => {
	await startShoulderCore(page);
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	await page.getByRole('button', { name: 'Finish' }).click();
	// a sheet that says what is at stake, with buttons that name what they do
	await expect(page.getByRole('alertdialog')).toContainText('sets aren’t ticked in exercises you started');
	await answerConfirm(page, 'Finish with sets unticked?', 'Keep going');
	// still logging, nothing saved, nothing lost
	await expect(page).toHaveURL(/\/workout$/);
	await expect(page.locator('tr.row-done')).toHaveCount(1);
});

test('Back from the exercise picker returns to the same place in the workout', async ({ page }) => {
	await startShoulderCore(page);
	await settled(page);
	const scroller = page.locator('.app-stage .screen-body');
	// down to Add exercise (the click would scroll it into view anyway) — the position
	// to come back to is wherever the workout was when it was left
	const add = page.getByRole('button', { name: /Add exercise/ });
	await add.scrollIntoViewIfNeeded();
	const before = await scroller.evaluate((el) => el.scrollTop);
	expect(before).toBeGreaterThan(300);
	await add.click();
	await expect(page).toHaveURL(/\/picker/);
	await page.goBack();
	await expect(page).toHaveURL(/\/workout$/);
	await expect.poll(() => scroller.evaluate((el) => Math.round(el.scrollTop))).toBe(Math.round(before));
});

test('a sheet closes on Escape and gives focus back to the button that opened it', async ({ page }) => {
	await startShoulderCore(page);
	const opener = page.getByRole('button', { name: 'History for Cable Face Pull' });
	// opened from the keyboard, as a keyboard or Switch Control user would: Safari never
	// focuses a button on a tap, so after a TAP there is no opener focus to give back
	await opener.focus();
	await page.keyboard.press('Enter');
	const sheet = page.getByRole('dialog');
	await expect(sheet).toBeVisible();
	await settled(page);
	await page.keyboard.press('Escape');
	await expect(sheet).toHaveCount(0);
	await expect(opener).toBeFocused();
});

test('a sheet can be dragged down by its grabber to dismiss it', async ({ page }) => {
	await startShoulderCore(page);
	await page.getByRole('button', { name: 'History for Cable Face Pull' }).click();
	const sheet = page.getByRole('dialog');
	await expect(sheet).toBeVisible();
	await settled(page);
	const grip = await sheet.locator('.sheet-grip').boundingBox();
	expect(grip).not.toBeNull();
	const x = grip!.x + grip!.width / 2;
	const y = grip!.y + grip!.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + 60, { steps: 4 });
	await page.mouse.move(x, y + 160, { steps: 4 });
	await page.mouse.up();
	await expect(sheet).toHaveCount(0);
});

test('with a workout running, a template’s Start resumes it instead of pretending to start', async ({ page }) => {
	await startShoulderCore(page);
	await page.getByRole('button', { name: /Minimize workout/ }).click();
	await expect(page).toHaveURL(/\/$/);
	await page.getByRole('button', { name: /Open Legs/ }).click();
	const resume = page.getByRole('button', { name: 'Resume the workout in progress' });
	await expect(resume).toBeVisible();
	await resume.click();
	await expect(page).toHaveURL(/\/workout$/);
	await expect(page.getByText('Shoulder Core').first()).toBeVisible();
});

test('an unknown screen shows a way home, not the framework’s bare error page', async ({ page }) => {
	await page.goto('/no-such-screen');
	await expect(page.getByRole('heading', { name: /That screen isn’t here/ })).toBeVisible();
	await page.getByRole('link', { name: 'Back to Workouts' }).click();
	await expect(page.getByRole('button', { name: /Quick log a workout/ })).toBeVisible();
});

test('a reload into a nested screen still boots once the service worker is active', async ({ page }) => {
	// The web build's service worker answers every navigation with the cached "/" shell.
	// With page-relative asset paths that shell, served at /trends/backup, asked for
	// /trends/_app/… and the screen stayed blank (svelte.config.js paths.relative).
	// Wait until the worker is ACTIVE — only then does it take navigations. Under CI (the
	// production build) it must get there, or this would pass without testing anything.
	const active = await page.evaluate(async () => {
		if (!('serviceWorker' in navigator)) return false;
		// up to 30 s: it activates in under a second, but a loaded machine (an 8 GB Mac with
		// a simulator booting) has taken longer than 15
		for (let i = 0; i < 120; i++) {
			const reg = await navigator.serviceWorker.getRegistration();
			if (reg?.active?.state === 'activated') return true;
			await new Promise((r) => setTimeout(r, 250));
		}
		return false;
	});
	test.info().annotations.push({ type: 'service worker', description: active ? 'active' : 'none' });
	if (process.env.CI) expect(active, 'the service worker never activated').toBe(true);
	await page.goto('/trends/backup');
	await expect(page.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
});

test('ticking a set keeps its row under the thumb, even with the list at its top', async ({ page }) => {
	// A rest banner sits between the press and the lateral raise. Ticking the raise (the
	// first of a superset round: no rest follows) removes the banner from ABOVE the row;
	// with the list at its top there was no scroll to take that back and the row jumped
	// ~120pt up under the thumb. Tall viewport: the click must not scroll on its own.
	await page.setViewportSize({ width: 390, height: 1400 });
	await startShoulderCore(page);
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	await expect(page.locator('.rest-banner')).toBeVisible();
	await settled(page);
	await page.locator('.screen-body').evaluate((el) => (el.scrollTop = 0));
	const row = page.getByRole('checkbox', { name: 'Set 1 of Cable Lateral Raise complete' });
	const body = page.locator('.screen-body');
	const before = (await row.boundingBox())!.y;
	await row.click();
	await body.dispatchEvent('pointerdown'); // a finger still down: the slack is held
	await expect(row).toHaveAttribute('aria-checked', 'true');
	await expect(page.locator('.rest-banner')).toHaveCount(0);
	expect(Math.abs((await row.boundingBox())!.y - before)).toBeLessThan(3);
	// scrolled a little, a touch hands back what is off screen without moving anything
	expect(await body.evaluate((el) => ((el.scrollTop = 40), el.scrollTop))).toBe(40);
	const mid = (await row.boundingBox())!.y;
	await body.dispatchEvent('pointerdown');
	expect(Math.abs((await row.boundingBox())!.y - mid)).toBeLessThan(3);
	const spacer = page.locator('.keep-place');
	await expect(spacer).toHaveCount(1); // the rest of it is still on screen
	// and once nothing is touching, what is left glides away: no blank band stays
	await body.dispatchEvent('pointerup');
	const held = await spacer.evaluate((el) => el.getBoundingClientRect().height);
	await page.waitForTimeout(150);
	// not straight away, under a lifting thumb: still whole, and not yet gliding
	expect(await spacer.evaluate((el) => ({ gliding: el.getAnimations().length, h: el.getBoundingClientRect().height }))).toEqual({ gliding: 0, h: held });
	await expect(spacer).toHaveCount(0, { timeout: 3000 });
});

test('the held space stays while a finger is still on the list, even held still mid-drag', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 1400 });
	await startShoulderCore(page);
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	await expect(page.locator('.rest-banner')).toBeVisible();
	await settled(page);
	const body = page.locator('.screen-body');
	await body.evaluate((el) => (el.scrollTop = 0));
	await page.getByRole('checkbox', { name: 'Set 1 of Cable Lateral Raise complete' }).click();
	const spacer = page.locator('.keep-place');
	await expect(spacer).toHaveCount(1);
	// the finger goes down and iOS turns it into a pan: the POINTER is cancelled, the touch
	// goes on — held still, it sends nothing more
	await body.dispatchEvent('pointerdown');
	await body.dispatchEvent('pointercancel');
	await page.waitForTimeout(1300); // well past the 800 ms hold
	expect(await spacer.evaluate((el) => el.getAnimations().length)).toBe(0);
	await expect(spacer).toHaveCount(1);
	// the finger lifts: now it goes
	await page.evaluate(() => window.dispatchEvent(new Event('touchend')));
	await expect(spacer).toHaveCount(0, { timeout: 3000 });
});

test('the held space waits for a fling to settle, then goes without moving the row', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 1400 });
	await startShoulderCore(page);
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	await expect(page.locator('.rest-banner')).toBeVisible();
	await settled(page);
	const body = page.locator('.screen-body');
	// A long list (a real day's worth): at the very end of a short one the browser clamps
	// scrollTop as the space shrinks, which would hide the jump this test is here to catch.
	// And no scroll anchoring — Chromium's would hide it too; iOS WebKit has none.
	await body.evaluate((el) => {
		el.style.paddingBottom = '2000px';
		el.style.setProperty('overflow-anchor', 'none');
		el.scrollTop = 0;
	});
	const row = page.getByRole('checkbox', { name: 'Set 1 of Cable Lateral Raise complete' });
	await row.click();
	const spacer = page.locator('.keep-place');
	await expect(spacer).toHaveCount(1);
	const held = await spacer.evaluate((el) => el.getBoundingClientRect().height);
	// the thumb lifts and the list flings on past the held space, for longer than the hold
	await body.dispatchEvent('pointerup');
	const end = Math.ceil(held) + 30;
	for (let i = 1; i <= 10; i++) {
		await body.evaluate((el, y) => (el.scrollTop = y), Math.round((end * i) / 10));
		await page.waitForTimeout(120);
	}
	expect(await body.evaluate((el) => el.scrollTop)).toBe(end);
	await expect(spacer).toHaveCount(1); // nothing given back mid-fling
	// settled with the space off screen: it goes, and nothing on screen moves
	const y = (await row.boundingBox())!.y;
	await expect(spacer).toHaveCount(0, { timeout: 3000 });
	expect(Math.abs((await row.boundingBox())!.y - y)).toBeLessThan(3);
});

test('the rest presets set the rest to 1:00 or 1:30 in one tap', async ({ page }) => {
	await startShoulderCore(page);
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	const banner = page.locator('.rest-banner');
	await expect(banner).toBeVisible();
	const total = banner.getByRole('button', { name: 'Set rest time' });
	// named by what they show (Voice Control's "tap 1:30"), inside the "Rest length" group
	const presets = banner.getByRole('group', { name: 'Rest length' });
	const oneMin = presets.getByRole('button', { name: '1:00', exact: true });
	const ninety = presets.getByRole('button', { name: '1:30', exact: true });
	await expect(total).toHaveText('/ 01:30'); // the press plans 1:30
	await expect(ninety).toHaveAttribute('aria-pressed', 'true');
	await oneMin.click();
	await expect(total).toHaveText('/ 01:00');
	await expect(oneMin).toHaveAttribute('aria-pressed', 'true');
	await expect(ninety).toHaveAttribute('aria-pressed', 'false');
	await ninety.click();
	await expect(total).toHaveText('/ 01:30');
});
