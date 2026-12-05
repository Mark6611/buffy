import { test, expect, type Page } from '@playwright/test';
import { freshHome } from './fresh';
import type { Exercise, Template, WorkoutSession } from '../src/lib/types';

// Warm-up sets, end to end on the production bundle: build a ladder in the template,
// log it, and check that the ramp-up sets are shown but not counted — the finished
// workout says 3 sets, and the next target builds on the working weight.
const stamp = '2026-11-01T00:00:00.000Z';
const bench: Exercise = {
	id: 'e2e-wu-bench', name: 'Warm-up Test Bench', equipment: 'barbell', trackingType: 'weight_reps', loadType: 'total',
	primaryMuscles: ['chest'], secondaryMuscles: [], defaultTargetReps: 8, weightStep: 2.5, defaultRestSec: 60, updatedAt: stamp
};
const template: Template = {
	id: 'e2e-wu-tpl', name: 'Warm-up Test Push', createdAt: stamp, updatedAt: stamp, groups: [],
	exercises: [{ exerciseId: bench.id, plannedSets: [0, 1, 2].map(() => ({ targetReps: 8, targetWeight: 80, targetRestSec: 60 })) }]
};

async function seed(page: Page) {
	await page.evaluate(async ({ exercise, tpl }) => {
		await new Promise<void>((resolve, reject) => {
			const open = indexedDB.open('buffy');
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const tx = db.transaction(['exercises', 'templates'], 'readwrite');
				tx.objectStore('exercises').put(exercise);
				tx.objectStore('templates').put(tpl);
				tx.oncomplete = () => { db.close(); resolve(); };
				tx.onerror = () => { db.close(); reject(tx.error); };
			};
		});
	}, { exercise: bench, tpl: template });
	await page.goto('/');
}
async function rows<T>(page: Page, store: 'sessions' | 'templates'): Promise<T[]> {
	return page.evaluate(async (name) => new Promise<unknown[]>((resolve, reject) => {
		const open = indexedDB.open('buffy');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const request = db.transaction(name).objectStore(name).getAll();
			request.onsuccess = () => { db.close(); resolve(request.result); };
		};
	}), store) as Promise<T[]>;
}
/** the SET column of the first exercise table on screen, top to bottom */
const marks = (page: Page) => page.locator('table.settable').first().locator('tbody tr td.l').allInnerTexts();

test.beforeEach(async ({ page }) => {
	await freshHome(page);
	await seed(page);
});

