import { test, expect } from '@playwright/test';
import { DUO_INSETS, answerConfirm, asDuo, freshHome, settled, withInsets } from './fresh';

test.beforeEach(({ page }) => freshHome(page));

test('template → log a set → rest → finish → history', async ({ page }) => {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);

	// log the first set → rest banner appears
	await page.getByRole('checkbox').first().click();
	await expect(page.locator('.rest-banner')).toBeVisible();
	await expect(page.locator('tr.row-done')).toHaveCount(1);

	// only one set of the exercise is ticked: Finish asks before dropping the rest
	await page.getByRole('button', { name: 'Finish' }).click();
	await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');
	await expect(page.getByText(/Update .Shoulder Core.\?/)).toBeVisible();
	await page.getByRole('button', { name: 'Leave template as-is' }).click();
	await expect(page).toHaveURL(/\/history\//);
	await expect(page.getByRole('heading', { name: 'Shoulder Core' })).toBeVisible();
});

test('finishing a template workout can push edited weights back to the template', async ({ page }) => {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);

	// bump the first set's weight, then log it (row order: reps input, then weight input)
	const firstRow = page.locator('.ex-block').first().locator('tbody tr').first();
	await firstRow.locator('input[type="number"]').last().fill('16');
	await page.getByRole('checkbox').first().click();

	// only one set of the exercise is ticked: Finish asks before dropping the rest
	await page.getByRole('button', { name: 'Finish' }).click();
	await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');
	await page.getByRole('button', { name: 'Update weights only' }).click();
	await expect(page).toHaveURL(/\/history\//);

	// the template's summary line reads its first set's target weight
	await page.goto('/');
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await expect(page.getByText(/16kg/)).toBeVisible();
});

test('a template workout can be saved as a new, renamed template without touching the original', async ({ page }) => {
	// the original's first-set weight, read before anything changes
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
	const firstRow = page.locator('.ex-block').first().locator('tbody tr').first();
	const weight = firstRow.locator('input[type="number"]').last();
	const original = await weight.inputValue();
	expect(original).not.toBe('17');

	// a different gym's calibration: change the load, log the set
	await weight.fill('17');
	await page.getByRole('checkbox').first().click();
	// only one set of the exercise is ticked: Finish asks before dropping the rest
	await page.getByRole('button', { name: 'Finish' }).click();
	await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');

	// third option → naming step, prefilled with a non-clashing name
	await page.getByRole('button', { name: 'Save as a new template…' }).click();
	const name = page.getByLabel('New template name');
	await expect(name).toHaveValue('Shoulder Core copy');

	// the original's own name is refused, with a reason
	await name.fill('shoulder core');
	await expect(page.getByText('You already have a template with this name.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Save new template' })).toBeDisabled();

	// Back returns to the three choices; nothing was saved
	await page.getByRole('button', { name: 'Back' }).click();
	await expect(page.getByRole('button', { name: 'Update weights only' })).toBeVisible();

	await page.getByRole('button', { name: 'Save as a new template…' }).click();
	await page.getByLabel('New template name').fill('Shoulder Core — Gym B');
	await page.getByRole('button', { name: 'Save new template' }).click();
	await expect(page).toHaveURL(/\/history\//);
	// the workout follows the template it became: it is that template's first session,
	// not one more of the original's
	await expect(page.getByRole('heading', { name: 'Shoulder Core — Gym B' })).toBeVisible();

	// both templates exist; the new one carries today's load, the original does not
	await page.goto('/');
	await expect(page.getByRole('button', { name: /Shoulder Core — Gym B/ }).first()).toBeVisible();
	await expect(page.locator('.tpl-card', { hasText: 'Shoulder Core — Gym B' })).toContainText('Last trained');
	await expect(page.locator('.tpl-card', { hasText: /^(?!.*Gym B).*Shoulder Core/ }).first()).toContainText('Not trained yet');
	await page.getByRole('button', { name: /Shoulder Core — Gym B/ }).first().click();
	await expect(page.getByText(/17kg/).first()).toBeVisible();

	await page.goto('/');
	await page.getByRole('button', { name: /^(?!.*Gym B).*Shoulder Core/ }).first().click();
	await expect(page.getByRole('heading', { name: 'Shoulder Core', exact: true })).toBeVisible();
	await expect(page.getByText(/17kg/)).toHaveCount(0);
	await expect(page.getByText(new RegExp(`${original}kg`)).first()).toBeVisible();
});

