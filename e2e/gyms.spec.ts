import { test, expect, type Page } from '@playwright/test';
import { answerConfirm, freshHome } from './fresh';
import type { Exercise, Template, WorkoutSession } from '../src/lib/types';

// Gyms, end to end on the production bundle: a cable exercise keeps a separate "last
// time" at each gym, moving a workout to another gym re-reads and re-fills it, another
// gym's weights never reach the template, and a gym can be renamed everywhere.
const stamp = '2026-11-01T00:00:00.000Z';
const row: Exercise = {
	id: 'e2e-gym-row', name: 'Gym Test Cable Row', equipment: 'cable', trackingType: 'weight_reps', loadType: 'total',
	primaryMuscles: ['back'], secondaryMuscles: [], defaultTargetReps: 8, weightStep: 5, defaultRestSec: 60, updatedAt: stamp
};
const template: Template = {
	id: 'e2e-gym-tpl', name: 'Gym Test Pull', gym: 'Home', createdAt: stamp, updatedAt: stamp, groups: [],
	exercises: [{ exerciseId: row.id, plannedSets: [0, 1].map(() => ({ targetReps: 8, targetWeight: 40, targetRestSec: 60 })) }]
};
const done = (id: string, day: number, gym: string, weight: number): WorkoutSession => ({
	id, gym, title: 'Gym Test Pull', sourceTemplateId: template.id,
	startedAt: `2026-11-${String(day).padStart(2, '0')}T10:00:00.000Z`,
	endedAt: `2026-11-${String(day).padStart(2, '0')}T11:00:00.000Z`,
	updatedAt: `2026-11-${String(day).padStart(2, '0')}T11:00:00.000Z`,
	exercises: [{ exerciseId: row.id, sets: [0, 1].map((index) => ({ index, completed: true, weight, reps: 8 })) }]
});
const history = [done('e2e-gym-home', 3, 'Home', 40), done('e2e-gym-jetts', 10, 'Jetts', 25)];

async function seed(page: Page) {
	await page.evaluate(async ({ exercise, tpl, sessions }) => {
		await new Promise<void>((resolve, reject) => {
			const open = indexedDB.open('buffy');
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const tx = db.transaction(['exercises', 'sessions', 'templates'], 'readwrite');
				tx.objectStore('exercises').put(exercise);
				tx.objectStore('templates').put(tpl);
				for (const s of sessions) tx.objectStore('sessions').put(s);
				tx.oncomplete = () => { db.close(); resolve(); };
				tx.onerror = () => { db.close(); reject(tx.error); };
			};
		});
	}, { exercise: row, tpl: template, sessions: history });
	await page.goto('/');
}
async function rows<T>(page: Page, store: 'sessions' | 'templates'): Promise<T[]> {
	return page.evaluate(async (name) => new Promise<unknown[]>((resolve, reject) => {
		const open = indexedDB.open('buffy');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const request = db.transaction(name).objectStore(name).getAll();
			request.onsuccess = () => { db.close(); resolve(request.result); };
		};
	}), store) as Promise<T[]>;
}
const weight = (page: Page, set: number) => page.getByLabel(`Set ${set} weight in kilograms`, { exact: true });

test.beforeEach(async ({ page }) => {
	await freshHome(page);
	await seed(page);
});

