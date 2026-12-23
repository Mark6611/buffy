import { test, expect, type Page } from '@playwright/test';
import { answerConfirm, freshHome, settled } from './fresh';

// Finishing a workout: what the screen says, and what the template keeps.

test.beforeEach(({ page }) => freshHome(page));

async function startShoulderCore(page: Page) {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
}

async function finishEarly(page: Page) {
	await page.getByRole('button', { name: 'Finish', exact: true }).click();
	await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');
}

/** The planned rests of Shoulder Core's first exercise, as stored. */
async function storedRests(page: Page): Promise<(number | undefined)[]> {
	return page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const all = await new Promise<any[]>((res, rej) => {
			const q = db.transaction('templates').objectStore('templates').getAll();
			q.onsuccess = () => res(q.result);
			q.onerror = () => rej(q.error);
		});
		db.close();
		return all.find((t) => t.name === 'Shoulder Core').exercises[0].plannedSets.map((p: any) => p.targetRestSec);
	});
}

test('Finish says "Workout saved" with its totals behind the template question, and once more on the workout’s page', async ({ page }) => {
	await startShoulderCore(page);
	const row = page.locator('.ex-block').first().locator('tbody tr').first();
	await row.locator('input[type="number"]').last().fill('16');
	await page.getByRole('checkbox').first().click();
	await finishEarly(page);

	// the question slides up over the saved workout, not over an empty screen
	await expect(page.getByRole('dialog')).toContainText('Update “Shoulder Core”?');
	const screen = page.locator('.app-stage .screen');
	await expect(screen.getByText('Workout saved')).toBeVisible();
	await expect(screen.getByRole('heading', { name: 'Shoulder Core' })).toBeVisible();
	await expect(screen).toContainText(/1\s*sets/);
	await settled(page);
	const before = await screen.getByRole('heading', { name: 'Shoulder Core' }).boundingBox();

	// the workout's own page opens with the same block in the same place
	await page.getByRole('button', { name: 'Leave template as-is' }).click();
	await expect(page).toHaveURL(/\/history\/[^/]+$/);
	await expect(page.getByText('Logged exercises')).toBeVisible();
	await expect(page.getByText('Workout saved')).toBeVisible();
	await settled(page);
	const after = await page.getByRole('heading', { name: 'Shoulder Core' }).boundingBox();
	expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);

	// said once: not again on a reload
	await page.reload();
	await expect(page.getByText('Logged exercises')).toBeVisible();
	await expect(page.getByText('Workout saved')).toHaveCount(0);
});

test('"Replace template" keeps the planned rests, except one typed in the list — also after the app was closed', async ({ page }) => {
	await startShoulderCore(page);
	const planned = await storedRests(page);
	expect(planned.length).toBeGreaterThanOrEqual(3);
	const block = page.locator('.ex-block').first();

	// type a rest for set 2, then lose the app mid-workout
	const rest2 = block.getByLabel('Set 2 planned rest');
	await rest2.fill('120'); // digits are seconds
	await rest2.press('Enter');
	await expect(rest2).toHaveValue('02:00');
	await page.reload();
	await expect(block.getByLabel('Set 2 planned rest')).toHaveValue('02:00');

	// tick everything of the first exercise within seconds of each other: rests of 0–1 s
	const checks = block.getByRole('checkbox');
	for (let i = 0; i < planned.length; i++) await checks.nth(i).click();
	await page.getByRole('button', { name: 'Finish', exact: true }).click();
	await page.getByRole('button', { name: 'Replace template with this workout' }).click();
	await expect(page).toHaveURL(/\/history\/[^/]+$/);

	const now = await storedRests(page);
	expect(now).toEqual(planned.map((r, i) => (i === 1 ? 120 : r)));
});

test('a template opens on its own name and exercises, with no empty box above them', async ({ page }) => {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	const name = page.getByRole('heading', { name: 'Shoulder Core', exact: true });
	await expect(name).toBeVisible();
	await settled(page);
	const bar = await page.locator('.topbar').boundingBox();
	const box = await name.boundingBox();
	expect(box!.y - (bar!.y + bar!.height)).toBeLessThan(40);
});

// The iOS app's first URL is capacitor://localhost, whose path is empty, not "/". A
// browser cannot be sent there, so its URL objects are made to say the same: that is all
// the router and the layout ever see of it. Without this the plain reload test passed for
// every build in which reopening mid-workout left you on Home.
for (const [where, emptyPath] of [['a browser', false], ['the iOS app, whose first path is empty', true]] as const) {
	test(`reopening mid-workout lands back in it: ${where}`, async ({ page }) => {
		await startShoulderCore(page);
		await page.getByRole('checkbox').first().click();
		await expect(page.locator('tr.row-done')).toHaveCount(1);
		if (emptyPath) {
			await page.addInitScript(() => {
				const real = Object.getOwnPropertyDescriptor(URL.prototype, 'pathname')!;
				Object.defineProperty(URL.prototype, 'pathname', {
					...real,
					get() {
						const path = real.get!.call(this);
						return path === '/' ? '' : path;
					}
				});
			});
		}
		await page.goto('/');
		if (emptyPath) expect(await page.evaluate(() => new URL(location.origin).pathname)).toBe('');
		await expect(page).toHaveURL(/\/workout$/);
		await expect(page.locator('tr.row-done')).toHaveCount(1);
	});
}