test('naming the new template: Back and Save stay whole above the keyboard on the folded Duo', async ({ page }) => {
	await page.setViewportSize({ width: 466, height: 678 });
	await asDuo(page);
	await withInsets(page, DUO_INSETS);
	await page.goto('/');
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await page.locator('.ex-block').first().locator('tbody tr').first().locator('input[type="number"]').last().fill('17');
	await page.getByRole('checkbox').first().click();
	await page.getByRole('button', { name: 'Finish' }).click();
	await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');
	await page.getByRole('button', { name: 'Save as a new template…' }).click();
	const name = page.getByLabel('New template name');
	await expect(name).toBeFocused();
	// the keyboard with its bar, as measured on the Duo simulator (2026-12-24)
	await page.evaluate(() => {
		document.documentElement.style.setProperty('--kb-inset', '372px');
		document.documentElement.setAttribute('data-kb', '');
	});
	await settled(page);
	const sheet = page.locator('.sheet');
	const save = page.getByRole('button', { name: 'Save new template' });
	const bottom = async (l: typeof save) => { const b = (await l.boundingBox())!; return b.y + b.height; };
	await expect.poll(() => bottom(sheet)).toBeLessThanOrEqual(678 - 372 + 1);
	expect(await sheet.evaluate((el) => el.scrollTop)).toBe(0);
	expect(await bottom(save)).toBeLessThanOrEqual(await bottom(sheet));
	expect((await name.boundingBox())!.y).toBeGreaterThan((await sheet.boundingBox())!.y);
});

test('a quick-log workout can be saved as a new template', async ({ page }) => {
	await page.getByRole('button', { name: /Quick log a workout/ }).click();
	await expect(page).toHaveURL(/\/workout/);

	await page.getByRole('button', { name: /Add exercise/ }).click();
	await page.getByRole('button', { name: /Dumbbell Bicep Curl/ }).click();
	await expect(page).toHaveURL(/\/workout/);
	await page.getByRole('checkbox').first().click();

	// only one set of the exercise is ticked: Finish asks before dropping the rest
	await page.getByRole('button', { name: 'Finish' }).click();
	await answerConfirm(page, 'Finish with sets unticked?', 'Finish anyway');
	await expect(page.getByText('Save as a template?')).toBeVisible();
	await page.getByPlaceholder('Template name').fill('My New Split');
	await page.getByRole('button', { name: 'Save as template' }).click();
	await expect(page).toHaveURL(/\/history\//);

	await page.goto('/');
	// .first(): each home card is now a card button PLUS a trailing "Start <name>"
	// button, so the template name matches two roles. The card is first in the DOM.
	await expect(page.getByRole('button', { name: /My New Split/ }).first()).toBeVisible();
});

async function swipeOpen(page: import('@playwright/test').Page, rowLocator: import('@playwright/test').Locator) {
	await settled(page); // raw mouse coordinates: measure only once the screen is at rest
	const box = await rowLocator.boundingBox();
	if (!box) throw new Error('swipe row not found');
	// mid-row, not the right edge: the overflow trigger lives there and stops
	// pointer propagation, so a drag started on it is deliberately a tap
	const startX = box.x + box.width * 0.5;
	const y = box.y + box.height / 2;
	await page.mouse.move(startX, y);
	await page.mouse.down();
	await page.mouse.move(startX - 80, y, { steps: 5 });
	await page.mouse.move(startX - 160, y, { steps: 5 });
	await page.mouse.up();
}

test('swiping an exercise row reveals delete/swap; delete removes it', async ({ page }) => {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);

	const firstBlock = page.locator('.ex-block').first();
	await swipeOpen(page, firstBlock.locator('.swipe-content'));
	await expect(firstBlock.getByRole('button', { name: 'Swap' })).toBeVisible();
	await expect(firstBlock.getByRole('button', { name: 'Delete' })).toBeVisible();

	await firstBlock.getByRole('button', { name: 'Delete' }).click();
	await answerConfirm(page, 'Remove Dumbbell Shoulder Press?', 'Remove');
	await expect(page.getByText('Dumbbell Shoulder Press')).toHaveCount(0);
	await expect(page.locator('.ex-name').first()).toHaveText('Cable Lateral Raise');
});