test('a cable exercise reads its last time from the workout\'s gym, and follows the workout when it moves', async ({ page }) => {
	await page.getByRole('button', { name: 'Open Gym Test Pull', exact: true }).click();
	await expect(page.getByText('Home', { exact: true })).toBeVisible(); // the template names its gym
	await page.getByRole('button', { name: 'Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);

	// starts at the template's gym: Home's 40, not the more recent 25 from Jetts
	const gymRow = page.getByRole('button', { name: /^Gym: Home\. Change gym$/ });
	await expect(gymRow).toBeVisible();
	await expect(page.getByText(/Last 8×40kg/)).toBeVisible();
	await expect(weight(page, 1)).toHaveValue('40');

	// move the workout to Jetts: last time, the suggestion and the unlogged rows follow
	await gymRow.click();
	const sheet = page.getByRole('dialog', { name: 'Where are you training?' });
	await sheet.getByRole('button', { name: 'Jetts', exact: true }).click();
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(sheet).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Gym: Jetts\. Change gym$/ })).toBeVisible();
	await expect(page.getByText(/Last 8×25kg/)).toBeVisible();
	// The rows start where last time ended at Jetts; the +5 is offered, as on a plain
	// Start. Home's planned 40 is no floor at another gym.
	await expect(weight(page, 1)).toHaveValue('25');
	await expect(weight(page, 2)).toHaveValue('25');
	await expect(page.getByText(/\+5\s*·\s*30kg/)).toBeVisible();

	// the history sheet compares like with like: this gym by default, all gyms on request
	await page.getByRole('button', { name: 'History for Gym Test Cable Row', exact: true }).click();
	const hist = page.getByRole('dialog');
	await expect(hist.getByText('Last session · Jetts')).toBeVisible();
	await hist.getByRole('button', { name: 'All gyms', exact: true }).click();
	await expect(hist.getByText('Last 2 sessions · all gyms')).toBeVisible();
	await hist.getByRole('button', { name: 'This gym', exact: true }).click();
	await expect(hist.getByText('Last session · Jetts')).toBeVisible();
	await hist.getByRole('button', { name: 'Done' }).click();
	await expect(hist).toHaveCount(0);

	// a gym never trained at: the other gym's numbers are a start, nothing is added
	await page.getByRole('button', { name: /^Gym: Jetts\. Change gym$/ }).click();
	await sheet.getByLabel('Gym', { exact: true }).fill('Hotel Gym');
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(page.getByText(/Last 8×25kg at Jetts · first time at this gym/)).toBeVisible();
	await expect(page.getByText(/start at\s*·\s*25kg/)).toBeVisible();
	await expect(weight(page, 1)).toHaveValue('25'); // the rows say what the readout says

	// back to Jetts, log it, finish
	await page.getByRole('button', { name: /^Gym: Hotel Gym\. Change gym$/ }).click();
	await sheet.getByRole('button', { name: 'Jetts', exact: true }).click();
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(weight(page, 1)).toHaveValue('25');
	// moving away and back changed nothing; now take the offered step by hand — typing
	// it into set 1 carries it down to the rows below that still held the same number
	await weight(page, 1).fill('30');
	await weight(page, 1).blur();
	await expect(weight(page, 2)).toHaveValue('30');
	for (const set of [1, 2]) await page.getByRole('checkbox', { name: `Set ${set} of Gym Test Cable Row complete`, exact: true }).click();
	await page.getByRole('button', { name: 'Finish', exact: true }).click();
	// Same reps, and the weights were Jetts' — nothing to offer the Home template, so
	// no sync sheet: straight to the finished workout, which says where it was.
	await expect(page).toHaveURL(/\/history\/[^/]+$/);
	await expect(page.getByText(/· Jetts$/)).toBeVisible();

	const sessions = await rows<WorkoutSession>(page, 'sessions');
	const saved = sessions.find((s) => !history.some((h) => h.id === s.id) && s.sourceTemplateId === template.id)!;
	expect(saved.gym).toBe('Jetts');
	expect(saved.exercises[0].sets.map((s) => s.weight)).toEqual([30, 30]);
	const tpl = (await rows<Template>(page, 'templates')).find((t) => t.id === template.id)!;
	expect(tpl.gym).toBe('Home');
	expect(tpl.exercises[0].plannedSets.map((ps) => ps.targetWeight)).toEqual([40, 40]); // untouched
});

test('a gym is renamed everywhere from Settings, and merging says so first', async ({ page }) => {
	await page.goto('/settings');
	await page.getByRole('button', { name: /^Jetts, 1 workout\. Rename or remove$/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Edit gym' });
	const name = sheet.getByLabel('Name', { exact: true });
	await name.fill('home'); // an existing gym, in another spelling
	await expect(sheet.getByText('Saving merges this gym into it.')).toBeVisible();
	await name.fill('Jetts Asok');
	await expect(sheet.getByText('Saving merges this gym into it.')).toHaveCount(0);
	await sheet.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(sheet).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Jetts Asok, 1 workout\. Rename or remove$/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Home, 1 workout · 1 template\. Rename or remove$/ })).toBeVisible();
	const sessions = await rows<WorkoutSession>(page, 'sessions');
	expect(sessions.find((s) => s.id === 'e2e-gym-jetts')!.gym).toBe('Jetts Asok');
	expect(sessions.find((s) => s.id === 'e2e-gym-home')!.gym).toBe('Home');
});

