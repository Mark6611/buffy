import { test, expect, type Page } from '@playwright/test';
import { freshHome } from './fresh';
import type { Equipment, Exercise, LoadType, Settings, Template, WorkoutSession } from '../src/lib/types';

// Settings that take a number: the three auto-progression steps, which were saved and read
// by nothing until the suggestions and the warm-up ladder used them, and Default rest. A
// value that cannot work (blank, zero, negative) is refused where it is typed.
const stamp = '2026-11-01T00:00:00.000Z';
const lift = (id: string, name: string, equipment: Equipment, weightStep: number, loadType: LoadType = 'total'): Exercise => ({
	id, name, equipment, loadType, weightStep, trackingType: 'weight_reps',
	primaryMuscles: ['chest'], secondaryMuscles: [], defaultTargetReps: 8, defaultRestSec: 60, updatedAt: stamp
});
const exercises = [
	lift('e2e-st-bar', 'Step Test Bench', 'barbell', 2.5),
	lift('e2e-st-db', 'Step Test Curl', 'dumbbell', 1, 'per_side'),
	lift('e2e-st-pin', 'Step Test Press', 'machine', 5),
	lift('e2e-st-cable', 'Step Test Fly', 'cable', 2.5)
];
const template: Template = {
	id: 'e2e-st-tpl', name: 'Step Test Day', createdAt: stamp, updatedAt: stamp, groups: [],
	exercises: exercises.map((e) => ({ exerciseId: e.id, plannedSets: [0, 1].map(() => ({ targetReps: 8, targetWeight: 40, targetRestSec: 60 })) }))
};
// the plan done as written: every exercise has earned its step
const done: WorkoutSession = {
	id: 'e2e-st-done', title: template.name, sourceTemplateId: template.id, updatedAt: '2026-11-03T11:00:00.000Z',
	startedAt: '2026-11-03T10:00:00.000Z', endedAt: '2026-11-03T11:00:00.000Z',
	exercises: exercises.map((e) => ({ exerciseId: e.id, sets: [0, 1].map((index) => ({ index, completed: true, weight: 40, reps: 8 })) }))
};

/** Put records straight into IndexedDB; navigate afterwards. */
async function put(page: Page, records: { store: 'exercises' | 'templates' | 'sessions' | 'settings'; value: unknown }[]) {
	await page.evaluate(async (list) => {
		await new Promise<void>((resolve, reject) => {
			const open = indexedDB.open('buffy');
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const tx = db.transaction(['exercises', 'sessions', 'settings', 'templates'], 'readwrite');
				for (const r of list) tx.objectStore(r.store).put(r.value);
				tx.oncomplete = () => { db.close(); resolve(); };
				tx.onerror = () => { db.close(); reject(tx.error); };
			};
		});
	}, records);
}
const seedLifts = (page: Page) => put(page, [
	...exercises.map((value) => ({ store: 'exercises' as const, value })),
	{ store: 'templates', value: template },
	{ store: 'sessions', value: done }
]);

/** The settings as stored: a reload or a navigation must not race the write. */
async function stored(page: Page): Promise<Partial<Settings>> {
	return page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((res, rej) => {
			const r = indexedDB.open('buffy');
			r.onsuccess = () => res(r.result);
			r.onerror = () => rej(r.error);
		});
		const row = await new Promise<Partial<Settings> | undefined>((res, rej) => {
			const get = db.transaction('settings').objectStore('settings').get('singleton');
			get.onsuccess = () => res(get.result);
			get.onerror = () => rej(get.error);
		});
		db.close();
		return row ?? {};
	});
}

const barbell = (page: Page) => page.getByLabel('Barbell step in kilograms', { exact: true });
const dumbbell = (page: Page) => page.getByLabel('Dumbbell step per side in kilograms', { exact: true });
const machine = (page: Page) => page.getByLabel('Machine pin step in kilograms', { exact: true });
const defaultRest = (page: Page) => page.getByLabel('Default rest, minutes and seconds', { exact: true });

async function openSettings(page: Page) {
	await page.goto('/settings');
	await expect(barbell(page)).toBeVisible();
}
/** Type a value and leave the field, as closing the keyboard does. */
async function enter(field: ReturnType<typeof barbell>, value: string) {
	await field.fill(value);
	await field.blur();
}

test.beforeEach(({ page }) => freshHome(page));

test('a step of zero, below zero or blank is refused, and says why until the next good one', async ({ page }) => {
	await openSettings(page);
	const alert = page.getByRole('alert');
	await enter(barbell(page), '1.25');
	await expect.poll(async () => (await stored(page)).increments?.barbell).toBe(1.25);
	await expect(alert).toHaveCount(0);

	for (const bad of ['0', '-2.5', '']) {
		await enter(barbell(page), bad);
		await expect(barbell(page)).toHaveValue('1.25'); // what is stored
		await expect(alert).toHaveText('Barbell step has to be more than 0 kg. It was not changed.');
	}
	await enter(machine(page), '0');
	await expect(machine(page)).toHaveValue('5');
	await expect(alert).toContainText('Machine pin step');

	await enter(dumbbell(page), '2');
	await expect(alert).toHaveCount(0);
	await expect.poll(async () => (await stored(page)).increments).toEqual({ barbell: 1.25, dumbbellPerSide: 2, machinePin: 5 });
	await page.reload();
	await expect(barbell(page)).toHaveValue('1.25');
	await expect(dumbbell(page)).toHaveValue('2');
});

