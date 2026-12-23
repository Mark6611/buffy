import { test, expect, type Page } from '@playwright/test';
import { answerConfirm, freshHome, settled, withInsets } from './fresh';

// The gym session itself, on an ordinary iPhone: what is next after skipping ahead, a
// wrong tick taken back, the rest's own words and its Undo, the end of a workout, cardio
// rows, and the double taps. The folded Duo's timer is in workout-timer.spec.ts.

// a worker-served stylesheet would skip the inset rewrite (withInsets)
test.use({ serviceWorkers: 'block' });

async function onAPhone(page: Page) {
	await page.setViewportSize({ width: 393, height: 852 });
	await withInsets(page, { top: 59, right: 0, bottom: 34, left: 0 });
	await freshHome(page);
	await settled(page);
}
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
/** Two sets of six (the curl's own default is nine) of each: a template that ends quickly. */
async function shortTemplate(page: Page, names = ['Dumbbell Bicep Curl']) {
	await page.evaluate(async (names) => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const all = await new Promise<{ id: string; name: string }[]>((res, rej) => {
			const q = db.transaction('exercises').objectStore('exercises').getAll();
			q.onsuccess = () => res(q.result);
			q.onerror = () => rej(q.error);
		});
		const now = new Date().toISOString();
		const set = { targetReps: 6, targetWeight: 10, targetRestSec: 90 };
		await new Promise<void>((res, rej) => {
			const tx = db.transaction('templates', 'readwrite');
			tx.objectStore('templates').put({
				id: 'two-sets', name: 'Two Sets', groups: [], createdAt: now, updatedAt: now,
				exercises: names.map((n) => ({ exerciseId: all.find((e) => e.name === n)!.id, groupId: null, plannedSets: [set, set] }))
			});
			tx.oncomplete = () => res();
			tx.onerror = () => rej(tx.error);
		});
		db.close();
	}, names);
	await page.goto('/template/two-sets');
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	await settled(page);
}
const banner = (page: Page) => page.locator('.rest-banner');
const circle = (page: Page, set: number, name: string) => page.getByRole('checkbox', { name: `Set ${set} of ${name} complete`, exact: true });

test('after skipping ahead the highlight stays with that exercise, then goes back', async ({ page }) => {
	await onAPhone(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Dumbbell Shoulder Press/]);
	const active = page.locator('tr.row-active').getByRole('checkbox');
	await circle(page, 1, 'Dumbbell Shoulder Press').click();
	await expect(active).toHaveAccessibleName('Set 2 of Dumbbell Shoulder Press complete');
	await active.click();
	await active.click();
	await expect(active).toHaveAccessibleName('Set 1 of Dumbbell Bicep Curl complete');
	// and an exercise added when all is done is next at once
	for (let i = 0; i < 3; i++) await active.click();
	await expect(active).toHaveCount(0);
	await page.getByRole('button', { name: /Add exercise/ }).click();
	await page.getByRole('button', { name: /Leg Extension/ }).first().click();
	await expect(active).toHaveAccessibleName('Set 1 of Leg Extension complete');
});

test('a tick on the wrong row, taken back, gives the running rest back', async ({ page }) => {
	await onAPhone(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Leg Extension/]);
	await circle(page, 1, 'Dumbbell Bicep Curl').click();
	const field = page.getByRole('textbox', { name: 'Rest time' });
	await expect(field).toHaveValue('01:30');
	await banner(page).getByRole('button', { name: '+15' }).click();
	await expect(field).toHaveValue('01:45');
	const wrong = circle(page, 3, 'Leg Extension');
	await wrong.click();
	await expect(field).toHaveValue('01:15'); // the leg extension's own
	await wrong.click();
	await expect(field).toHaveValue('01:45');
	await expect(page.locator('.ex-block').first().locator('.rest-banner')).toHaveCount(1);
	await expect(page.locator('tr.row-active').getByRole('checkbox')).toHaveAccessibleName('Set 2 of Dumbbell Bicep Curl complete');
});

