import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { freshHome, settled } from './fresh';

// A backup is only worth something if it comes back. Each file here is made by hand, in
// the shape Buffy wrote at that version (checked against its types.ts): it is restored through the real screen onto real
// IndexedDB, in both engines, and what is on the phone afterwards is compared with it.
//    4: 1 July 2026, when exercises and workouts had no change date
//   14: July 2026, before body weight, RPE and the rower, with the made-up history of then
//   23: 1.5, the one on the App Store, before gyms and warm-ups
//   32: 1.7

interface Rec {
	id: string;
	updatedAt?: string;
	[k: string]: unknown;
}
interface Data {
	exercises: Rec[];
	templates: Rec[];
	sessions: Rec[];
	bodyweights?: Rec[];
	settings?: Record<string, unknown>;
}
const fixture = (build: number): Data => JSON.parse(readFileSync(`e2e/fixtures/backup-build${build}.json`, 'utf8'));
const TABLES = ['exercises', 'templates', 'sessions', 'bodyweights', 'settings'] as const;

/** Everything in the database, deleted records too, each table in id order. */
const stored = (page: Page) =>
	page.evaluate(async (tables) => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const out: Record<string, { id: string }[]> = {};
		for (const t of tables) {
			out[t] = await new Promise((res, rej) => {
				const q = db.transaction(t).objectStore(t).getAll();
				q.onsuccess = () => res(q.result);
				q.onerror = () => rej(q.error);
			});
		}
		db.close();
		return out;
	}, TABLES as unknown as string[]) as Promise<Record<(typeof TABLES)[number], Rec[]>>;

const byId = (rows: Rec[]) => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
const asFile = (data: unknown, name = 'backup.json') => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });

async function openBackup(page: Page) {
	await page.goto('/trends/backup');
	await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeVisible();
	await settled(page);
}
async function pick(page: Page, mode: 'Merge' | 'Replace', data: unknown) {
	await page.getByRole('button', { name: mode, exact: true }).click();
	await page.locator('input[type="file"]').setInputFiles(asFile(data));
}
/** Replace without the safety export: the download is backup.spec.ts's. */
async function replaceWith(page: Page, data: unknown) {
	await expect(page.getByRole('dialog')).toHaveCount(0); // the last one may still be sliding out
	await pick(page, 'Replace', data);
	const sheet = page.getByRole('dialog');
	const first = sheet.getByRole('checkbox');
	await expect(sheet).toBeVisible();
	if (await first.isChecked()) await sheet.locator('label').click();
	await sheet.getByRole('button', { name: 'Replace', exact: true }).click();
}
const message = (page: Page) => page.getByRole('status');
async function exported(page: Page): Promise<Data> {
	const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export', exact: true }).click()]);
	return JSON.parse(readFileSync((await download.path())!, 'utf8'));
}
/** The order of My Templates on Home. */
const homeOrder = (page: Page) => page.getByRole('button', { name: /^Open / }).evaluateAll((els) => els.map((el) => el.textContent!.trim().slice(5)));

for (const build of [4, 14, 23, 32]) {
	test(`Replace brings back all of a build ${build} backup, and exporting it again gives the same`, async ({ page }) => {
		const file = fixture(build);
		await freshHome(page);
		await openBackup(page);
		await replaceWith(page, file);
		await expect(message(page)).toContainText('Replaced');

		const now = await stored(page);
		for (const t of ['exercises', 'templates', 'sessions'] as const) {
			for (const rec of file[t]) {
				const back = now[t].find((r) => r.id === rec.id)!;
				expect(back).toMatchObject(rec);
				// nothing invented either, but the change date an old file could not have
				expect(Object.keys(back).sort()).toEqual(Object.keys({ updatedAt: '', ...rec }).sort());
			}
			// and nothing else, but exercises Buffy comes with that the file did not know
			const others = now[t].filter((r) => !file[t].some((rec) => rec.id === r.id));
			if (t === 'exercises') expect(others.map((r) => r.id)).toContain(build < 15 ? 'rower' : 'chest-press');
			else expect(others).toEqual([]);
			for (const rec of now[t]) expect(Date.parse(rec.updatedAt!)).toBeLessThan(Date.parse('2026-12-23T00:00:00Z')); // its own date, not today's
		}
		expect(now.bodyweights).toEqual(byId(file.bodyweights ?? []));
		expect(now.settings[0]).toMatchObject(file.settings!);

		const again = await exported(page);
		for (const t of ['exercises', 'templates', 'sessions'] as const) expect(byId(again[t])).toEqual(now[t]);
		expect(again.settings).toMatchObject(file.settings!);

		await page.goto('/');
		await expect(page.getByRole('button', { name: 'Open Legs', exact: true })).toBeVisible();
		expect(await homeOrder(page)).toEqual([...file.templates].sort((a, b) => (a.updatedAt! < b.updatedAt! ? 1 : -1)).map((t) => t.name));
	});

	test(`Merge onto a new install brings back a build ${build} backup, edited starter templates too`, async ({ page }) => {
		const file = fixture(build);
		await freshHome(page); // the starters are there: Legs among them, as Buffy came with it
		await openBackup(page);
		await pick(page, 'Merge', file);
		await expect(message(page)).toContainText('Merged');
		const now = await stored(page);
		for (const t of ['templates', 'sessions'] as const) {
			for (const rec of file[t]) expect(now[t].find((r) => r.id === rec.id)).toMatchObject(rec);
		}
		expect(now.bodyweights).toEqual(byId(file.bodyweights ?? []));
		expect(now.templates.map((t) => t.id)).toEqual(expect.arrayContaining(['chest-tricep', 'back-bicep', 'shoulder-core'])); // nothing taken away
		await page.goto('/');
		await expect(page.getByRole('button', { name: 'Open Legs', exact: true })).toBeVisible();
		expect((await homeOrder(page)).slice(0, 3)).toEqual([...file.templates].sort((a, b) => (a.updatedAt! < b.updatedAt! ? 1 : -1)).map((t) => t.name));
	});
}

