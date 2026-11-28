import { test, expect, type Page } from '@playwright/test';
import { freshHome } from './fresh';
import type { Exercise, Template, WorkoutSession } from '../src/lib/types';

const stamp = '2026-09-06T11:00:00.000Z';
const sessionId = 'e2e-history-edit';
const catalog: Exercise[] = [
	{ id: 'e2e-edit-press', name: 'History Test Press', equipment: 'dumbbell', trackingType: 'weight_reps', loadType: 'per_side', primaryMuscles: ['chest'], secondaryMuscles: [], defaultTargetReps: 8, defaultRestSec: 90, updatedAt: stamp },
	{ id: 'e2e-edit-hold', name: 'History Test Plank', equipment: 'bodyweight', trackingType: 'time_hold', loadType: 'bodyweight', primaryMuscles: ['core'], secondaryMuscles: [], updatedAt: stamp },
	{ id: 'e2e-edit-row', name: 'History Test Rower', equipment: 'cardio', trackingType: 'cardio', cardioMetric: 'distance', loadType: 'total', primaryMuscles: ['back'], secondaryMuscles: [], updatedAt: stamp },
	{ id: 'e2e-edit-run', name: 'History Test Treadmill', equipment: 'cardio', trackingType: 'cardio', cardioMetric: 'speed', loadType: 'total', primaryMuscles: ['legs'], secondaryMuscles: [], updatedAt: stamp },
	{ id: 'e2e-edit-pullup', name: 'History Test Pull Up', equipment: 'bodyweight', trackingType: 'weight_reps', loadType: 'bodyweight', primaryMuscles: ['back'], secondaryMuscles: [], defaultTargetReps: 5, updatedAt: stamp }
];
const original: WorkoutSession = {
	id: sessionId,
	title: 'History Editing Fixture',
	startedAt: '2026-09-06T10:00:00.000Z',
	endedAt: '2026-09-06T11:00:00.000Z',
	updatedAt: stamp,
	sourceTemplateId: 'e2e-edit-template',
	note: 'Original workout note',
	exercises: [
		{ exerciseId: catalog[0].id, groupId: 'e2e-superset', setupNote: 'Bench at 30 degrees', sets: [
			{ index: 0, completed: true, reps: 10, weight: 12, perSide: true, restTakenSec: 60, rpe: 7, note: 'Warm-up' },
			{ index: 1, completed: true, reps: 8, weight: 20, perSide: true, restTakenSec: 90, rpe: 8, note: 'Working set' }
		] },
		{ exerciseId: catalog[1].id, groupId: 'e2e-superset', sets: [{ index: 0, completed: true, durationSec: 45 }] },
		{ exerciseId: catalog[2].id, sets: [{ index: 0, completed: true, timeSec: 300, distanceMeters: 1000 }] },
		{ exerciseId: catalog[3].id, sets: [{ index: 0, completed: true, timeSec: 600, speed: 8, incline: 2 }] }
	]
};
const sourceTemplate: Template = {
	id: 'e2e-edit-template', name: 'History Editing Plan', createdAt: stamp, updatedAt: stamp,
	exercises: [{ exerciseId: catalog[0].id, plannedSets: [{ targetReps: 10, targetWeight: 12 }, { targetReps: 8, targetWeight: 20 }] }], groups: []
};

async function seedFixture(page: Page) {
	await page.evaluate(async ({ exercises, session, template }) => {
		await new Promise<void>((resolve, reject) => {
			const open = indexedDB.open('buffy');
			open.onerror = () => reject(open.error);
			open.onsuccess = () => {
				const db = open.result;
				const tx = db.transaction(['exercises', 'sessions', 'templates'], 'readwrite');
				for (const exercise of exercises) tx.objectStore('exercises').put(exercise);
				tx.objectStore('sessions').put(session);
				tx.objectStore('templates').put(template);
				tx.oncomplete = () => { db.close(); resolve(); };
				tx.onerror = () => { db.close(); reject(tx.error); };
				tx.onabort = () => { db.close(); reject(tx.error); };
			};
		});
	}, { exercises: catalog, session: original, template: sourceTemplate });
}

