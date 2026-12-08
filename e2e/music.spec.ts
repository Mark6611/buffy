import { test, expect } from '@playwright/test';
import { freshHome, settled } from './fresh';

// Settings → Music: one Spotify link, opened by "Play on Spotify" on the workout screen.
// Buffy never talks to Spotify — the button is a link iOS opens in the Spotify app — so
// these tests stop at the link itself and never follow it.

test.beforeEach(({ page }) => freshHome(page));

const ID = '37i9dQZF1DX76Wlfdnj7AP';
const PLAYLIST = `https://open.spotify.com/playlist/${ID}`;

async function openSettings(page: import('@playwright/test').Page) {
	await page.goto('/settings');
	await expect(page.getByRole('heading', { name: 'Music' })).toBeVisible();
	return page.getByRole('textbox', { name: 'Spotify playlist' });
}

/** The link as stored — a reload or navigation must not race the save to IndexedDB. */
async function stored(page: import('@playwright/test').Page): Promise<string | null> {
	return page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const row = await new Promise<{ spotifyUrl?: string } | undefined>((res, rej) => {
			const get = db.transaction('settings').objectStore('settings').get('singleton');
			get.onsuccess = () => res(get.result);
			get.onerror = () => rej(get.error);
		});
		db.close();
		return row?.spotifyUrl ?? null;
	});
}

async function startShoulderCore(page: import('@playwright/test').Page) {
	await page.goto('/');
	await page.getByRole('button', { name: /Shoulder Core/ }).first().click();
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout/);
	await settled(page);
}

test('no link set: the workout screen shows no music row', async ({ page }) => {
	await startShoulderCore(page);
	await expect(page.getByRole('link', { name: /Play on Spotify/ })).toHaveCount(0);
});

test('a pasted Spotify link is tidied, kept, and opens from the workout screen', async ({ page }) => {
	const field = await openSettings(page);
	// what Share → Copy link gives, tracking query and all
	await field.fill(`${PLAYLIST}?si=a1b2c3d4e5f6`);
	await field.press('Enter');
	await expect(field).toHaveValue(PLAYLIST);
	await expect(page.getByText('opens this playlist')).toBeVisible();
	await expect.poll(() => stored(page)).toBe(PLAYLIST);
	// kept across a reload
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Spotify playlist' })).toHaveValue(PLAYLIST);

	await startShoulderCore(page);
	const play = page.getByRole('link', { name: 'Play on Spotify' });
	await expect(play).toBeVisible();
	await expect(play).toHaveAttribute('href', PLAYLIST);
	// a new window: in the app, Capacitor hands it to iOS and the workout stays where it is
	await expect(play).toHaveAttribute('target', '_blank');
	await expect(play).toHaveAttribute('rel', /noopener/);
});

test('anything else is refused with a way to get it right, and Remove takes the button away', async ({ page }) => {
	const field = await openSettings(page);
	await field.fill('https://example.com/playlist/abc');
	await field.press('Enter');
	await expect(page.getByRole('alert')).toContainText('isn’t a Spotify link');
	await expect(field).toHaveAttribute('aria-invalid', 'true');
	// nothing was saved
	expect(await stored(page)).toBeNull();
	await page.reload();
	await expect(page.getByRole('textbox', { name: 'Spotify playlist' })).toHaveValue('');

	const again = page.getByRole('textbox', { name: 'Spotify playlist' });
	await again.fill(`spotify:album:${ID}`);
	await again.press('Enter');
	await expect(again).toHaveValue(`https://open.spotify.com/album/${ID}`);
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect.poll(() => stored(page)).toBe(`https://open.spotify.com/album/${ID}`);
	await page.getByRole('button', { name: 'Remove', exact: true }).click();
	await expect(again).toHaveValue('');
	// the button took itself away: focus went to the card, not to the top of the page
	expect(await page.evaluate(() => document.activeElement?.classList.contains('music-card'))).toBe(true);
	await expect(page.getByRole('status').filter({ hasText: 'Spotify link removed.' })).toHaveCount(1);
	await expect.poll(() => stored(page)).toBeNull();

	await startShoulderCore(page);
	await expect(page.getByRole('link', { name: /Play on Spotify/ })).toHaveCount(0);
});

test('a link that is not Spotify’s never becomes the button, even from a backup', async ({ page }) => {
	// a hand-edited backup can put anything in the setting; the workout screen reads it
	// back through the same check before it will open it
	await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		await new Promise<void>((res, rej) => {
			const tx = db.transaction('settings', 'readwrite');
			const st = tx.objectStore('settings');
			const get = st.get('singleton');
			get.onsuccess = () => st.put({ ...get.result, id: 'singleton', spotifyUrl: 'https://evil.example/x' });
			tx.oncomplete = () => res();
			tx.onerror = () => rej(tx.error);
		});
		db.close();
	});
	await page.reload();
	await startShoulderCore(page);
	await expect(page.getByRole('link', { name: /Play on Spotify/ })).toHaveCount(0);
});
