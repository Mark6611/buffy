import { test, expect } from '@playwright/test';
import { freshHome } from './fresh';

test('accepting progression uses template reps and preserves each set weight', async ({ page }) => {
	await freshHome(page);
	await page.getByRole('button', { name: 'New', exact: true }).click();
	await page.getByLabel('Template name', { exact: true }).fill('Regression Strength');
	await page.getByRole('button', { name: 'Add exercise', exact: true }).click();
	await page.getByRole('button', { name: 'Create custom exercise', exact: true }).click();
	// Custom dumbbell exercises default to 10 reps and a 1 kg increment. This
	// template deliberately prescribes 5 reps and three different loads instead.
	await page.getByPlaceholder('Exercise name', { exact: true }).fill('Regression Press');
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(page.getByLabel('Template name', { exact: true })).toHaveValue('Regression Strength');
	await page.getByRole('button', { name: 'Remove', exact: true }).click();
	await expect(page.getByRole('table', { name: 'Regression Press planned sets' }).locator('tbody tr')).toHaveCount(3);
	for (const [index, weight] of [10, 12, 14].entries()) {
		await page.getByLabel(`Set ${index + 1} target reps`, { exact: true }).fill('5');
		await page.getByLabel(`Set ${index + 1} target weight in kilograms`, { exact: true }).fill(String(weight));
	}
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(/\/template\/[^/]+$/);
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	for (let index = 0; index < 3; index++) {
		await expect(page.getByLabel(`Set ${index + 1} reps`, { exact: true })).toHaveValue('5');
		await page.getByRole('checkbox', { name: `Set ${index + 1} of Regression Press complete`, exact: true }).click();
	}
	await page.getByRole('button', { name: 'Finish', exact: true }).click();
	// Logging exactly the plan skips the template-sync sheet and leaves it intact.
	await expect(page).toHaveURL(/\/history\//);
	await page.goto('/');
	await page.getByRole('button', { name: 'Open Regression Strength', exact: true }).click();
	await page.getByRole('button', { name: 'Auto-Progression', exact: true }).click();
	const suggestion = page.locator('.card.card-pad').filter({ hasText: 'Regression Press' });
	await expect(suggestion).toContainText('hit target');
	for (const weight of [11, 13, 15]) {
		await expect(suggestion).toContainText(new RegExp(`\\b${weight}\\s*kg\\b`));
	}
	await page.getByRole('button', { name: 'Accept all & Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	await expect(page.getByRole('checkbox')).toHaveCount(3);
	for (const [index, weight] of [11, 13, 15].entries()) {
		await expect(page.getByLabel(`Set ${index + 1} weight in kilograms`, { exact: true })).toHaveValue(String(weight));
		await expect(page.getByLabel(`Set ${index + 1} reps`, { exact: true })).toHaveValue('5');
	}

	// The exercise-history sheet carries the same per-set targets in its "Next target"
	// tile. It read only the exercise-wide fields a template exercise does not have, so
	// the tile silently vanished for every template-started exercise.
	await page.getByRole('button', { name: 'History for Regression Press', exact: true }).click();
	const sheet = page.getByRole('dialog');
	await expect(sheet.locator('.exhist-card').filter({ hasText: 'Next target' })).toContainText('11 / 13 / 15 kg');
	await sheet.getByRole('button', { name: 'Done' }).click();
	await expect(sheet).toHaveCount(0);

	// Now lift MORE than the plan asks, hit every rep, and leave the template alone.
	// The next target must build on what was lifted (20 kg → 21), not step back down to
	// the plan (10/12/14 → 11/13/15) — and must keep doing so, not repeat one step.
	for (let index = 0; index < 3; index++) {
		await page.getByLabel(`Set ${index + 1} weight in kilograms`, { exact: true }).fill('20');
		await page.getByRole('checkbox', { name: `Set ${index + 1} of Regression Press complete`, exact: true }).click();
	}
	await page.getByRole('button', { name: 'Finish', exact: true }).click();
	await page.getByRole('button', { name: 'Leave template as-is', exact: true }).click();
	await expect(page).toHaveURL(/\/history\//);
	await page.goto('/');
	await page.getByRole('button', { name: 'Open Regression Strength', exact: true }).click();
	await page.getByRole('button', { name: 'Auto-Progression', exact: true }).click();
	await expect(suggestion).toContainText('hit target');
	await expect(suggestion).toContainText(/\b21\s*kg\b/);
	await expect(suggestion).not.toContainText(/\b1[135]\s*kg\b/);
});
