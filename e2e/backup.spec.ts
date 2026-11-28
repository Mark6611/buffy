import { test, expect } from '@playwright/test';
import { freshHome } from './fresh';

test('a browser safety download pauses replacement until the backup is confirmed saved', async ({ page }, testInfo) => {
	await freshHome(page);
	await page.goto('/trends/backup');
	await page.getByRole('button', { name: 'Replace', exact: true }).click();
	await page.locator('input[type="file"]').setInputFiles({
		name: 'empty-backup.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify({ app: 'buffy', version: 1, exportedAt: new Date().toISOString(), exercises: [], templates: [], sessions: [] }))
	});
	const dialog = page.getByRole('dialog');
	await expect(dialog).toBeVisible();
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		dialog.getByRole('button', { name: 'Replace', exact: true }).click()
	]);
	await expect(dialog.getByRole('status')).toHaveText('Save the downloaded backup before replacing your data.');
	await expect(page.getByText(/Replaced — loaded/)).toHaveCount(0);
	// Canceling this confirmation leaves the original templates accessible.
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Open Shoulder Core', exact: true })).toBeVisible();
	await download.saveAs(testInfo.outputPath('safety-backup.json'));
});