async function readRows<T>(page: Page, store: 'sessions' | 'templates'): Promise<T[]> {
	return page.evaluate(async (storeName) => new Promise<unknown[]>((resolve, reject) => {
		const open = indexedDB.open('buffy');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction(storeName, 'readonly');
			const request = tx.objectStore(storeName).getAll();
			tx.oncomplete = () => { db.close(); resolve(request.result); };
			tx.onerror = () => { db.close(); reject(tx.error); };
		};
	}), store) as Promise<T[]>;
}

async function savedSession(page: Page) {
	const sessions = await readRows<WorkoutSession>(page, 'sessions');
	expect(sessions).toHaveLength(1);
	expect(sessions[0].id).toBe(sessionId);
	return sessions[0];
}

async function openEditor(page: Page) {
	// Dynamic paths in the static preview are reached through SvelteKit navigation.
	await page.goto('/history');
	await page.getByRole('button', { name: /History Editing Fixture/ }).click();
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}$`));
	await page.getByRole('button', { name: 'Edit workout', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}/edit$`));
	await expect(page.getByRole('heading', { name: 'Edit workout', exact: true }).first()).toBeVisible();
	await expect(page.getByLabel('Workout name', { exact: true })).toBeVisible();
}

function exerciseSection(page: Page, index: number) {
	return page.getByRole('region', { name: `${catalog[index].name} logged sets`, exact: true });
}