test('a warm-up ladder is planned, logged and shown — and not counted', async ({ page }) => {
	// --- plan it: three warm-ups ahead of 3 × 8 at 80
	await page.getByRole('button', { name: 'Open Warm-up Test Push', exact: true }).click();
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	await page.getByRole('button', { name: 'Warm-up sets for Warm-up Test Bench', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Warm-up sets' });
	await expect(sheet.getByRole('switch')).toHaveCount(3);
	await sheet.getByRole('button', { name: 'Suggest warm-up sets', exact: true }).click();
	await expect(sheet.getByText('Warm-up sets added ahead of your working sets.')).toBeVisible();
	await expect(sheet.getByRole('switch')).toHaveCount(6);
	await expect(sheet.getByRole('switch', { name: 'Row 1, 40×8: warm-up' })).toHaveAttribute('aria-checked', 'true');
	await expect(sheet.getByRole('switch', { name: 'Row 4, 80×8: warm-up' })).toHaveAttribute('aria-checked', 'false');
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(sheet).toHaveCount(0);
	// the table numbers working sets among themselves: the first real set is still Set 1
	await expect(page.getByLabel('Warm-up 2 target weight in kilograms', { exact: true })).toHaveValue('55');
	await expect(page.getByLabel('Set 1 target weight in kilograms', { exact: true })).toHaveValue('80');
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(/\/template\/[^/]+$/);
	// the routine is described by its working sets
	await expect(page.getByText('3 × 8 · 80kg + 3 warm-up')).toBeVisible();

	// --- do it
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	expect(await marks(page)).toEqual(['W', 'W', 'W', '1', '2', '3']);
	await expect(page.getByLabel('Warm-up 1 weight in kilograms', { exact: true })).toHaveValue('40');
	await expect(page.getByLabel('Warm-up 3 reps', { exact: true })).toHaveValue('3');
	await expect(page.getByLabel('Set 1 weight in kilograms', { exact: true })).toHaveValue('80');
	for (const name of ['Warm-up 1', 'Warm-up 2', 'Warm-up 3', 'Set 1', 'Set 2', 'Set 3']) {
		await page.getByRole('checkbox', { name: `${name} of Warm-up Test Bench complete`, exact: true }).click();
	}
	await page.getByRole('button', { name: 'Finish', exact: true }).click();
	// logged exactly as planned, warm-ups included: nothing to offer the template
	await expect(page).toHaveURL(/\/history\/[^/]+$/);

	// --- shown, not counted
	const kpis = page.locator('.card.card-pad').first();
	await expect(kpis).toContainText('3'); // sets
	await expect(kpis).not.toContainText('6');
	const saved = (await rows<WorkoutSession>(page, 'sessions')).find((s) => s.sourceTemplateId === template.id)!;
	expect(saved.exercises[0].sets.map((s) => s.kind ?? 'work')).toEqual(['warmup', 'warmup', 'warmup', 'work', 'work', 'work']);
	expect(await page.locator('table.settable').first().locator('tbody tr td.l').allInnerTexts()).toEqual(['W', 'W', 'W', '1', '2', '3']);

	// --- the next target builds on 80, not on the ladder; the warm-ups keep their numbers
	await page.goto('/');
	await page.getByRole('button', { name: 'Open Warm-up Test Push', exact: true }).click();
	await page.getByRole('button', { name: 'Auto-Progression', exact: true }).click();
	const suggestion = page.locator('.card.card-pad').filter({ hasText: 'Warm-up Test Bench' });
	await expect(suggestion).toContainText('last: 8×80kg');
	await expect(suggestion).toContainText('hit target');
	await expect(suggestion).toContainText(/\b82\.5\s*kg\b/);
	await expect(suggestion).not.toContainText(/\b40\s*kg|\b55\s*kg|67\.5/);
	await page.getByRole('button', { name: 'Accept all & Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	await expect(page.getByLabel('Warm-up 1 weight in kilograms', { exact: true })).toHaveValue('40');
	await expect(page.getByLabel('Set 1 weight in kilograms', { exact: true })).toHaveValue('82.5');
	await expect(page.getByLabel('Set 3 weight in kilograms', { exact: true })).toHaveValue('82.5');
});

test('a set is marked as a warm-up mid-workout, and unmarked again', async ({ page }) => {
	await page.getByRole('button', { name: 'Open Warm-up Test Push', exact: true }).click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	expect(await marks(page)).toEqual(['1', '2', '3']);
	const opener = page.getByRole('button', { name: 'Warm-up sets for Warm-up Test Bench', exact: true });
	await opener.click();
	const sheet = page.getByRole('dialog', { name: 'Warm-up sets' });
	await sheet.getByRole('switch', { name: 'Row 1, 80×8: warm-up' }).click();
	await expect(sheet.getByText('Warm-up 1', { exact: true })).toBeVisible();
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(sheet).toHaveCount(0);
	await expect(opener).toBeFocused(); // focus goes back to what opened the sheet
	expect(await marks(page)).toEqual(['W', '1', '2']);
	// every control of that row is now named for what it is
	await expect(page.getByRole('checkbox', { name: 'Warm-up 1 of Warm-up Test Bench complete', exact: true })).toBeVisible();
	await expect(page.getByLabel('Set 2 weight in kilograms', { exact: true })).toBeVisible();
	await expect(page.getByLabel('Set 3 weight in kilograms', { exact: true })).toHaveCount(0);
	// and back
	await opener.click();
	await sheet.getByRole('switch', { name: 'Row 1, 80×8: warm-up' }).click();
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	expect(await marks(page)).toEqual(['1', '2', '3']);
});