test('swiping and tapping Swap replaces the exercise', async ({ page }) => {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);

	const firstBlock = page.locator('.ex-block').first();
	await swipeOpen(page, firstBlock.locator('.swipe-content'));
	await firstBlock.getByRole('button', { name: 'Swap' }).click();
	await expect(page).toHaveURL(/\/picker\?to=workout&swap=0/);
	await expect(page.getByText('Swap Exercise')).toBeVisible();

	await page.getByRole('button', { name: /Dumbbell Bicep Curl/ }).click();
	await expect(page).toHaveURL(/\/workout/);
	await expect(page.locator('.ex-name').first()).toHaveText('Dumbbell Bicep Curl');
});

test('an in-progress workout resumes after a reload', async ({ page }) => {
	await page.getByRole('button', { name: /Legs/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
	await page.getByRole('checkbox').first().click();
	await expect(page.locator('tr.row-done')).toHaveCount(1);

	// hard reload — the app should restore the session and land back in /workout
	await page.reload();
	await expect(page).toHaveURL(/\/workout/);
	await expect(page.locator('tr.row-done')).toHaveCount(1);
});

test('a set row can be added and swipe-deleted mid-workout', async ({ page }) => {
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);

	const firstBlock = page.locator('.ex-block').first();
	const rows = firstBlock.locator('tbody tr');
	// the swipes below are raw mouse gestures — see settled() for what a click made
	// while the screen is still easing in does to them
	await expect(firstBlock).toBeVisible();
	await settled(page);
	const before = await rows.count();

	// add a set
	await firstBlock.getByRole('button', { name: 'Add set' }).click();
	await expect(rows).toHaveCount(before + 1);

	// full-swipe the new last row left → it deletes (real mouse drag, matching
	// the pointer-gesture pattern the exercise-row swipe tests established)
	const row = rows.last();
	await row.scrollIntoViewIfNeeded();
	const box = (await row.boundingBox())!;
	// start away from the inputs: the row number cell on the left
	const startX = box.x + 40;
	const y = box.y + box.height / 2;
	await page.mouse.move(startX, y);
	await page.mouse.down();
	for (let i = 1; i <= 6; i++) await page.mouse.move(startX - i * 20, y);
	await page.mouse.up();
	await expect(rows).toHaveCount(before);

	// the last remaining set refuses to delete
	while ((await rows.count()) > 1) {
		const n = await rows.count();
		const r = rows.last();
		const b = (await r.boundingBox())!;
		await page.mouse.move(b.x + 40, b.y + b.height / 2);
		await page.mouse.down();
		for (let i = 1; i <= 6; i++) await page.mouse.move(b.x + 40 - i * 20, b.y + b.height / 2);
		await page.mouse.up();
		// the row slides out first, then the set goes: wait for it before the next swipe
		await expect(rows).toHaveCount(n - 1);
	}
	const lastRow = rows.first();
	const lb = (await lastRow.boundingBox())!;
	await page.mouse.move(lb.x + 40, lb.y + lb.height / 2);
	await page.mouse.down();
	for (let i = 1; i <= 6; i++) await page.mouse.move(lb.x + 40 - i * 20, lb.y + lb.height / 2);
	await page.mouse.up();
	await expect(rows).toHaveCount(1);
});

test('exercises can be reordered from the swipe actions', async ({ page }) => {
	// Use "Legs" — a superset-free template — so blocks map 1:1 to exercises and a
	// Move-down is an exact adjacent swap. (Moving past a superset correctly jumps the
	// whole group, so a grouped template can't assert a simple positional swap.)
	await page.getByRole('button', { name: /Legs/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);

	const names = page.locator('.ex-name');
	const blocks = page.locator('.ex-block');
	const count = await blocks.count();
	const first = (await names.nth(0).textContent())!;
	const second = (await names.nth(1).textContent())!;

	// Move exercise 0 down → it must SWAP with exercise 1 (full order asserted), and
	// the block count must be unchanged. The old test only checked "name at 0 changed",
	// which also passes if Move-down deletes the exercise or scrambles the list.
	await swipeOpen(page, blocks.first().locator('.swipe-content'));
	await blocks.first().getByRole('button', { name: 'Move down' }).click();
	await expect(blocks).toHaveCount(count);
	await expect(names.nth(0)).toHaveText(second);
	await expect(names.nth(1)).toHaveText(first);

	// Move it back up → the original order is fully restored.
	await swipeOpen(page, blocks.nth(1).locator('.swipe-content'));
	await blocks.nth(1).getByRole('button', { name: 'Move up' }).click();
	await expect(blocks).toHaveCount(count);
	await expect(names.nth(0)).toHaveText(first);
	await expect(names.nth(1)).toHaveText(second);
});

test('the "Apply … to more sets" chip goes when exercises move or are removed, never landing under another one', async ({ page }) => {
	// The chip remembers its exercise by position. Before the fix it stayed put when the
	// list shifted, sitting under (and applying to) whichever exercise slid into place —
	// seen on the Duo simulator after moving a Plank up (2026-12-18).
	await page.getByRole('button', { name: /Legs/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
	const blocks = page.locator('.ex-block');
	const chip = page.getByRole('button', { name: /^Apply .+ unlogged/ });
	const count = await blocks.count();
	// the LAST set's weight: nothing propagates from it, so the other sets differ and the chip is offered
	const offerOn = async (b: number, kgValue: string) => {
		const kg = blocks.nth(b).getByRole('spinbutton', { name: /weight in kilograms/ }).last();
		await kg.fill(kgValue);
		await kg.blur();
		await expect(blocks.nth(b).getByRole('button', { name: /^Apply .+ unlogged/ })).toBeVisible();
	};

	await offerOn(0, '101');
	await swipeOpen(page, blocks.first().locator('.swipe-content'));
	await blocks.first().getByRole('button', { name: 'Move down' }).click();
	await expect(blocks).toHaveCount(count);
	await expect(chip).toHaveCount(0);

	await offerOn(1, '102');
	const firstName = (await page.locator('.ex-name').first().textContent())!.trim();
	await swipeOpen(page, blocks.first().locator('.swipe-content'));
	await blocks.first().getByRole('button', { name: 'Delete' }).click();
	await answerConfirm(page, `Remove ${firstName}?`, 'Remove');
	await expect(blocks).toHaveCount(count - 1);
	await expect(chip).toHaveCount(0);
});

test('the rest timer starts even when logging out of the superset round order', async ({ page }) => {
	// Shoulder Core: lateral raise + face pull are a superset. Before build 12, completing
	// a set while the partner's same-round set was open suppressed the timer entirely, so
	// straight sets on one member never rested. Only the first may go straight on.
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);

	await page.getByRole('checkbox', { name: 'Set 1 of Cable Lateral Raise complete' }).click();
	await expect(page.locator('tr.row-done')).toHaveCount(1);
	await expect(page.locator('.rest-banner')).toHaveCount(0); // the app points at the face pull
	await page.getByRole('checkbox', { name: 'Set 2 of Cable Lateral Raise complete' }).click();
	await expect(page.locator('.rest-banner')).toBeVisible(); // ahead of the round: rests
});

test('a superset rests after each round, not between its exercises', async ({ page }) => {
	// Shoulder Core: lateral raise + face pull are a superset; the round's rest is the
	// face pull's 0:45, and the lateral raise's rest cells show "—"
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
	const block = (name: string) => page.locator('.ex-block').filter({ hasText: name });
	await expect(block('Cable Lateral Raise').getByRole('textbox', { name: /planned rest/ })).toHaveCount(0);
	await expect(block('Cable Face Pull').getByRole('textbox', { name: /planned rest/ })).toHaveCount(4);

	await page.getByRole('checkbox', { name: 'Set 1 of Cable Lateral Raise complete' }).click();
	await expect(page.locator('tr.row-done')).toHaveCount(1);
	await expect(page.locator('.rest-banner')).toHaveCount(0); // straight on to the face pull

	await page.getByRole('checkbox', { name: 'Set 1 of Cable Face Pull complete' }).click();
	await expect(page.locator('.rest-banner')).toBeVisible();
	await expect(page.locator('.rest-banner')).toContainText('00:45');
});

// "Body weight workout we should not be forced to add weight" (the user's Duo, 2026-12-22)
test('a custom bodyweight exercise asks for reps only — on the form, and in the workout', async ({ page }) => {
	await page.getByRole('button', { name: /Quick log a workout/ }).click();
	await expect(page).toHaveURL(/\/workout/);
	await page.getByRole('button', { name: /Add exercise/ }).click();
	await page.getByRole('button', { name: /Create custom exercise/ }).click();
	await expect(page).toHaveURL(/\/exercise\/new/);
	await page.getByPlaceholder('Exercise name').fill('Ring Dip');
	// Per-side on for a dumbbell, then Bodyweight after all: the switch goes, and with it its effect
	const perSide = page.getByRole('switch', { name: 'Per-side load' });
	await perSide.click();
	await expect(page.getByRole('radio', { name: /Weight × reps/ })).toBeVisible();
	await page.getByRole('button', { name: 'Bodyweight' }).click();
	await expect(page.getByRole('radio', { name: /Weight × reps/ })).toHaveCount(0);
	await expect(page.getByRole('radio', { name: /^Reps only/ })).toHaveAttribute('aria-checked', 'true');
	await expect(perSide).toHaveCount(0);
	// the Default rest is not cut off ("01:3(" on the user's phone)
	const rest = page.getByLabel('Default rest');
	expect(await rest.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth)).toBe(true);
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	const table = page.getByRole('table', { name: 'Ring Dip sets' });
	await expect(table).toBeVisible();
	await expect(table.getByRole('columnheader', { name: 'Reps' })).toBeVisible();
	await expect(table.getByRole('columnheader', { name: /kg/i })).toHaveCount(0);
	await expect(table.getByLabel(/weight in kilograms/)).toHaveCount(0);
	await table.getByRole('checkbox', { name: 'Set 1 of Ring Dip complete' }).click();
	await expect(table.getByRole('checkbox', { name: 'Set 1 of Ring Dip complete' })).toHaveAttribute('aria-checked', 'true');
});

// The old form's Per-side switch could save a Bodyweight exercise as weighted, and no
// screen edits one: dexie.ts v9 puts those right — but never one that has carried a kg.
test('upgrading repairs a bodyweight exercise saved as weighted, unless a weight was ever logged or planned', async ({ page }) => {
	await page.goto('/robots.txt'); // same origin, no app: nothing holds the database open
	const before = '2026-11-01T10:00:00.000Z';
	await page.evaluate(async (stamp) => {
		await new Promise<void>((res, rej) => {
			const d = indexedDB.deleteDatabase('buffy');
			d.onsuccess = () => res();
			d.onerror = () => rej(d.error);
		});
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy', 80); // Dexie's version 8
			r.onupgradeneeded = () => {
				const mk = (name: string, idx: string[]) => {
					const st = r.result.createObjectStore(name, { keyPath: 'id' });
					for (const i of idx) st.createIndex(i, i);
				};
				mk('exercises', ['name', 'equipment', 'trackingType', 'updatedAt']);
				mk('templates', ['name', 'updatedAt']);
				mk('sessions', ['startedAt', 'sourceTemplateId', 'endedAt', 'updatedAt']);
				mk('settings', []);
				mk('bodyweights', ['at']);
			};
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const ex = (id: string, equipment = 'bodyweight') => ({
			id, name: id, equipment, primaryMuscles: [], secondaryMuscles: [], trackingType: 'weight_reps', loadType: 'per_side', unilateral: true, updatedAt: stamp
		});
		const tx = db.transaction(['exercises', 'sessions', 'templates'], 'readwrite');
		for (const e of [ex('dip'), ex('pullup-logged'), ex('pullup-planned'), ex('pullup-live'), ex('curl', 'dumbbell')]) tx.objectStore('exercises').put(e);
		tx.objectStore('sessions').put({
			id: 's1', title: 'x', startedAt: stamp, endedAt: stamp, updatedAt: stamp,
			exercises: [
				{ exerciseId: 'dip', groupId: null, sets: [{ index: 0, reps: 10, completed: true, perSide: true }] },
				{ exerciseId: 'pullup-logged', groupId: null, sets: [{ index: 0, reps: 5, weight: 10, completed: true, perSide: true }] }
			]
		});
		tx.objectStore('templates').put({ id: 't1', name: 'x', updatedAt: stamp, exercises: [{ exerciseId: 'pullup-planned', plannedSets: [{ targetReps: 5, targetWeight: 5 }] }] });
		await new Promise<void>((res, rej) => {
			tx.oncomplete = () => res();
			tx.onerror = () => rej(tx.error);
		});
		db.close();
		// …and one weighted only in the workout in progress, which is not in the database yet
		localStorage.setItem('buffy:activeWorkout', JSON.stringify({
			session: { id: 'live', title: 'x', startedAt: stamp, exercises: [{ exerciseId: 'pullup-live', groupId: null, sets: [{ index: 0, reps: 5, weight: 10, completed: true, perSide: true }] }] }
		}));
	}, before);
	await page.goto('/picker?to=workout'); // opens the database: v8 → v9
	await expect(page.getByRole('button', { name: /pullup-logged/ })).toBeVisible();
	const rows = await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const all = await new Promise<{ id: string; loadType: string; unilateral?: boolean; updatedAt: string }[]>((res, rej) => {
			const q = db.transaction('exercises').objectStore('exercises').getAll();
			q.onsuccess = () => res(q.result);
			q.onerror = () => rej(q.error);
		});
		db.close();
		return Object.fromEntries(all.map((e) => [e.id, e]));
	});
	// the stamp stays: a device that has not pulled the weighted sessions yet must not
	// push its guess over one that has them
	expect(rows.dip).toMatchObject({ loadType: 'bodyweight', unilateral: false, updatedAt: before });
	for (const id of ['pullup-logged', 'pullup-planned', 'pullup-live', 'curl']) expect(rows[id], id).toMatchObject({ loadType: 'per_side', unilateral: true, updatedAt: before });
});