async function expectSaved(page: Page) {
	await page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}(?:\\?.*)?$`));
	await expect(page.getByText('Workout updated.', { exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
	await freshHome(page);
	await seedFixture(page);
});

test('corrects the original workout and its duration while preserving its plan and a live workout', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const active = {
		session: { id: 'e2e-live-workout', title: 'Workout still in progress', startedAt: new Date().toISOString(), exercises: [{ exerciseId: catalog[0].id, sets: [{ index: 0, completed: false, weight: 26, reps: 6, perSide: true }] }] },
		meta: [catalog[0]], plannedRest: [[120]], suggestions: [null], activeEx: 0, activeSet: 0,
		restRunning: false, restSeedSec: 0, restForSet: null, restStartedAtMs: 0, restAccumSec: 0
	};
	await page.evaluate((snapshot) => localStorage.setItem('buffy:activeWorkout', JSON.stringify(snapshot)), active);
	await openEditor(page);
	await page.getByLabel('Workout name', { exact: true }).fill('Corrected strength session');
	await page.getByLabel('Workout notes', { exact: true }).fill('Fixed the log after checking my notes.');
	const times = { startedAt: '2026-09-06T18:00:15', endedAt: '2026-09-06T18:45:45' };
	await page.getByLabel('Started at', { exact: true }).fill(times.startedAt);
	await page.getByLabel('Finished at', { exact: true }).fill(times.endedAt);
	const press = exerciseSection(page, 0);
	await press.getByLabel('Set 2 reps', { exact: true }).fill('9');
	await press.getByLabel('Set 2 weight in kilograms, each side', { exact: true }).fill('22.5');
	await press.locator('details').nth(1).locator('summary').click();
	await press.getByLabel('Set 2 RPE', { exact: true }).fill('8.5');
	await press.getByLabel('Set 2 rest time', { exact: true }).fill('02:05');
	await press.getByLabel('Set 2 note', { exact: true }).fill('Corrected working set');
	await press.locator('details').nth(1).locator('summary').click();
	await press.evaluate((element) => element.scrollIntoView({ block: 'start' }));
	await page.evaluate(() => document.fonts.ready);
	const widths = await page.evaluate(() => {
		const body = document.querySelector<HTMLElement>('.screen-body')!;
		return { documentScroll: document.documentElement.scrollWidth, viewport: innerWidth, bodyScroll: body.scrollWidth, bodyWidth: body.clientWidth };
	});
	expect(widths.documentScroll).toBeLessThanOrEqual(widths.viewport + 1);
	expect(widths.bodyScroll).toBeLessThanOrEqual(widths.bodyWidth + 1);
	await expectSaved(page);
	const saved = await savedSession(page);
	expect(saved).toMatchObject({ title: 'Corrected strength session', note: 'Fixed the log after checking my notes.', sourceTemplateId: sourceTemplate.id });
	const expectedTimes = await page.evaluate((value) => ({ startedAt: new Date(value.startedAt).toISOString(), endedAt: new Date(value.endedAt).toISOString() }), times);
	expect(saved).toMatchObject(expectedTimes);
	expect(Date.parse(saved.endedAt!) - Date.parse(saved.startedAt)).toBe(2730_000);
	expect(Date.parse(saved.updatedAt!)).toBeGreaterThan(Date.parse(original.updatedAt!));
	expect(saved.exercises[0]).toMatchObject({ groupId: 'e2e-superset', setupNote: 'Bench at 30 degrees' });
	expect(saved.exercises[0].sets[0]).toEqual(original.exercises[0].sets[0]);
	expect(saved.exercises[0].sets[1]).toMatchObject({ weight: 22.5, reps: 9, perSide: true, rpe: 8.5, restTakenSec: 125, note: 'Corrected working set', completed: true });
	expect(saved.exercises.slice(1)).toEqual(original.exercises.slice(1));
	expect((await readRows<Template>(page, 'templates')).find((t) => t.id === sourceTemplate.id)).toEqual(sourceTemplate);
	const resumed = await page.evaluate(() => JSON.parse(localStorage.getItem('buffy:activeWorkout')!));
	expect(resumed).toMatchObject({ session: active.session, plannedRest: active.plannedRest, activeEx: 0, activeSet: 0, restRunning: false, restForSet: null });
});

test('cancel offers keep editing and discards every unsaved correction only when confirmed', async ({ page }) => {
	await openEditor(page);
	await page.getByLabel('Workout name', { exact: true }).fill('Do not save this');
	await exerciseSection(page, 0).getByLabel('Set 1 weight in kilograms, each side', { exact: true }).fill('99');
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	const discard = page.getByRole('dialog', { name: 'Discard changes?', exact: true });
	await expect(discard).toBeVisible();
	await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
	await expect(page.getByLabel('Workout name', { exact: true })).toHaveValue('Do not save this');
	expect(await savedSession(page)).toEqual(original);
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await discard.getByRole('button', { name: 'Discard changes', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}$`));
	expect(await savedSession(page)).toEqual(original);
	await page.getByRole('button', { name: 'Edit workout', exact: true }).click();
	await expect(page.getByLabel('Workout name', { exact: true })).toHaveValue(original.title!);
	await expect(exerciseSection(page, 0).getByLabel('Set 1 weight in kilograms, each side', { exact: true })).toHaveValue('12');
});

