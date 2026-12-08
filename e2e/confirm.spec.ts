import { test, expect, type Page } from '@playwright/test';
import { answerConfirm, freshHome, settled } from './fresh';

// "Are you sure?" is a sheet whose buttons name what they do ($lib/stores/confirm.svelte),
// not window.confirm — in the iOS app that was a system alert reading "Cancel / OK".

test.beforeEach(({ page }) => freshHome(page));

async function startShoulderCore(page: Page) {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
	await settled(page);
}

test('Discard asks in a sheet that names the action, and every way out keeps the workout', async ({ page }) => {
	await startShoulderCore(page);
	const discard = page.getByRole('button', { name: 'Discard workout', exact: true });
	const sheet = page.getByRole('alertdialog');

	// opened from the keyboard, so focus has somewhere to come back to (WebKit does not
	// focus a button on click)
	await discard.focus();
	await page.keyboard.press('Enter');
	await expect(sheet.getByRole('heading')).toHaveText('Discard this workout?');
	await expect(sheet).toContainText('Nothing in it will be saved.');
	// the action, named — and red, since it removes something
	await expect(sheet.getByRole('button', { name: 'Discard workout', exact: true })).toHaveClass(/btn-destructive/);
	await sheet.getByRole('button', { name: 'Keep going', exact: true }).click();
	await expect(sheet).toHaveCount(0);
	await expect(discard).toBeFocused();

	// Escape, and a tap on the dimmed page, are "keep going" too
	await discard.click();
	await expect(sheet).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(sheet).toHaveCount(0);
	await discard.click();
	await expect(sheet).toBeVisible();
	await page.locator('.sheet-backdrop').click({ position: { x: 12, y: 12 } });
	await expect(sheet).toHaveCount(0);
	await expect(page).toHaveURL(/\/workout$/);

	// …and the named button does it
	await discard.click();
	await answerConfirm(page, 'Discard this workout?', 'Discard workout');
	await expect(page.getByRole('button', { name: /Quick log a workout/ })).toBeVisible();
	await expect(page.getByText('Workout in progress')).toHaveCount(0);
});

test('Remove takes an unlogged set in one tap, and asks before a logged one', async ({ page }) => {
	await startShoulderCore(page);
	const checks = page.getByRole('checkbox', { name: /of Dumbbell Shoulder Press complete/ });
	const remove = page.getByRole('button', { name: 'Remove last set from Dumbbell Shoulder Press' });
	const n = await checks.count();

	await remove.click(); // a planned set, nothing logged: no question
	await expect(checks).toHaveCount(n - 1);
	await expect(page.getByRole('alertdialog')).toHaveCount(0);

	await page.getByRole('checkbox', { name: `Set ${n - 1} of Dumbbell Shoulder Press complete` }).click();
	await remove.click();
	await answerConfirm(page, `Delete Set ${n - 1}?`, 'Cancel');
	await expect(checks).toHaveCount(n - 1); // kept
	await remove.click();
	await answerConfirm(page, `Delete Set ${n - 1}?`, 'Delete set');
	await expect(checks).toHaveCount(n - 2);
});

test('a swiped logged set waits, pushed aside, for the answer — Cancel puts it back', async ({ page }) => {
	await startShoulderCore(page);
	const rows = page.locator('.ex-block').first().locator('tbody tr');
	const before = await rows.count();
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	await settled(page);

	async function swipeFirstRow() {
		const box = (await rows.first().boundingBox())!;
		const x = box.x + 40;
		const y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		for (let i = 1; i <= 6; i++) await page.mouse.move(x - i * 20, y);
		await page.mouse.up();
	}

	await swipeFirstRow();
	// while the question is up the row stays where it was pushed
	await expect(page.getByRole('alertdialog')).toBeVisible();
	expect(await rows.first().evaluate((el) => getComputedStyle(el).transform)).not.toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
	await answerConfirm(page, 'Delete Set 1?', 'Cancel');
	await expect(rows).toHaveCount(before);
	// back where it was, not left pushed aside
	await expect.poll(() => rows.first().evaluate((el) => getComputedStyle(el).transform)).toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);

	await swipeFirstRow();
	await answerConfirm(page, 'Delete Set 1?', 'Delete set');
	await expect(rows).toHaveCount(before - 1);
});

test('two questions in a row, then "Keep going": focus goes back to Finish', async ({ page }) => {
	await page.clock.install();
	await page.reload();
	await startShoulderCore(page);
	await page.getByRole('checkbox', { name: 'Set 1 of Dumbbell Shoulder Press complete' }).click();
	await page.clock.fastForward('03:00:00'); // left running for hours, one set unticked
	const finish = page.getByRole('button', { name: 'Finish', exact: true });
	await finish.focus();
	await page.keyboard.press('Enter');
	await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');
	// the second question was opened by the first, which is gone by its answer
	const when = page.getByRole('dialog', { name: 'When did you finish?' });
	await expect(when).toBeVisible();
	await when.getByRole('button', { name: 'Keep going', exact: true }).click();
	await expect(when).toHaveCount(0);
	await expect(finish).toBeFocused();
	await expect(page).toHaveURL(/\/workout$/);
});