test('removing a gym asks over the Edit-gym sheet, which goes quiet under the question', async ({ page }) => {
	await page.goto('/settings');
	await page.getByRole('button', { name: /^Jetts, 1 workout\. Rename or remove$/ }).click();
	const edit = page.getByRole('dialog', { name: 'Edit gym' });
	await edit.getByRole('button', { name: 'Remove this gym', exact: true }).click();
	await expect(page.getByRole('alertdialog')).toBeVisible();
	// the question's dimming covers the Edit-gym sheet: a tap on its grabber lands on the
	// question's backdrop, not on the sheet underneath
	const grip = (await edit.locator('.sheet-grip').boundingBox())!;
	const hit = await page.evaluate(([x, y]) => {
		const el = document.elementFromPoint(x, y);
		return el?.closest('[role="dialog"]') ? 'edit-gym sheet' : el?.className ?? '';
	}, [grip.x + grip.width / 2, grip.y + grip.height / 2]);
	expect(hit).toContain('sheet-backdrop');
	await answerConfirm(page, 'Remove “Jetts”?', 'Remove gym');
	await expect(page.getByRole('button', { name: /^Jetts, / })).toHaveCount(0);
	await expect.poll(async () => (await rows<WorkoutSession>(page, 'sessions')).find((s) => s.id === 'e2e-gym-jetts')?.gym).toBeUndefined();
});

test('a template\'s first gym tags its untagged past workouts; moving it resets machine weights', async ({ page }) => {
	// a second routine that names no gym yet, with one past workout that names none either
	const plain: Template = { ...template, id: 'e2e-gym-plain', name: 'Gym Test Plain', gym: undefined };
	const untagged: WorkoutSession = { ...done('e2e-gym-untagged', 5, '', 35), gym: undefined, sourceTemplateId: plain.id, title: plain.name };
	await page.evaluate(async ({ tpl, session }) => new Promise<void>((resolve, reject) => {
		const open = indexedDB.open('buffy');
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction(['sessions', 'templates'], 'readwrite');
			tx.objectStore('templates').put(tpl);
			tx.objectStore('sessions').put(session);
			tx.oncomplete = () => { db.close(); resolve(); };
			tx.onerror = () => reject(tx.error);
		};
	}), { tpl: plain, session: untagged });
	await page.goto('/');

	// first gym: one tap on a gym already in use, and the old workout is tagged with it
	await page.getByRole('button', { name: 'Open Gym Test Plain', exact: true }).click();
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	const gym = page.getByLabel('GYM', { exact: true });
	await expect(gym).toHaveValue('');
	await page.getByRole('group', { name: 'Gyms you have used' }).getByRole('button', { name: 'Jetts', exact: true }).click();
	await expect(gym).toHaveValue('Jetts');
	await expect(page.getByRole('switch', { name: 'Reset machine and cable weights for the new gym' })).toHaveCount(0); // not a move
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(/\/template\/[^/]+$/);
	await expect(page.getByText('Jetts', { exact: true })).toBeVisible();
	let sessions = await rows<WorkoutSession>(page, 'sessions');
	expect(sessions.find((s) => s.id === 'e2e-gym-untagged')!.gym).toBe('Jetts');
	expect(sessions.find((s) => s.id === 'e2e-gym-home')!.gym).toBe('Home'); // another template's: untouched

	// moving a template from one gym to another: its cable weights were the old gym's
	await page.goto('/');
	await page.getByRole('button', { name: 'Open Gym Test Pull', exact: true }).click();
	await page.getByRole('button', { name: 'Edit', exact: true }).click();
	await expect(gym).toHaveValue('Home');
	await gym.fill('Jetts');
	const reset = page.getByRole('switch', { name: 'Reset machine and cable weights for the new gym' });
	await expect(reset).toHaveAttribute('aria-checked', 'true');
	await expect(page.getByText(/They were set at Home\./)).toBeVisible();
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page).toHaveURL(/\/template\/[^/]+$/);
	const moved = (await rows<Template>(page, 'templates')).find((t) => t.id === template.id)!;
	expect(moved.gym).toBe('Jetts');
	// Home's 40 is gone; what was last lifted at Jetts (25, on the 10th) fills in
	expect(moved.exercises[0].plannedSets.map((ps) => ps.targetWeight)).toEqual([25, 25]);
	sessions = await rows<WorkoutSession>(page, 'sessions');
	expect(sessions.find((s) => s.id === 'e2e-gym-home')!.gym).toBe('Home'); // a move tags nothing
});

test('a quick log names no gym until one is chosen', async ({ page }) => {
	await page.getByRole('button', { name: /Quick log a workout/ }).click();
	await expect(page).toHaveURL(/\/workout$/);
	// gyms exist, so the row is offered — but nothing is assumed
	const gymRow = page.getByRole('button', { name: 'Set the gym for this workout', exact: true });
	await expect(gymRow).toContainText('No gym set');
	await gymRow.click();
	const sheet = page.getByRole('dialog', { name: 'Where are you training?' });
	await sheet.getByLabel('Gym', { exact: true }).fill('Jetts');
	await sheet.getByLabel('Gym', { exact: true }).press('Enter'); // the keyboard's Done finishes it
	await expect(sheet).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Gym: Jetts\. Change gym$/ })).toBeVisible();
});