test('rejects invalid measurements and time ranges, and never overwrites a newer version', async ({ page }) => {
	await openEditor(page);
	const press = exerciseSection(page, 0);
	const save = page.getByRole('button', { name: 'Save changes', exact: true });
	async function rejectedSave() {
		if (await save.isEnabled()) {
			await save.click();
			await expect(page.getByRole('alert').first()).toBeVisible();
		} else {
			await expect(save).toBeDisabled();
		}
		await expect(page).toHaveURL(new RegExp(`/history/${sessionId}/edit$`));
		expect(await savedSession(page)).toEqual(original);
	}
	await press.getByLabel('Set 1 reps', { exact: true }).fill('1.5');
	await rejectedSave();
	await press.getByLabel('Set 1 reps', { exact: true }).fill('10');
	await press.getByLabel('Set 1 weight in kilograms, each side', { exact: true }).fill('-1');
	await rejectedSave();
	await press.getByLabel('Set 1 weight in kilograms, each side', { exact: true }).fill('12');
	const finish = page.getByLabel('Finished at', { exact: true });
	const originalFinish = await finish.inputValue();
	await finish.fill('2026-09-01T10:00');
	await rejectedSave();
	await finish.fill(originalFinish);
	await page.getByLabel('Workout notes', { exact: true }).fill('Stale local correction');
	const newer = { ...original, note: 'A newer correction from another device', updatedAt: '2026-09-08T12:00:00.000Z' };
	await page.evaluate(async (session) => new Promise<void>((resolve, reject) => {
		const open = indexedDB.open('buffy');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction('sessions', 'readwrite');
			tx.objectStore('sessions').put(session);
			tx.oncomplete = () => { db.close(); resolve(); };
			tx.onerror = () => { db.close(); reject(tx.error); };
		};
	}), newer);
	await save.click();
	await expect(page.getByRole('alert').filter({ hasText: /changed|updated|newer/i }).first()).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}/edit$`));
	expect(await savedSession(page)).toEqual(newer);
});

test('edits hold and both cardio modes, adds missed sets and exercises, and restores removed sets with Undo', async ({ page }) => {
	await openEditor(page);
	await exerciseSection(page, 1).getByLabel('Set 1 hold time', { exact: true }).fill('01:15');
	await exerciseSection(page, 2).getByLabel('Set 1 cardio time', { exact: true }).fill('04:30');
	await exerciseSection(page, 2).getByLabel('Set 1 distance in meters', { exact: true }).fill('1200');
	await exerciseSection(page, 3).getByLabel('Set 1 cardio time', { exact: true }).fill('12:30');
	await exerciseSection(page, 3).getByLabel('Set 1 speed in km/h', { exact: true }).fill('9.5');
	await exerciseSection(page, 3).getByLabel('Set 1 incline percent', { exact: true }).fill('3.5');
	const press = exerciseSection(page, 0);
	await press.getByRole('button', { name: 'Add set', exact: true }).click();
	await press.getByLabel('Set 3 reps', { exact: true }).fill('6');
	await press.getByLabel('Set 3 weight in kilograms, each side', { exact: true }).fill('24');
	await press.getByRole('button', { name: 'Remove set 1', exact: true }).click();
	await expect(press.getByLabel('Set 1 weight in kilograms, each side', { exact: true })).toHaveValue('20');
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(press.getByLabel('Set 1 weight in kilograms, each side', { exact: true })).toHaveValue('12');
	await expect(press.getByLabel('Set 3 weight in kilograms, each side', { exact: true })).toHaveValue('24');
	// Persist one intentional removal; its replacement keeps a distinct plan index.
	await press.getByRole('button', { name: 'Remove set 2', exact: true }).click();
	await page.getByRole('button', { name: 'Add exercise', exact: true }).click();
	const picker = page.getByRole('dialog', { name: 'Add exercise', exact: true });
	await picker.getByLabel('Search exercises', { exact: true }).fill(catalog[4].name);
	await picker.getByRole('button', { name: catalog[4].name, exact: true }).click();
	const pullup = exerciseSection(page, 4);
	await pullup.getByLabel('Set 1 reps', { exact: true }).fill('7');
	await expect(pullup.getByLabel('Set 1 weight in kilograms', { exact: true })).toHaveCount(0);
	await expectSaved(page);
	const saved = await savedSession(page);
	expect(saved.exercises).toHaveLength(5);
	expect(saved.exercises[0].sets).toHaveLength(2);
	expect(saved.exercises[0].sets[0]).toEqual(original.exercises[0].sets[0]);
	expect(saved.exercises[0].sets[1]).toMatchObject({ index: 2, completed: true, reps: 6, weight: 24, perSide: true });
	expect(saved.exercises[1].sets[0]).toMatchObject({ durationSec: 75, completed: true });
	expect(saved.exercises[2].sets[0]).toMatchObject({ timeSec: 270, distanceMeters: 1200, completed: true });
	expect(saved.exercises[3].sets[0]).toMatchObject({ timeSec: 750, speed: 9.5, incline: 3.5, completed: true });
	expect(saved.exercises[4]).toMatchObject({ exerciseId: catalog[4].id, sets: [{ index: 0, completed: true, reps: 7 }] });
});

test('recovers a local correction draft after restarting the app without changing saved history', async ({ page }) => {
	await openEditor(page);
	const recoveredTitle = 'Recovered correction after restart';
	await page.getByLabel('Workout name', { exact: true }).fill(recoveredTitle);
	await exerciseSection(page, 0).getByLabel('Set 2 weight in kilograms, each side', { exact: true }).fill('23');
	// Wait for persistence, rather than assuming the reactive draft write is synchronous.
	await expect.poll(() => page.evaluate((title) => Object.values(localStorage).some((value) => value.includes(title)), recoveredTitle)).toBe(true);
	expect(await savedSession(page)).toEqual(original);
	// Restart at the static History entry, then navigate to the dynamic editor in-app.
	// This exercises draft recovery with the same production static build used by iOS.
	page.once('dialog', (dialog) => dialog.accept());
	await openEditor(page);
	await expect(page.getByLabel('Workout name', { exact: true })).toHaveValue(recoveredTitle);
	await expect(exerciseSection(page, 0).getByLabel('Set 2 weight in kilograms, each side', { exact: true })).toHaveValue('23');
	expect(await savedSession(page)).toEqual(original);
	await expectSaved(page);
	const saved = await savedSession(page);
	expect(saved.title).toBe(recoveredTitle);
	expect(saved.exercises[0].sets[1].weight).toBe(23);
});

test('clears optional workout title and note without restoring their old values', async ({ page }) => {
	await openEditor(page);
	await page.getByLabel('Workout name', { exact: true }).fill('');
	await page.getByLabel('Workout notes', { exact: true }).fill('');
	await expectSaved(page);
	const saved = await savedSession(page);
	expect(saved).not.toHaveProperty('title');
	expect(saved).not.toHaveProperty('note');
	expect(saved.exercises).toEqual(original.exercises);
	await expect(page.getByText('No notes yet. Add one with Edit workout.', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Edit workout', exact: true }).click();
	await expect(page.getByLabel('Workout name', { exact: true })).toHaveValue('');
	await expect(page.getByLabel('Workout notes', { exact: true })).toHaveValue('');
});

test('keeps unavailable-exercise inputs present while clearing and replacing measurements', async ({ page }) => {
	await page.evaluate(async (exercise) => new Promise<void>((resolve, reject) => {
		const open = indexedDB.open('buffy');
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const db = open.result;
			const tx = db.transaction('exercises', 'readwrite');
			tx.objectStore('exercises').put({ ...exercise, deletedAt: exercise.updatedAt });
			tx.oncomplete = () => { db.close(); resolve(); };
			tx.onabort = () => { db.close(); reject(tx.error); };
		};
	}), catalog[0]);
	await openEditor(page);
	const unavailable = page.getByRole('region', { name: 'Unavailable exercise logged sets', exact: true });
	await unavailable.locator('details').first().locator('summary').click();
	const weight = unavailable.getByLabel('Set 1 weight in kilograms, each side', { exact: true });
	const reps = unavailable.getByLabel('Set 1 reps', { exact: true });
	const rpe = unavailable.getByLabel('Set 1 RPE', { exact: true });
	for (const field of [weight, reps, rpe]) {
		await field.fill('');
		await expect(field).toBeVisible();
		await expect(field).toHaveValue('');
	}
	await weight.fill('15');
	await reps.fill('12');
	await rpe.fill('8.5');
	await expectSaved(page);
	const saved = await savedSession(page);
	expect(saved.exercises[0].exerciseId).toBe(catalog[0].id);
	expect(saved.exercises[0].sets[0]).toEqual({ ...original.exercises[0].sets[0], weight: 15, reps: 12, rpe: 8.5 });
	expect(saved.exercises[0].sets[1]).toEqual(original.exercises[0].sets[1]);
});

test('restores an entire removed exercise with its draft changes through Undo', async ({ page }) => {
	await openEditor(page);
	const press = exerciseSection(page, 0);
	await press.getByLabel('Set 2 weight in kilograms, each side', { exact: true }).fill('25');
	await press.getByRole('button', { name: `Remove ${catalog[0].name}`, exact: true }).click();
	await expect(press).toHaveCount(0);
	await page.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(press).toBeVisible();
	await expect(press.getByLabel('Set 2 weight in kilograms, each side', { exact: true })).toHaveValue('25');
	await expect(press.getByLabel('Set 1 note', { exact: true })).toHaveValue('Warm-up');
	// A later intentional exercise removal must persist without changing the plan.
	await exerciseSection(page, 1).getByRole('button', { name: `Remove ${catalog[1].name}`, exact: true }).click();
	await expectSaved(page);
	const saved = await savedSession(page);
	expect(saved.exercises.map((row) => row.exerciseId)).toEqual([catalog[0].id, catalog[2].id, catalog[3].id]);
	expect(saved.exercises[0]).toMatchObject({ groupId: 'e2e-superset', setupNote: 'Bench at 30 degrees' });
	expect(saved.exercises[0].sets[0]).toEqual(original.exercises[0].sets[0]);
	expect(saved.exercises[0].sets[1]).toEqual({ ...original.exercises[0].sets[1], weight: 25 });
	expect((await readRows<Template>(page, 'templates')).find((template) => template.id === sourceTemplate.id)).toEqual(sourceTemplate);
});

test('Back closes the exercise picker before asking to discard the workout draft', async ({ page }) => {
	await openEditor(page);
	await page.getByLabel('Workout notes', { exact: true }).fill('Keep this draft while closing the picker.');
	await page.getByRole('button', { name: 'Add exercise', exact: true }).click();
	const picker = page.getByRole('dialog', { name: 'Add exercise', exact: true });
	await expect(picker).toBeVisible();
	// Use the actual browser history stack; no app Cancel shortcut.
	await page.evaluate(() => history.back());
	await expect(picker).toHaveCount(0);
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}/edit$`));
	await expect(page.getByLabel('Workout notes', { exact: true })).toHaveValue('Keep this draft while closing the picker.');
	await page.evaluate(() => history.back());
	const discard = page.getByRole('dialog', { name: 'Discard changes?', exact: true });
	await expect(discard).toBeVisible();
	await expect(page.getByRole('dialog')).toHaveCount(1);
	await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
	await expect(page.getByLabel('Workout notes', { exact: true })).toHaveValue('Keep this draft while closing the picker.');
	expect(await savedSession(page)).toEqual(original);
});