test('Default rest takes seconds or minutes and seconds, and refuses a blank or a zero', async ({ page }) => {
	await openSettings(page);
	const field = defaultRest(page);
	const alert = page.getByRole('alert');
	await enter(field, '120'); // the number pad has no ":" key — digits are seconds
	await expect(field).toHaveValue('02:00');
	await expect.poll(async () => (await stored(page)).defaultRestSec).toBe(120);

	for (const bad of ['', '0', '00:00']) {
		await enter(field, bad);
		await expect(field).toHaveValue('02:00');
		await expect(alert).toHaveText('Default rest has to be more than 00:00. It was not changed.');
	}
	expect((await stored(page)).defaultRestSec).toBe(120);

	await enter(field, '1:45');
	await expect(field).toHaveValue('01:45');
	await expect(alert).toHaveCount(0);
	await enter(field, '105'); // the same rest, typed the other way: tidied all the same
	await expect(field).toHaveValue('01:45');
	await expect.poll(async () => (await stored(page)).defaultRestSec).toBe(105);
});

test('the number fields open the right keyboard', async ({ page }) => {
	await openSettings(page);
	for (const field of [barbell(page), dumbbell(page), machine(page)]) await expect(field).toHaveAttribute('inputmode', 'decimal');
	await expect(defaultRest(page)).toHaveAttribute('inputmode', 'numeric');
	await expect(defaultRest(page)).toHaveAttribute('enterkeyhint', 'done');
});

test('the steps are what auto-progression adds; a cable keeps its own', async ({ page }) => {
	await seedLifts(page);
	await openSettings(page);
	await enter(barbell(page), '1.25');
	await enter(dumbbell(page), '2');
	await enter(machine(page), '10');
	await expect.poll(async () => (await stored(page)).increments).toEqual({ barbell: 1.25, dumbbellPerSide: 2, machinePin: 10 });

	await page.goto(`/template/${template.id}/progression`);
	const next: [string, string, string][] = [
		['Step Test Bench', '+1.25', '41.25'],
		['Step Test Curl', '+2', '42'],
		['Step Test Press', '+10', '50'],
		['Step Test Fly', '+2.5', '42.5']
	];
	for (const [name, step, kg] of next) {
		const card = page.locator('.card.card-pad').filter({ hasText: name });
		await expect(card).toContainText(`${kg}kg`);
		await expect(card).toContainText(step);
	}
	// and what was shown is what the rows get
	await page.getByRole('button', { name: 'Accept all & Start', exact: true }).click();
	await expect(page).toHaveURL(/\/workout$/);
	for (const [name, , kg] of next) {
		await expect(page.getByRole('table', { name: `${name} sets` }).getByLabel('Set 1 weight in kilograms', { exact: true })).toHaveValue(kg);
	}
});

test('a warm-up ladder is built in the barbell step', async ({ page }) => {
	await seedLifts(page);
	await openSettings(page);
	await enter(barbell(page), '1.25');
	await expect.poll(async () => (await stored(page)).increments?.barbell).toBe(1.25);

	// a cold load of the editor: nothing else has read the settings there
	await page.goto(`/template/${template.id}/edit`);
	await page.getByRole('button', { name: 'Warm-up sets for Step Test Bench', exact: true }).click();
	const sheet = page.getByRole('dialog', { name: 'Warm-up sets' });
	await sheet.getByRole('button', { name: 'Suggest warm-up sets', exact: true }).click();
	await sheet.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(sheet).toHaveCount(0);
	const rung = (n: number) => page.getByLabel(`Warm-up ${n} target weight in kilograms`, { exact: true });
	await expect(rung(1)).toHaveValue('20');
	await expect(rung(2)).toHaveValue('27.5');
	await expect(rung(3)).toHaveValue('33.75'); // 35 in steps of 2.5
});

test('a zero an older build saved is not in force: the field shows the step that is', async ({ page }) => {
	await seedLifts(page);
	await put(page, [{ store: 'settings', value: { id: 'singleton', increments: { barbell: 0, dumbbellPerSide: 1, machinePin: 5 } } }]);
	await openSettings(page);
	await expect(barbell(page)).toHaveValue('2.5');
	await page.goto(`/template/${template.id}/progression`);
	const card = page.locator('.card.card-pad').filter({ hasText: 'Step Test Bench' });
	await expect(card).toContainText('42.5kg');
	await expect(card).toContainText('+2.5');
});
