import { test, expect, type Page } from '@playwright/test';
import { freshHome } from './fresh';
import type { Exercise, Template, WorkoutSession } from '../src/lib/types';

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

// ── The screen itself: what it shows with auto-progression off, for an exercise never
// done, for a template that is gone, and when storage cannot be read.
const stamp = '2026-11-01T00:00:00.000Z';
const bench: Exercise = {
	id: 'e2e-pr-bench', name: 'Screen Test Bench', equipment: 'barbell', trackingType: 'weight_reps', loadType: 'total',
	primaryMuscles: ['chest'], secondaryMuscles: [], defaultTargetReps: 5, weightStep: 2.5, defaultRestSec: 60, updatedAt: stamp
};
const untried: Exercise = { ...bench, id: 'e2e-pr-row', name: 'Screen Test Row' };
const template: Template = {
	id: 'e2e-pr-tpl', name: 'Screen Test Day', createdAt: stamp, updatedAt: stamp, groups: [],
	exercises: [
		{ exerciseId: bench.id, plannedSets: [40, 45, 50].map((targetWeight) => ({ targetReps: 5, targetWeight, targetRestSec: 60 })) },
		{ exerciseId: untried.id, plannedSets: [0, 1].map(() => ({ targetReps: 8, targetWeight: 30, targetRestSec: 60 })) }
	]
};
// every rep at 60 kg, well past the plan
const done: WorkoutSession = {
	id: 'e2e-pr-done', title: template.name, sourceTemplateId: template.id, updatedAt: '2026-11-03T11:00:00.000Z',
	startedAt: '2026-11-03T10:00:00.000Z', endedAt: '2026-11-03T11:00:00.000Z',
	exercises: [{ exerciseId: bench.id, sets: [0, 1, 2].map((index) => ({ index, completed: true, weight: 60, reps: 5 })) }]
};
async function seedScreen(page: Page) {
	await freshHome(page);
	await page.evaluate(async ({ exercises, tpl, session }) => {
		await new Promise<void>((resolve, reject) => {
			const open = indexedDB.open('buffy');
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const tx = db.transaction(['exercises', 'sessions', 'templates'], 'readwrite');
				for (const e of exercises) tx.objectStore('exercises').put(e);
				tx.objectStore('templates').put(tpl);
				tx.objectStore('sessions').put(session);
				tx.oncomplete = () => { db.close(); resolve(); };
				tx.onerror = () => { db.close(); reject(tx.error); };
			};
		});
	}, { exercises: [bench, untried], tpl: template, session: done });
}
const card = (page: Page, name: string) => page.locator('.card.card-pad').filter({ hasText: name });
const weightOf = (page: Page, exercise: string, set: number) =>
	page.getByRole('table', { name: `${exercise} sets` }).getByLabel(`Set ${set} weight in kilograms`, { exact: true });

test('with auto-progression off the screen shows the plan, and Start uses exactly that', async ({ page }) => {
	await seedScreen(page);
	await page.goto(`/template/${template.id}/progression`);
	const row = card(page, bench.name);
	const accept = page.getByRole('button', { name: 'Accept all & Start', exact: true });
	const start = page.getByRole('button', { name: 'Start', exact: true });
	const flip = page.getByRole('switch', { name: 'Auto-progression' });

	await expect(row).toContainText('last: 5×60kg · hit target');
	await expect(row).toContainText('62.5kg');
	await expect(row).toContainText('+2.5');
	await expect(accept).toBeEnabled();

	// off: the plan as written, last time as a plain fact, and nothing to accept
	await flip.click();
	await expect(flip).toHaveAttribute('aria-checked', 'false');
	await expect(row).toContainText('3 × 5 · 40kg / 45kg / 50kg');
	await expect(row).toContainText('last: 5×60kg');
	await expect(row).not.toContainText('hit target');
	await expect(row).not.toContainText('+2.5');
	await expect(row.locator('.setcheck')).toHaveCount(0);
	await expect(page.getByText(/These are the numbers in your Screen Test Day plan/)).toBeVisible();
	await expect(accept).toHaveCount(0);
	await expect(start).toBeEnabled();

	// and back on, live
	await flip.click();
	await expect(row).toContainText('62.5kg');
	await expect(accept).toBeEnabled();

	await flip.click();
	await start.click();
	await expect(page).toHaveURL(/\/workout$/);
	for (const [i, kg] of [40, 45, 50].entries()) await expect(weightOf(page, bench.name, i + 1)).toHaveValue(String(kg));
});

test('an exercise never done shows the plan, which is what Start puts in its rows', async ({ page }) => {
	await seedScreen(page);
	await page.goto(`/template/${template.id}/progression`);
	const row = card(page, untried.name);
	await expect(row).toContainText('no history yet');
	await expect(row).toContainText('2 × 8 · 30kg');
	await expect(row).toContainText('as planned');
	await page.getByRole('button', { name: 'Accept all & Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	await expect(weightOf(page, untried.name, 1)).toHaveValue('30');
	await expect(weightOf(page, bench.name, 1)).toHaveValue('62.5');
});

test('a template that is gone says so, with no Start that cannot work', async ({ page }) => {
	await seedScreen(page);
	await page.goto('/template/no-such-template/progression');
	await expect(page.getByRole('alert')).toContainText('This template is no longer here.');
	await expect(page.getByRole('button', { name: /Start/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'Back to Workouts', exact: true }).click();
	await expect(page.getByRole('button', { name: /Quick log a workout/ })).toBeVisible();
});

test('a failed read offers Try again instead of a blank screen', async ({ page }) => {
	await seedScreen(page);
	await page.goto(`/template/${template.id}`);
	await expect(page.getByRole('heading', { name: template.name })).toBeVisible();
	await page.evaluate(() => {
		const w = window as unknown as { breakReads: boolean };
		w.breakReads = true;
		const real = IDBObjectStore.prototype.get;
		IDBObjectStore.prototype.get = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
			if (w.breakReads && this.name === 'templates') throw new DOMException('broken on purpose', 'UnknownError');
			return real.call(this, key);
		};
	});
	await page.getByRole('button', { name: 'Auto-Progression', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('Couldn’t load your suggestions.');
	await expect(page.getByRole('button', { name: /Start/ })).toHaveCount(0);
	await page.evaluate(() => ((window as unknown as { breakReads: boolean }).breakReads = false));
	await page.getByRole('button', { name: 'Try again', exact: true }).click();
	await expect(card(page, bench.name)).toContainText('62.5kg');
	await expect(page.getByRole('button', { name: 'Accept all & Start', exact: true })).toBeEnabled();
});