test('retains the draft after a real storage transaction abort and saves it on retry', async ({ page }) => {
	await openEditor(page);
	const correctedTitle = 'Retry after interrupted save';
	await page.getByLabel('Workout name', { exact: true }).fill(correctedTitle);
	await exerciseSection(page, 0).getByLabel('Set 2 reps', { exact: true }).fill('11');
	await page.evaluate((id) => {
		// Abort only this session's next actual put. The real IndexedDB transaction
		// rolls back and Dexie must surface that failure through the production UI.
		const originalPut = IDBObjectStore.prototype.put;
		IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
			const request = originalPut.apply(this, args);
			if (this.name === 'sessions' && args[0]?.id === id) {
				IDBObjectStore.prototype.put = originalPut;
				this.transaction.abort();
				(window as Window & { __historyEditAborted?: boolean }).__historyEditAborted = true;
			}
			return request;
		};
	}, sessionId);
	await page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect(page.getByRole('alert').filter({ hasText: 'Could not save your changes' })).toBeVisible();
	expect(await page.evaluate(() => (window as Window & { __historyEditAborted?: boolean }).__historyEditAborted)).toBe(true);
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}/edit$`));
	await expect(page.getByLabel('Workout name', { exact: true })).toHaveValue(correctedTitle);
	await expect(exerciseSection(page, 0).getByLabel('Set 2 reps', { exact: true })).toHaveValue('11');
	expect(await savedSession(page)).toEqual(original);
	await expect.poll(() => page.evaluate((id) => localStorage.getItem(`buffy:historyEdit:${id}`), sessionId)).toContain(correctedTitle);
	await expectSaved(page);
	const saved = await savedSession(page);
	expect(saved.title).toBe(correctedTitle);
	expect(saved.exercises[0].sets[1].reps).toBe(11);
	expect(await page.evaluate((id) => localStorage.getItem(`buffy:historyEdit:${id}`), sessionId)).toBeNull();
});

// The editor used to PUSH the workout page when it closed, leaving itself underneath:
// Back reopened the editor, whose Cancel pushed the workout page again — a loop whose
// only exits were deleting the workout or killing the app. Leaving now returns to the
// entry that opened it. Each case below walks Back to the History list.
test('Cancel returns to the workout page that opened the editor, and Back then leaves it', async ({ page }) => {
	await openEditor(page);
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}$`));
	await expect(page.getByRole('button', { name: 'Edit workout', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(page).toHaveURL(/\/history$/);
	await expect(page.getByRole('button', { name: /History Editing Fixture/ })).toBeVisible();
});

test('Discard returns the same way, whether asked for by Cancel or by a Back gesture', async ({ page }) => {
	for (const trigger of ['cancel', 'back'] as const) {
		await openEditor(page);
		await page.getByLabel('Workout notes', { exact: true }).fill(`Throw this away (${trigger})`);
		if (trigger === 'cancel') await page.getByRole('button', { name: 'Cancel', exact: true }).click();
		else await page.evaluate(() => history.back());
		const discard = page.getByRole('dialog', { name: 'Discard changes?', exact: true });
		await expect(discard).toBeVisible();
		await discard.getByRole('button', { name: 'Discard changes', exact: true }).click();
		await expect(page).toHaveURL(new RegExp(`/history/${sessionId}$`));
		await expect(page.getByRole('button', { name: 'Edit workout', exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Back', exact: true }).click();
		await expect(page).toHaveURL(/\/history$/);
		expect(await savedSession(page)).toEqual(original);
	}
});

test('Save returns in one step, says so once, and never again on reload', async ({ page }) => {
	await openEditor(page);
	await page.getByLabel('Workout notes', { exact: true }).fill('Saved from the editor');
	await page.getByRole('button', { name: 'Save changes', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/history/${sessionId}$`));
	await expect(page.getByText('Workout updated.', { exact: true })).toBeVisible();
	await expect(page.getByText('Saved from the editor')).toBeVisible();
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(page).toHaveURL(/\/history$/);
	// reopening the workout later does not repeat the confirmation
	await page.getByRole('button', { name: /History Editing Fixture/ }).click();
	await expect(page.getByRole('button', { name: 'Edit workout', exact: true })).toBeVisible();
	await expect(page.getByText('Workout updated.', { exact: true })).toHaveCount(0);
});

test('a set unticked in the editor is removed on save and stops counting', async ({ page }) => {
	await openEditor(page);
	const press = exerciseSection(page, 0);
	await press.getByLabel('Set 2 completed', { exact: true }).uncheck();
	await expect(press.getByText('this set is removed when you save')).toBeVisible();
	await expectSaved(page);
	const saved = await savedSession(page);
	// set 2 (index 1: 8 × 20 kg per side) is gone; nothing unticked is left behind
	expect(saved.exercises[0].sets.map((set) => set.index)).toEqual([0]);
	expect(saved.exercises.flatMap((row) => row.sets).every((set) => set.completed)).toBe(true);
});
