import { test, expect, type Page } from '@playwright/test';
import { freshHome, settled } from './fresh';

// The exercise history on the workout screen: the last sessions of one exercise, set
// by set. It is a sheet on every phone and the right-hand pane on the unfolded
// iPhone Duo — the same content either way, so it is never tied to one pose.

/** Two finished Shoulder Core sessions and one from another template ("another gym")
 *  with visibly heavier numbers, written straight into IndexedDB. */
async function seedHistory(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const templates = await new Promise<any[]>((res, rej) => {
			const q = db.transaction('templates').objectStore('templates').getAll();
			q.onsuccess = () => res(q.result);
			q.onerror = () => rej(q.error);
		});
		const tpl = templates.find((t) => t.name === 'Shoulder Core');
		const mk = (id: string, tplId: string, day: string, weight: number) => ({
			id,
			sourceTemplateId: tplId,
			title: 'Seeded',
			startedAt: `2026-10-${day}T10:00:00.000Z`,
			endedAt: `2026-10-${day}T11:00:00.000Z`,
			exercises: tpl.exercises.map((te: any) => ({
				exerciseId: te.exerciseId,
				sets: te.plannedSets.map((_: unknown, i: number) => ({ index: i, completed: true, weight, reps: 10 }))
			}))
		});
		await new Promise<void>((res, rej) => {
			const tx = db.transaction('sessions', 'readwrite');
			const st = tx.objectStore('sessions');
			st.put(mk('seed-a1', tpl.id, '05', 11));
			st.put(mk('seed-a2', tpl.id, '12', 13));
			st.put(mk('seed-b1', 'another-gym', '09', 77));
			tx.oncomplete = () => res();
			tx.onerror = () => rej(tx.error);
		});
		db.close();
	});
}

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

test('on the unfolded iPhone Duo the history is the right-hand pane, and a sheet again once folded', async ({ page }) => {
	// what the native shell does on a hinged device (src/lib/hinge.ts)
	await page.addInitScript(() => {
		const mark = () => {
			document.documentElement.dataset.foldable = '';
		};
		if (document.documentElement) mark();
		else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); mark(); } }).observe(document, { childList: true });
	});
	await page.setViewportSize({ width: 951, height: 669 }); // open: landscape, hinge down the middle
	await startShoulderCore(page);

	const pane = page.locator('.split-aside');
	await expect(pane).toBeVisible();
	// the two panes meet at the fold, the middle of the viewport — measured once the
	// screen has finished easing in (the navigation animation offsets it until then)
	await settled(page);
	const box = await pane.boundingBox();
	expect(Math.round(box!.x)).toBe(476);
	expect(Math.round(box!.x + box!.width)).toBe(951);
	const screen = await page.locator('.screen').boundingBox();
	expect(Math.round(screen!.x + screen!.width)).toBe(476);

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
	await page.addInitScript(() => {
		const mark = () => {
			document.documentElement.dataset.foldable = '';
		};
		if (document.documentElement) mark();
		else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); mark(); } }).observe(document, { childList: true });
	});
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
