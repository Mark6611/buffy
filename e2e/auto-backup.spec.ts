import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { freshHome, settled } from './fresh';
import { patientHome, Phone } from './phone';

// The automatic backup, from a change on the screen to a file in Documents and back, on the
// pretend phone. Which files are kept, and when one is made, is backupFiles.test.ts's and
// autoBackup.test.ts's.

test.use({ serviceWorkers: 'block' });

const FULL = readFileSync('e2e/fixtures/backup-build32.json', 'utf8');
const HEALTH_ON = JSON.stringify({ ...JSON.parse(FULL), settings: { ...JSON.parse(FULL).settings, writeToHealth: true } });
const p2 = (n: number) => String(n).padStart(2, '0');
function dayName(ago: number, workouts: number) {
	const d = new Date();
	d.setDate(d.getDate() - ago);
	return `buffy-auto-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${workouts}-workouts.json`;
}
/** Out of sight, or back. */
const setHidden = (page: Page, hidden: boolean) =>
	page.evaluate((h) => {
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
		document.dispatchEvent(new Event('visibilitychange'));
	}, hidden);
const offer = (page: Page) => page.locator('[data-backup-offer]');
const status = (page: Page) => page.locator('[data-backup-status]');

async function phoneWith(page: Page, files: Record<string, string> = {}): Promise<Phone> {
	const phone = new Phone();
	for (const [name, text] of Object.entries(files)) phone.files.set(`DOCUMENTS/${name}`, text);
	await phone.plugIn(page);
	return phone;
}

test('a change in Settings is in a backup a few seconds later, written aside and moved in', async ({ page }) => {
	const phone = await phoneWith(page);
	await freshHome(page);
	await expect.poll(() => phone.documents()).toEqual([dayName(0, 0)]); // the first opening of the day
	await page.goto('/settings');
	await page.getByRole('switch', { name: /RPE/ }).click();
	await expect.poll(() => JSON.parse(phone.files.get(`DOCUMENTS/${dayName(0, 0)}`)!).settings.trackRpe, { timeout: 10_000 }).toBe(true);
	expect(phone.fileLog.slice(-2)).toEqual(['writeFile CACHE/buffy-writing.tmp', `rename CACHE/buffy-writing.tmp DOCUMENTS/${dayName(0, 0)}`]);
	expect(phone.documents()).toEqual([dayName(0, 0)]);
	await expect(page.getByRole('link', { name: /Backup & restore/ })).toContainText('Backed up on this phone today');
});

test('a change just before the app is left does not wait', async ({ page }) => {
	const phone = await phoneWith(page);
	await freshHome(page);
	await expect.poll(() => phone.documents()).toEqual([dayName(0, 0)]);
	await page.goto('/settings');
	await page.getByRole('switch', { name: /RPE/ }).click();
	await expect(page.getByRole('switch', { name: /RPE/ })).toBeChecked();
	await setHidden(page, true);
	await expect.poll(() => JSON.parse(phone.files.get(`DOCUMENTS/${dayName(0, 0)}`)!).settings.trackRpe, { timeout: 2000 }).toBe(true);
});

test('a failed backup is said on Trends, Settings and Backup, and goes away with the next good one', async ({ page }) => {
	const phone = await phoneWith(page, { [dayName(1, 3)]: FULL });
	phone.filesFail = { method: 'writeFile', message: 'No space left on device' };
	await freshHome(page);
	await page.goto('/trends/backup');
	await page.getByRole('button', { name: 'Merge', exact: true }).click(); // a full log, so there is something to write
	await page.locator('input[type="file"]').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(FULL) });
	await expect(status(page)).toHaveText('Automatic backup failed. Last copy: yesterday', { timeout: 10_000 });
	for (const at of ['/trends', '/settings']) {
		await page.goto(at);
		await expect(page.getByText('Automatic backup failed. Last copy: yesterday')).toBeVisible();
	}
	// yesterday's file deleted in the Files app: then there is no last copy to speak of
	phone.files.delete(`DOCUMENTS/${dayName(1, 3)}`);
	await setHidden(page, true);
	await setHidden(page, false);
	await expect(page.getByText('Automatic backup failed. There is no copy yet')).toBeVisible();
	phone.filesFail = null;
	await setHidden(page, true);
	await setHidden(page, false);
	await expect(page.getByText('Backed up on this phone today')).toBeVisible();
	expect(phone.documents()).toEqual([dayName(0, 3)]);
});