// "2000" metres and "12.5" km/h lost part of their last digit: those cells held 3.75.
test('cardio cells hold five digits, at the narrowest phone and the largest table text', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 700 });
	await freshHome(page);
	await page.getByRole('button', { name: /Quick log a workout/ }).click();
	for (const name of [/Rowing/, /Treadmill/]) {
		await page.getByRole('button', { name: /Add exercise/ }).click();
		await page.getByPlaceholder(/Search/).fill(name.source);
		await page.getByRole('button', { name }).last().click();
		await expect(page).toHaveURL(/\/workout$/);
	}
	await expect(page.getByLabel('Set 1 meters')).toBeVisible();
	await expect(page.getByLabel('Set 1 speed')).toBeVisible();
	for (const size of ['', '20px']) {
		const got = await page.evaluate((dt) => {
			if (dt) document.documentElement.style.setProperty('--dt-table', dt);
			const digits = (el: HTMLInputElement) => {
				const c = getComputedStyle(el);
				const probe = document.createElement('span');
				probe.style.cssText = `position:absolute;font:${c.font}`;
				probe.textContent = '0';
				document.body.appendChild(probe);
				const w = probe.getBoundingClientRect().width;
				probe.remove();
				return (el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight)) / w;
			};
			const body = document.querySelector('.screen-body')!;
			return {
				cells: ['time', 'meters', 'incline', 'speed'].map((n) => ({ n, digits: digits(document.querySelector<HTMLInputElement>(`input[aria-label="Set 1 ${n}"]`)!) })),
				tables: [...document.querySelectorAll('.settable.editable')].map((t) => t.scrollWidth - t.parentElement!.clientWidth),
				sideways: body.scrollWidth - body.clientWidth
			};
		}, size);
		for (const c of got.cells) expect(c.digits, `${c.n} at ${size || 'the default size'}`).toBeGreaterThanOrEqual(5);
		for (const over of got.tables) expect(over).toBeLessThanOrEqual(0);
		expect(got.sideways).toBe(0);
	}
});