/** From now on, this many writes to workouts go through and the next one fails. */
const failWorkoutWritesAfter = (page: Page, ok: number) =>
	page.evaluate((left) => {
		const put = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
			if (this.name === 'sessions' && left-- <= 0) throw new DOMException('The disk is full', 'QuotaExceededError');
			return put.apply(this, args);
		};
	}, ok);

for (const mode of ['Replace', 'Merge'] as const) {
	test(`${mode}: a failure half-way leaves everything as it was`, async ({ page }) => {
		await freshHome(page);
		await openBackup(page);
		await replaceWith(page, fixture(23)); // something to lose
		await expect(message(page)).toContainText('Replaced');
		const before = await stored(page);

		await failWorkoutWritesAfter(page, 1);
		const other = fixture(32);
		for (const s of other.sessions) s.id = `new-${s.id}`;
		if (mode === 'Replace') {
			await replaceWith(page, other);
			await expect(page.getByRole('dialog')).toContainText('The restore failed. Nothing was replaced.');
		} else {
			await pick(page, 'Merge', other);
			await expect(message(page)).toContainText('The merge failed. Nothing was changed.');
		}
		expect(await stored(page)).toEqual(before);
	});
}

test('Buffy closed half-way through a Replace opens with everything as it was', async ({ page }) => {
	await freshHome(page);
	await openBackup(page);
	await replaceWith(page, fixture(23));
	await expect(message(page)).toContainText('Replaced');
	const before = await stored(page);
	// after the second workout is written, the transaction is kept busy: it cannot finish
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put;
		let n = 0;
		IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
			const request = put.apply(this, args);
			if (this.name === 'sessions' && ++n === 2) {
				const spin = () => void (this.get('none').onsuccess = spin);
				spin();
				console.log('half-way');
			}
			return request;
		};
	});
	const halfWay = page.waitForEvent('console', (m) => m.text() === 'half-way');
	const other = fixture(32);
	for (const s of other.sessions) s.id = `new-${s.id}`;
	await replaceWith(page, other);
	await halfWay;
	await page.reload();
	expect(await stored(page)).toEqual(before);
});

test('Replace leaves nothing of what was there, and on a phone that has synced it is dated now', async ({ page }) => {
	const file = fixture(32);
	await freshHome(page);
	await openBackup(page);
	const mine = { ...file, sessions: [...file.sessions, { ...file.sessions[0], id: 'mine' }], bodyweights: [...file.bodyweights!, { ...file.bodyweights![0], id: 'mine' }] };
	await pick(page, 'Merge', mine);
	await expect(message(page)).toContainText('added 4 workouts');
	const from = Date.now();
	await page.evaluate(() => localStorage.setItem('buffy:lastCloudSync', new Date().toISOString()));
	await replaceWith(page, file);
	await expect(message(page)).toContainText('Replaced. Loaded 3 workouts');
	const now = await stored(page);
	expect(now.sessions.map((r) => r.id)).toEqual(byId(file.sessions).map((r) => r.id));
	expect(now.bodyweights).toEqual(byId(file.bodyweights!));
	// or iCloud's copies, which are newer than the file's, would undo it
	for (const t of ['exercises', 'templates', 'sessions'] as const) for (const rec of now[t]) expect(Date.parse(rec.updatedAt!)).toBeGreaterThanOrEqual(from);
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Open Legs', exact: true })).toBeVisible();
	expect(await homeOrder(page)).toEqual([...file.templates].sort((a, b) => (a.updatedAt! < b.updatedAt! ? 1 : -1)).map((t) => t.name));
});

test('a workout deleted here stays deleted when an old backup is merged, and the message says so', async ({ page }) => {
	await freshHome(page);
	await openBackup(page);
	await pick(page, 'Merge', fixture(32));
	await expect(message(page)).toHaveText(
		'Merged: added 3 workouts, 2 templates, 1 exercise and 2 body-weight entries; updated 1 template. Settings only come back with Replace.'
	);
	await page.goto('/history/s-2');
	await page.getByRole('button', { name: 'Delete', exact: true }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page).toHaveURL(/\/history$/);
	await openBackup(page);
	await pick(page, 'Merge', fixture(32));
	await expect(message(page)).toHaveText('Merged. Nothing in that file was new. Left out 1 workout you deleted here. What was left out and your settings only come back with Replace.');
});
