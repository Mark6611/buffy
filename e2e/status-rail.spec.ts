import { test, expect, type Page } from '@playwright/test';
import { DUO_INSETS, asDuo, freshHome, settled, withInsets } from './fresh';

// The iPhone Duo's status column as a home for the app's sections ($lib/statusRail,
// StatusRail.svelte): Workouts, Trends, History and Settings as a glass pill in the
// 84pt right inset. The geometry (inside the column, clear of the clock, the stress
// poses, the live swaps) is pinned by scripts/verify-duo-layout.mjs at ship time; this
// is the behaviour, in CI.

// a worker-served stylesheet would skip the inset rewrite (withInsets)
test.use({ serviceWorkers: 'block' });

const rail = (page: Page) => page.getByRole('navigation', { name: 'Sections' });

async function onTheDuo(page: Page) {
	await page.setViewportSize({ width: 466, height: 678 }); // the folded Duo, measured
	await asDuo(page);
	await withInsets(page, DUO_INSETS);
	await freshHome(page);
	await settled(page);
}

test('on the Duo the sections move into the status column, and each goes where it says', async ({ page }) => {
	await onTheDuo(page);
	const nav = rail(page);
	await expect(nav).toBeVisible();
	await expect(nav.getByRole('link')).toHaveText(['', '', '', '']); // icon only…
	const names = await nav.getByRole('link').evaluateAll((as) => as.map((a) => a.getAttribute('aria-label')));
	expect(names).toEqual(['Workouts', 'Trends', 'History', 'Settings']); // …named for VoiceOver
	// Home drops the header icons the rail replaces, and nothing else
	for (const n of ['Trends', 'History', 'Settings'])
		await expect(page.locator('.screen-body').getByRole('button', { name: n, exact: true })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /Quick log a workout/ })).toBeVisible();
	await expect(nav.getByRole('link', { name: 'Workouts' })).toHaveAttribute('aria-current', 'page');

	for (const [name, path] of [
		['Trends', /\/trends$/],
		['History', /\/history$/],
		['Settings', /\/settings$/],
		['Workouts', /\/$/]
	] as const) {
		await nav.getByRole('link', { name }).click();
		await expect(page).toHaveURL(path);
		await expect(nav.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
		await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
	}
	// Back retraces the hops: each is a normal history entry
	await page.goBack();
	await expect(page).toHaveURL(/\/settings$/);
});

test('it steps aside in the live workout and comes back on Minimize', async ({ page }) => {
	await onTheDuo(page);
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await expect(page).toHaveURL(/\/template\//);
	await expect(rail(page)).toBeVisible(); // template detail is Workouts
	await expect(rail(page).getByRole('link', { name: 'Workouts' })).toHaveAttribute('aria-current', 'page');
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	await expect(rail(page)).toHaveCount(0);
	await page.getByRole('button', { name: /Minimize workout/ }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(rail(page)).toBeVisible();
});

test('a section opens at its top, like a fresh tab', async ({ page }) => {
	await onTheDuo(page);
	const body = page.locator('.screen-body').first();
	await body.evaluate((el) => (el.scrollTop = 300));
	expect(await body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0); // really scrolled
	await rail(page).getByRole('link', { name: 'Trends' }).click();
	await expect(page).toHaveURL(/\/trends$/);
	await rail(page).getByRole('link', { name: 'Workouts' }).click();
	await expect(page).toHaveURL(/\/$/);
	await expect(page.getByRole('button', { name: /Quick log a workout/ })).toBeVisible();
	await settled(page);
	expect(await page.locator('.screen-body').first().evaluate((el) => el.scrollTop)).toBe(0);
});

test('with a keyboard up the rail stays behind it', async ({ page }) => {
	await onTheDuo(page);
	await rail(page).getByRole('link', { name: 'Settings' }).click();
	await expect(rail(page)).toBeVisible();
	// a field in focus is the keyboard (on the Duo the visual viewport says nothing)
	const field = page.getByLabel('Default rest, minutes and seconds');
	await field.focus();
	await expect(rail(page)).toBeHidden();
	await field.blur();
	await expect(rail(page)).toBeVisible();
	// a switch in focus is not: no keyboard there
	await page.getByRole('switch').first().focus();
	await expect(rail(page)).toBeVisible();
	// and the visual viewport's own signal still works where it fires (+layout.svelte)
	await page.evaluate(() => document.documentElement.setAttribute('data-kb', ''));
	await expect(rail(page)).toBeHidden();
	await page.evaluate(() => document.documentElement.removeAttribute('data-kb'));
	await expect(rail(page)).toBeVisible();
});

test('no rail where the status column is not on the right', async ({ page }) => {
	await asDuo(page);
	await withInsets(page, { top: 82, right: 0, bottom: 34, left: 0 }); // status area on top
	await freshHome(page);
	await expect(rail(page)).toHaveCount(0);
	for (const n of ['Trends', 'History', 'Settings'])
		await expect(page.locator('.screen-body').getByRole('button', { name: n, exact: true })).toBeVisible();
});

test('Privacy is a screen: it scrolls, and Back leaves it', async ({ page }) => {
	// on every phone — it used to be a bare page that could neither scroll nor be left
	await freshHome(page);
	await page.goto('/settings');
	await page.getByRole('link', { name: /Privacy/ }).click();
	await expect(page).toHaveURL(/\/privacy$/);
	await expect(page.getByRole('heading', { name: 'Buffy — Privacy Policy' })).toBeVisible();
	const body = page.locator('.screen-body');
	const scrolled = await body.evaluate((el) => {
		el.scrollTop = 200;
		return { can: el.scrollHeight > el.clientHeight, top: el.scrollTop };
	});
	expect(scrolled.can).toBe(true);
	expect(scrolled.top).toBeGreaterThan(0);
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(page).toHaveURL(/\/settings$/);
});
