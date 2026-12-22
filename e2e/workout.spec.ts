import { test, expect } from '@playwright/test';
import { answerConfirm, freshHome, settled } from './fresh';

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