test('an empty log is offered the backup on the phone, and it brings everything back', async ({ page }) => {
	const phone = await phoneWith(page, { 'buffy-auto-backup.json': HEALTH_ON }); // the single file of build 32
	await patientHome(page);
	await freshHome(page);
	await expect(offer(page)).toContainText('Your log is empty');
	await expect(offer(page)).toContainText('A backup with 3 workouts from today is on this phone.');
	expect(phone.documents()).toEqual([dayName(0, 3)]); // renamed, and not written over by the empty log
	await offer(page).getByRole('button', { name: 'See backups' }).click();
	await page.getByRole('button', { name: 'Restore 3 workouts from today' }).click();

	// nothing here to merge with or to export first: straight to the last question
	const sheet = page.getByRole('dialog', { name: 'Replace all data?' });
	await expect(sheet).toContainText('3 workouts from today');
	await expect(sheet.getByRole('checkbox')).not.toBeChecked();
	await expect(sheet).not.toContainText('automatic backup');
	await sheet.getByRole('button', { name: 'Replace', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText(
		'Replaced. Loaded 3 workouts, 3 templates and 2 body-weight entries. iCloud sync and the Apple Health switches are this phone’s own: check them in Settings.'
	);
	await expect(page.getByRole('status')).toBeFocused();
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Open Pull Day', exact: true })).toBeVisible();
	await expect(offer(page)).toHaveCount(0);
});

/** In how many frames was Start on screen, and the offer not? */
const countLateFrames = (page: Page) =>
	page.addInitScript(() => {
		const w = window as unknown as { __late: number };
		w.__late = 0;
		const look = () => {
			if (document.querySelector('.tpl-start') && !document.querySelector('[data-backup-offer]')) w.__late++;
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});

test('files too slow for the first visit: the offer is there from the first frame of the next', async ({ page }) => {
	const phone = await phoneWith(page, { [dayName(1, 214)]: FULL });
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	phone.beforeList = () => held;
	await countLateFrames(page);
	await freshHome(page);
	await expect(offer(page)).toHaveCount(0);
	// back again while it is still held up, and then it comes: Start stays where it is
	await page.getByRole('button', { name: 'Settings' }).first().click();
	await expect(page).toHaveURL(/settings/);
	await page.goBack();
	await expect(page.getByRole('button', { name: 'Open Shoulder Core', exact: true })).toBeVisible();
	release();
	await expect.poll(() => page.evaluate(() => localStorage.getItem('buffy:autoBackupDay'))).not.toBeNull();
	await page.waitForTimeout(400); // longer than Home would wait for it
	await expect(offer(page)).toHaveCount(0);
	await page.getByRole('button', { name: 'Settings' }).first().click();
	await expect(page.getByRole('link', { name: /Backup & restore/ })).toContainText('Backed up on this phone yesterday', { timeout: 10_000 });
	await page.evaluate(() => void ((window as unknown as { __late: number }).__late = 0));
	await page.goBack();
	await expect(offer(page)).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { __late: number }).__late)).toBe(0);
});

