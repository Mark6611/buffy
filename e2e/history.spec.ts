import { test, expect, type Page } from '@playwright/test';
import { asDuo, freshHome, seedHistory, settled } from './fresh';

// The exercise history on the workout screen: the last sessions of one exercise, set
// by set. It is a sheet on every phone and the left-hand pane on the unfolded
// iPhone Duo (logging stays on the right, under the thumb) — the same content either
// way, so it is never tied to one pose.

async function startShoulderCore(page: Page): Promise<void> {
	await freshHome(page);
	await seedHistory(page);
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
}

test('exercise history opens as a sheet, scoped to this template, with all workouts one tap away', async ({ page }) => {
	await startShoulderCore(page);

	await page.getByRole('button', { name: /^History for/ }).first().click();
	const sheet = page.getByRole('dialog');
	await expect(sheet).toBeVisible();
	// this template only: the two Shoulder Core sessions, not the other gym's
	await expect(sheet.getByText('Last 2 sessions · Shoulder Core')).toBeVisible();
	await expect(sheet.locator('thead th')).toHaveCount(3); // "Set" + two sessions
	await expect(sheet.getByText('13×10').first()).toBeVisible();
	await expect(sheet.getByText('77×10')).toHaveCount(0);

	await sheet.getByRole('button', { name: 'All workouts' }).click();
	await expect(sheet.getByText('Last 3 sessions · all workouts')).toBeVisible();
	await expect(sheet.getByText('77×10').first()).toBeVisible();

	await sheet.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('on the unfolded iPhone Duo the history is the left-hand pane, and a sheet again once folded', async ({ page }) => {
	await asDuo(page);
	await page.setViewportSize({ width: 951, height: 669 }); // open: landscape, hinge down the middle
	await startShoulderCore(page);

	const pane = page.locator('.split-aside');
	await expect(pane).toBeVisible();
	// the two panes meet at the fold, the middle of the viewport — measured once the
	// screen has finished easing in (the navigation animation offsets it until then)
	await settled(page);
	const box = await pane.boundingBox();
	// the pane you read is the LEFT half; the screen you touch is the right one
	expect(Math.round(box!.x)).toBe(0);
	expect(Math.round(box!.x + box!.width)).toBe(476);
	const screen = await page.locator('.screen').boundingBox();
	expect(Math.round(screen!.x)).toBe(476);
	expect(Math.round(screen!.x + screen!.width)).toBe(951);

	// it follows the exercise being logged…
	const names = await page.locator('.ex-name').allTextContents();
	await expect(pane.locator('.h-card').first()).toHaveText(names[0]);
	await expect(pane.getByText('Last 2 sessions · Shoulder Core')).toBeVisible();
	// …and another exercise's history button points it there instead of opening a sheet
	await page.getByRole('button', { name: `History for ${names[1]}` }).click();
	await expect(pane.locator('.h-card').first()).toHaveText(names[1]);
	await expect(page.getByRole('dialog')).toHaveCount(0);

	// folded: one column, and the same button opens the sheet
	await page.setViewportSize({ width: 466, height: 678 });
	await expect(pane).toBeHidden();
	await page.getByRole('button', { name: `History for ${names[1]}` }).click();
	await expect(page.getByRole('dialog')).toBeVisible();
	await expect(page.getByRole('dialog').locator('.h-card').first()).toHaveText(names[1]);
});

test('the pinned history follows its exercise when the list is reordered', async ({ page }) => {
	await asDuo(page);
	await page.setViewportSize({ width: 951, height: 669 });
	await freshHome(page);
	// "Legs" has no superset, so Move down is an exact swap with the next row
	await page.getByRole('button', { name: /Legs/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
	await settled(page);

	const pane = page.locator('.split-aside');
	const names = await page.locator('.ex-name').allTextContents();
	await page.getByRole('button', { name: `History for ${names[1]}` }).click();
	await expect(pane.locator('.h-card').first()).toHaveText(names[1]);

	// move the pinned exercise from the second row to the third: an index pin would
	// now show whatever slid into the second row
	await page.getByRole('button', { name: `Actions for ${names[1]}` }).click();
	await page.locator('.ex-block').nth(1).getByRole('button', { name: 'Move down' }).click();
	await expect(page.locator('.ex-name').nth(2)).toHaveText(names[1]);
	await expect(pane.locator('.h-card').first()).toHaveText(names[1]);
});