test('over, the banner says so, and +15 is fifteen seconds from now', async ({ page }) => {
	await page.clock.install();
	await onAPhone(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	await circle(page, 1, 'Dumbbell Bicep Curl').click();
	await page.clock.runFor(100_000);
	await expect(banner(page).locator('.rest-label')).toHaveText('Rest over');
	await banner(page).getByRole('button', { name: '+15' }).click();
	await expect(banner(page).locator('.rest-label')).toHaveText('Rest');
	await expect(banner(page).locator('.rest-time')).toHaveText(/^00:1[345]$/);
});

test('Skip in the banner can be undone, and the message moves nothing', async ({ page }) => {
	await onAPhone(page);
	await quickLog(page, [/Dumbbell Bicep Curl/, /Leg Extension/, /Dumbbell Shoulder Press/]);
	await circle(page, 1, 'Dumbbell Bicep Curl').click();
	await banner(page).getByRole('button', { name: '+15' }).click();
	const field = page.getByRole('textbox', { name: 'Rest time' });
	await expect(field).toHaveValue('01:45');
	await banner(page).getByRole('button', { name: 'skip' }).click();
	await expect(banner(page)).toHaveCount(0);
	const undo = page.getByRole('button', { name: 'Undo skip' });
	await expect(undo).toBeVisible();
	await expect(page.locator('.undo-toast [role="status"]')).toHaveText(/^Rest skipped/);
	const box = (await undo.boundingBox())!;
	expect(box.height).toBeGreaterThanOrEqual(44);
	expect(852 - (box.y + box.height)).toBeGreaterThanOrEqual(34); // above the home indicator
	await undo.click();
	await expect(field).toHaveValue('01:45');
	await expect(undo).toHaveCount(0);
	// left alone it goes by itself, and the list stays where it was throughout
	await banner(page).getByRole('button', { name: 'skip' }).click();
	const top = () => page.locator('.ex-block').nth(1).evaluate((el) => Math.round(el.getBoundingClientRect().top));
	await expect(undo).toBeVisible();
	const before = await top();
	await expect(undo).toHaveCount(0, { timeout: 8000 });
	expect(await top()).toBe(before);
	// a keyboard's focus is not lost with the button that went
	await circle(page, 2, 'Dumbbell Bicep Curl').click();
	await banner(page).getByRole('button', { name: 'skip' }).focus();
	await page.keyboard.press('Enter');
	await expect(undo).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(banner(page).getByRole('button', { name: 'skip' })).toBeFocused();
});

test('a template workout: the plan\'s reps in the header, and no countdown after the last set', async ({ page }) => {
	await onAPhone(page);
	await shortTemplate(page);
	await expect(page.locator('.ex-meta').first()).toContainText('2 sets · target 6 reps');
	await circle(page, 1, 'Dumbbell Bicep Curl').click();
	await expect(banner(page)).toBeVisible();
	await circle(page, 2, 'Dumbbell Bicep Curl').click();
	await expect(banner(page)).toHaveCount(0);
	await expect(page.locator('.topbar-rest')).toHaveCount(0);
	// one more set after all: the last one's rest runs, from when it was logged
	await page.getByRole('button', { name: 'Add set' }).click();
	await expect(banner(page)).toBeVisible();
	await expect(page.locator('tr.row-active').getByRole('checkbox')).toHaveAccessibleName('Set 3 of Dumbbell Bicep Curl complete');
});

test('one more set after the end: the rest comes back above it, and the rows stay where they were', async ({ page }) => {
	await onAPhone(page);
	await shortTemplate(page, ['Dumbbell Bicep Curl', 'Dumbbell Shoulder Press', 'Barbell Incline Bench Press']);
	for (const name of ['Dumbbell Shoulder Press', 'Barbell Incline Bench Press', 'Dumbbell Bicep Curl']) {
		for (const n of [1, 2]) await circle(page, n, name).click();
	}
	await expect(banner(page)).toHaveCount(0);
	const row = circle(page, 2, 'Barbell Incline Bench Press');
	const add = page.locator('.ex-block').nth(2).getByRole('button', { name: 'Add set' });
	await add.scrollIntoViewIfNeeded();
	await page.waitForTimeout(700); // an earlier tick's spacer has given itself back
	const before = (await row.boundingBox())!.y;
	await add.click();
	await expect(page.locator('.ex-block').first().locator('.rest-banner')).toHaveCount(1);
	expect(Math.abs((await row.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
	// added by mistake: gone again, and the countdown with it
	await page.locator('.ex-block').nth(2).getByRole('button', { name: 'Remove' }).click();
	await expect(banner(page)).toHaveCount(0);
});

test('the tick draws inside its circle, which never changes size', async ({ page }) => {
	await onAPhone(page);
	await quickLog(page, [/Dumbbell Bicep Curl/]);
	const c = circle(page, 1, 'Dumbbell Bicep Curl');
	const look = () => c.evaluate((b) => ({ w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height, tick: getComputedStyle(b.querySelector('svg')!).opacity }));
	expect(await look()).toEqual({ w: 24, h: 24, tick: '0' });
	await c.click();
	expect(await look()).toMatchObject({ w: 24, h: 24 }); // mid-spring
	await settled(page);
	expect(await look()).toEqual({ w: 24, h: 24, tick: '1' });
	await c.click();
	await settled(page);
	expect(await look()).toEqual({ w: 24, h: 24, tick: '0' });
});

test('a double tap in the picker adds the exercise once, and stays in the workout', async ({ page }) => {
	await onAPhone(page);
	await quickLog(page, []);
	await page.getByRole('button', { name: /Add exercise/ }).click();
	const row = page.getByRole('button', { name: /Dumbbell Bicep Curl/ }).first();
	await expect(row).toBeVisible();
	await row.evaluate((b: HTMLElement) => {
		b.click();
		b.click();
	});
	await expect(page.locator('.ex-block')).toHaveCount(1);
	await page.waitForTimeout(500);
	await expect(page).toHaveURL(/\/workout$/);
	await expect(page.locator('.ex-block')).toHaveCount(1);
});

test('cardio: one row to start, the next set copies it, and a tap selects the number', async ({ page }) => {
	await onAPhone(page);
	await quickLog(page, [/Treadmill/]);
	const block = page.locator('.ex-block').first();
	await expect(block.getByRole('checkbox')).toHaveCount(1);
	const speed = block.getByLabel('Set 1 speed');
	await speed.fill('6.5');
	await block.getByLabel('Set 1 incline').fill('4');
	await block.getByLabel('Set 1 time').fill('600');
	await block.getByLabel('Set 1 time').press('Enter');
	// a tap, then typing: the old number is replaced, not added to (Safari put the caret in
	// it). By touch where the browser has it: with a mouse Safari still places the caret.
	await speed.evaluate((el: HTMLInputElement) => el.blur());
	await (test.info().project.use.hasTouch ? speed.tap() : speed.click());
	await page.keyboard.type('7');
	await expect(speed).toHaveValue('7');
	await block.getByRole('button', { name: 'Add set' }).click();
	await expect(block.getByLabel('Set 2 speed')).toHaveValue('7');
	await expect(block.getByLabel('Set 2 incline')).toHaveValue('4');
	await expect(block.getByLabel('Set 2 time')).toHaveValue('10:00');
});

test('two quick logs on one day are offered two different template names', async ({ page }) => {
	await onAPhone(page);
	const name = page.getByRole('textbox', { name: 'Template name' });
	const save = page.getByRole('button', { name: 'Save as template' });
	const log = async () => {
		await quickLog(page, [/Dumbbell Bicep Curl/]);
		await circle(page, 1, 'Dumbbell Bicep Curl').click();
		await page.getByRole('button', { name: 'Finish' }).click();
		await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');
		await expect(name).toBeVisible();
	};
	await log();
	const first = await name.inputValue();
	await save.click();
	await expect(page).toHaveURL(/\/history\//);
	await page.goto('/');
	await log();
	await expect(name).toHaveValue(`${first} (2)`);
	await name.fill(first.toLowerCase());
	await expect(page.getByText('You already have a template with this name.')).toBeVisible();
	await expect(save).toBeDisabled();
	// the keyboard's Done saves, but not past that
	await name.press('Enter');
	await expect(name).toBeVisible();
	await name.fill('Arms');
	await name.press('Enter');
	await expect(page).toHaveURL(/\/history\//);
	await page.goto('/');
	await expect(page.getByRole('button', { name: /Arms/ }).first()).toBeVisible();
});

test('a weight with a 1.25 kg step reads whole: 101.25', async ({ page }) => {
	await onAPhone(page);
	await quickLog(page, [/Barbell .*Press/]);
	const weight = page.getByLabel('Set 1 weight in kilograms').first();
	for (const size of ['', '20px']) {
		await page.evaluate((dt) => dt && document.documentElement.style.setProperty('--dt-table', dt), size);
		await weight.fill('101.25');
		await weight.evaluate((el: HTMLInputElement) => el.blur());
		// a number field's own scrollWidth hides a cut last digit in some engines: measure the text
		const room = await weight.evaluate((el: HTMLInputElement) => {
			const c = getComputedStyle(el);
			const probe = document.createElement('span');
			probe.style.cssText = `position:absolute;white-space:nowrap;font:${c.font}`;
			probe.textContent = el.value;
			document.body.appendChild(probe);
			const w = probe.getBoundingClientRect().width;
			probe.remove();
			return el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) - w;
		});
		expect(room).toBeGreaterThanOrEqual(0);
	}
});