test('on the narrowest phone at the largest text, the offer and the list stay inside the screen', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 568 });
	const phone = await phoneWith(page, { [dayName(1, 214)]: FULL, [dayName(2, 213)]: FULL });
	await patientHome(page);
	await freshHome(page);
	const larger = () => page.addStyleTag({ content: ':root { --dt-base: 26px !important; }' });
	await larger();
	const card = (await offer(page).boundingBox())!;
	for (const name of ['See backups', 'Not now']) {
		const b = (await offer(page).getByRole('button', { name }).boundingBox())!;
		expect(b.x, name).toBeGreaterThanOrEqual(card.x);
		expect(b.x + b.width, name).toBeLessThanOrEqual(card.x + card.width);
	}
	await page.goto('/trends/backup');
	await larger();
	await expect(page.getByRole('button', { name: /^Restore \d+ workouts/ })).toHaveCount(2);
	const tooWide = (what: string) => page.locator(what).evaluate((el) => el.scrollWidth - el.clientWidth);
	expect(await tooWide('.screen-body')).toBeLessThanOrEqual(1);

	// the sheet, with the longest thing its button ever says
	phone.shareCancelled = true;
	await page.getByRole('button', { name: 'Restore 214 workouts from yesterday' }).click();
	const sheet = page.getByRole('dialog', { name: 'Replace all data?' });
	await sheet.locator('label').click();
	await sheet.getByRole('button', { name: 'Replace', exact: true }).click();
	await expect(sheet.getByRole('button', { name: 'Replace now' })).toBeVisible();
	expect(await tooWide('.sheet')).toBeLessThanOrEqual(1);
	// it is taller than this screen: both ends of it have to be within reach
	await sheet.getByText('Replace all data?').scrollIntoViewIfNeeded();
	await expect(sheet.getByText('Replace all data?')).toBeInViewport({ ratio: 0.9 });
	await sheet.getByRole('button', { name: 'Replace now' }).scrollIntoViewIfNeeded();
	await expect(sheet.getByRole('button', { name: 'Replace now' })).toBeInViewport({ ratio: 0.9 });
});

test('a tap on Restore before the screen has looked at the log waits for the look', async ({ page }) => {
	const phone = await phoneWith(page, { [dayName(1, 3)]: FULL });
	await freshHome(page);
	// the layout's listing brings the buttons; the screen's own, a part of its look, is slow
	phone.beforeList = (nth) => (nth > 1 ? new Promise((resolve) => setTimeout(resolve, 1500)) : undefined);
	await page.goto('/trends/backup');
	await page.getByRole('button', { name: 'Restore 3 workouts from yesterday' }).click();
	await expect(page.getByRole('dialog', { name: 'Replace all data?' })).toBeVisible();
});

test('with a workout running, Merge can be used and Replace cannot', async ({ page }) => {
	await phoneWith(page, { [dayName(1, 3)]: FULL });
	await freshHome(page);
	await page.locator('.tpl-start').first().click();
	await expect(page).toHaveURL(/workout/);
	// (one without exercises is not brought back when the page is loaded again)
	await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('buffy:activeWorkout') ?? 'null')?.session.exercises.length)).toBeGreaterThan(0);
	await page.goto('/trends/backup');
	await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled();
	await expect(page.getByRole('button', { name: 'Replace', exact: true })).toBeDisabled();
	await page.getByRole('button', { name: 'Restore 3 workouts from yesterday' }).click();
	const ask = page.getByRole('dialog', { name: 'Restore 3 workouts from yesterday?' });
	await expect(ask.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled();
	await expect(ask.getByRole('button', { name: 'Replace…' })).toBeDisabled();
});

test('a file that cannot be used says so where it can be seen, below a week of backups', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 664 });
	await phoneWith(page, Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((ago) => [dayName(ago, 20 - ago), FULL])));
	await freshHome(page);
	await page.goto('/trends/backup');
	await expect(page.getByRole('button', { name: /^Restore \d+ workouts/ })).toHaveCount(7);
	for (const button of ['Merge', 'Replace']) {
		await page.getByRole('button', { name: button, exact: true }).click();
		await page.locator('input[type="file"]').setInputFiles({ name: 'photo.json', mimeType: 'application/json', buffer: Buffer.from('not a backup') });
		await expect(page.getByRole('status')).toHaveText('That file isn’t valid JSON.');
		await expect(page.getByRole('status')).toBeInViewport();
	}
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Backup exported.');
	await expect(page.getByRole('status')).toBeInViewport();
});

