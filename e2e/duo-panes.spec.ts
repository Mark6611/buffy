import { test, expect } from '@playwright/test';
import { asDuo, freshHome, seedHistory, settled } from './fresh';

// What the unfolded iPhone Duo adds beyond the workout's history pane: a detail pane
// beside Home and History, Trends in two columns, the rest countdown in the pane, and
// the tabletop pose. Each is checked against the folded or phone behaviour it must not
// change. Unfolded = 951×669 landscape, hinge down the middle (measured).

const OPEN = { width: 951, height: 669 };
const CLOSED = { width: 466, height: 678 };
const TURNED = { width: 669, height: 951 };

test('Home on the unfolded Duo: a tap picks the template into the pane; folded, it opens it', async ({ page }) => {
	await asDuo(page);
	await page.setViewportSize(OPEN);
	await freshHome(page);
	await settled(page);

	const pane = page.locator('.split-aside');
	// templates on the right, under the thumb; the preview on the left
	expect(Math.round((await pane.boundingBox())!.x)).toBe(0);
	expect(Math.round((await page.locator('.screen').boundingBox())!.x)).toBe(476);
	const names = await page.locator('.tpl-card .h-card').allTextContents();
	// nothing picked yet: the pane shows the template at the top of the list
	await expect(pane.locator('.h-card').first()).toHaveText(names[0]);

	await page.locator('.tpl-open').nth(1).click();
	await expect(page).toHaveURL(/\/$/); // picked, not navigated
	await expect(pane.locator('.h-card').first()).toHaveText(names[1]);
	await expect(page.locator('.tpl-card.is-picked .h-card')).toHaveText(names[1]);
	// a card that selects says so, marks itself current, and hands focus to the pane
	await expect(page.locator('.tpl-open').nth(1)).toHaveAttribute('aria-current', 'true');
	await expect(page.locator('.tpl-open').nth(1)).toHaveText(`Show ${names[1]}`);
	await expect(pane.getByRole('heading', { name: names[1] })).toBeFocused();

	// the full template screen is one tap away from the pane
	await pane.getByRole('button', { name: 'Open' }).click();
	await expect(page).toHaveURL(/\/template\/[^/]+$/);
	await expect(page.getByRole('heading', { name: names[1] })).toBeVisible();
	// …and Back returns to the template that was picked, not to the top of the list
	await page.goBack();
	await expect(pane.locator('.h-card').first()).toHaveText(names[1]);

	// folded: no pane, the card is an ordinary link again and opens the template screen
	await page.setViewportSize(CLOSED);
	await page.goto('/');
	await expect(page.locator('.tpl-open').first()).toBeVisible();
	await expect(pane).toBeHidden();
	await expect(page.locator('.tpl-open[aria-current]')).toHaveCount(0);
	await expect(page.locator('.tpl-open').nth(1)).toHaveText(`Open ${names[1]}`);
	await page.locator('.tpl-open').nth(1).click();
	await expect(page).toHaveURL(/\/template\/[^/]+$/);
});

test('the pane starts a workout from the picked template', async ({ page }) => {
	await asDuo(page);
	await page.setViewportSize(OPEN);
	await freshHome(page);
	await settled(page);
	await page.locator('.tpl-open').nth(1).click();
	const name = await page.locator('.split-aside .h-card').first().textContent();
	await page.locator('.split-aside').getByRole('button', { name: 'Start' }).click();
	await expect(page).toHaveURL(/\/workout/);
	await expect(page.locator('.topbar')).toContainText(name!);
});

test('History on the unfolded Duo: a tap picks the session into the pane', async ({ page }) => {
	await asDuo(page);
	await page.setViewportSize(OPEN);
	await freshHome(page);
	await seedHistory(page);
	await page.goto('/history');
	const rows = page.locator('.screen-body button.card');
	await expect(rows).toHaveCount(3);
	await settled(page);

	const pane = page.locator('.split-aside');
	// the list you tap is the right half, the pane you read the left — and beside the
	// pane a row no longer claims to open "to the right"
	expect(Math.round((await pane.boundingBox())!.x)).toBe(0);
	expect(Math.round((await page.locator('.screen').boundingBox())!.x)).toBe(476);
	await expect(rows.first().locator('.nav-chev')).toBeHidden();
	// newest first: the pane opens on the latest session
	await expect(pane.locator('.h-card').first()).toHaveText('Seeded A2');
	await expect(pane.getByText('13×10').first()).toBeVisible();

	await rows.nth(1).click(); // the other gym's session
	await expect(page).toHaveURL(/\/history$/);
	await expect(pane.locator('.h-card').first()).toHaveText('Seeded B1');
	await expect(pane.getByText('77×10').first()).toBeVisible();
	await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');

	await pane.getByRole('button', { name: 'Open workout' }).click();
	await expect(page).toHaveURL(/\/history\/seed-b1$/);

	// a phone: no pane, the row opens the workout
	await page.setViewportSize({ width: 393, height: 852 });
	await page.goto('/history');
	await expect(rows).toHaveCount(3);
	await expect(pane).toBeHidden();
	await expect(rows.first().locator('.nav-chev')).toBeVisible();
	await rows.first().click();
	await expect(page).toHaveURL(/\/history\/seed-a2$/);
});