test('the offer is there with the templates, not after them, and "Not now" is remembered', async ({ page }) => {
	const phone = await phoneWith(page, { [dayName(1, 214)]: FULL });
	phone.listDelayMs = 120;
	await patientHome(page);
	await countLateFrames(page);
	await freshHome(page);
	await expect(offer(page)).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { __late: number }).__late)).toBe(0);
	// back from another screen it is painted at once
	await page.getByRole('button', { name: 'Settings' }).first().click();
	await expect(page).toHaveURL(/settings/);
	await page.goBack();
	await expect(offer(page)).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { __late: number }).__late)).toBe(0);

	await offer(page).getByRole('button', { name: 'Not now' }).click();
	await expect(offer(page)).toHaveCount(0);
	await expect(page.getByRole('status')).toContainText('Your backups are in Settings');
	await page.reload();
	await expect(page.getByRole('button', { name: 'Open Shoulder Core', exact: true })).toBeVisible();
	await expect(offer(page)).toHaveCount(0);
});

test('onto a log with something in it, Merge or Replace is asked; the safety copy survives a closed share sheet', async ({ page }) => {
	const phone = await phoneWith(page, { [dayName(2, 3)]: FULL });
	await freshHome(page);
	await page.goto('/trends/backup');
	await page.getByRole('button', { name: 'Merge', exact: true }).click();
	const mine = { ...JSON.parse(FULL), templates: [], sessions: [{ ...JSON.parse(FULL).sessions[0], id: 'mine' }], bodyweights: [] };
	await page.locator('input[type="file"]').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(mine)) });
	await expect(page.getByRole('status')).toContainText('added 1 workout');

	const restore = page.getByRole('button', { name: 'Restore 3 workouts from 2 days ago' });
	await restore.click();
	const ask = page.getByRole('dialog', { name: 'Restore 3 workouts from 2 days ago?' });
	await ask.getByRole('button', { name: 'Merge', exact: true }).click();
	await expect(page.getByRole('status')).toContainText('Merged: added 3 workouts');
	await expect(ask).toHaveCount(0);

	phone.shareCancelled = true;
	await restore.click();
	await ask.getByRole('button', { name: 'Replace…' }).click();
	const sheet = page.getByRole('dialog', { name: 'Replace all data?' });
	await settled(page);
	await expect(sheet.getByRole('checkbox')).toBeChecked();
	await expect(sheet).toContainText("it can't be undone. Today's automatic backup is then made again from the restored data.");
	await sheet.getByRole('button', { name: 'Replace', exact: true }).click();
	await expect(sheet.getByRole('status')).toHaveText('Nothing was replaced yet. A copy of your current data is in Files, in the Buffy folder.');
	const exports = () => phone.documents().filter((n) => n.startsWith('buffy-backup-'));
	expect(exports()).toHaveLength(1);
	expect(JSON.parse(phone.files.get(`DOCUMENTS/${exports()[0]}`)!).sessions).toHaveLength(4);
	await sheet.getByRole('button', { name: 'Replace now' }).click();
	await expect(page.getByRole('status')).toContainText('Replaced. Loaded 3 workouts');
	expect(exports()).toHaveLength(1);
});

test('a backup that has gone since the list was drawn says so and leaves the list right', async ({ page }) => {
	const phone = await phoneWith(page, { [dayName(1, 3)]: FULL });
	await freshHome(page);
	await page.goto('/trends/backup');
	const restore = page.getByRole('button', { name: 'Restore 3 workouts from yesterday' });
	await expect(restore).toBeVisible();
	phone.beforeRead = () => void phone.files.delete(`DOCUMENTS/${dayName(1, 3)}`);
	await restore.click();
	await expect(page.getByRole('status')).toHaveText('That backup is no longer there. The list is up to date now.');
	await expect(restore).toHaveCount(0);
});