test('Trends reflows into two columns that meet at the fold, and stacks again when folded', async ({ page }) => {
	await asDuo(page);
	await page.setViewportSize(OPEN);
	await freshHome(page);
	await seedHistory(page);
	await page.goto('/trends');
	const cols = page.locator('.split-col');
	await expect(cols).toHaveCount(2);
	await settled(page);

	const [a, b] = [(await cols.nth(0).boundingBox())!, (await cols.nth(1).boundingBox())!];
	// 12pt clear of the fold (the middle of the viewport) on each side
	expect(Math.round((a.x + a.width) * 2) / 2).toBe(463.5);
	expect(Math.round(b.x * 2) / 2).toBe(487.5);
	expect(Math.abs(a.y - b.y)).toBeLessThan(1); // side by side
	// nothing tappable in the body-weight card straddles the fold
	const straggler = (await page.locator('.split-first').boundingBox())!;
	expect(straggler.x + straggler.width).toBeLessThanOrEqual(463.5 + 0.5);

	await page.setViewportSize(CLOSED);
	await settled(page);
	const [c, d] = [(await cols.nth(0).boundingBox())!, (await cols.nth(1).boundingBox())!];
	expect(d.y).toBeGreaterThanOrEqual(c.y + c.height - 1); // one after the other, same order
	expect(Math.round(d.x)).toBe(Math.round(c.x));
});

test('while resting, the pane leads with the countdown and the next set', async ({ page }) => {
	await asDuo(page);
	await page.setViewportSize(OPEN);
	await freshHome(page);
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.locator('.split-aside').getByRole('button', { name: 'Start' }).click();
	await expect(page).toHaveURL(/\/workout/);

	const now = page.locator('.split-aside .now');
	await expect(now).toBeHidden(); // not resting, side by side: the history has the pane
	await page.getByRole('checkbox').first().click();
	await expect(now).toBeVisible();
	await expect(now.locator('.now-time')).toHaveText(/^\d\d:\d\d$/);
	await expect(now).toContainText('set 2/');
	// the countdown is a second rendering of the banner, which owns its announcements;
	// the "Next" line is said nowhere else and stays readable
	await expect(now.locator('[aria-hidden="true"] .now-time')).toHaveCount(1);
	await expect(now.locator('[aria-hidden="true"] .now-next')).toHaveCount(0);
});

// The pose is injected already settled; the 700ms settle itself is src/lib/hinge.test.ts.
test('tabletop: the raised half reads, the flat half logs', async ({ page }) => {
	await asDuo(page, 'partial');
	await page.setViewportSize(TURNED);
	await freshHome(page);
	// Home does not rearrange for this pose
	await expect(page.locator('.split-aside')).toBeHidden();

	await page.locator('button.tpl-start').first().click();
	await expect(page).toHaveURL(/\/workout/);
	const pane = page.locator('.split-aside');
	await expect(pane).toBeVisible();
	await settled(page);
	const top = (await pane.boundingBox())!;
	const bottom = (await page.locator('.screen').boundingBox())!;
	expect(Math.round(top.y + top.height)).toBe(476); // the fold: half of 951
	expect(Math.round(bottom.y)).toBe(476);
	expect(Math.round(bottom.width)).toBe(669);
	// between rests the raised half still says what is next
	await expect(pane.locator('.now')).toBeVisible();
	await expect(pane.locator('.now')).toContainText('Next');
	// the raised half is for reading: nothing on it needs a touch or a scroll to reach
	await expect(pane.locator('.seg')).toBeHidden();
	// the pane is on screen, so the history button points it rather than opening a
	// sheet. Counted in the DOM, not by role: the sheet is display:none in this pose,
	// so a role query would read 0 whether or not it had been opened.
	const names = await page.locator('.ex-name').allTextContents();
	await page.getByRole('button', { name: `History for ${names[1]}` }).click();
	await expect(pane.locator('.h-card').first()).toHaveText(names[1]);
	await expect(page.locator('.hist-sheet')).toHaveCount(0);

	// the same tall viewport fully open (turned in the hand) is one column
	await page.evaluate(() => (document.documentElement.dataset.hinge = 'open'));
	await expect(pane).toBeHidden();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	const full = (await page.locator('.screen').boundingBox())!;
	expect(Math.round(full.y)).toBe(0);
});
