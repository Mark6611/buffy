import { describe, expect, it } from 'vitest';
import type { Exercise, Settings, Template, WorkoutSession } from '$lib/types';
import { mergedMessage, planRestore, replacedMessage, switchesLeftOff, type RestoreFile, type RestoreMode, type StoredData } from './restore';

const OLD = '2026-11-01T10:00:00.000Z';
const MID = '2026-11-10T10:00:00.000Z';
const NEW = '2026-12-01T10:00:00.000Z';
const STARTER = '2000-01-01T00:00:00.000Z';
const NOW = Date.parse('2026-12-24T09:00:00.000Z');

const tpl = (id: string, updatedAt: string | undefined, over: Partial<Template> = {}) =>
	({ id, name: id, exercises: [], groups: [], createdAt: OLD, updatedAt, ...over }) as Template;
const ses = (id: string, updatedAt: string | undefined, over: Partial<WorkoutSession> = {}): WorkoutSession => ({ id, startedAt: OLD, endedAt: MID, exercises: [], updatedAt, ...over });
const exr = (id: string, updatedAt: string | undefined, over: Partial<Exercise> = {}): Exercise => ({
	id, name: id, equipment: 'machine', primaryMuscles: [], secondaryMuscles: [], trackingType: 'weight_reps', loadType: 'total', updatedAt, ...over
});
const device = { defaultRestSec: 90, cloudSyncEnabled: false, writeToHealth: false, readRecoveryFromHealth: true } as Settings;
const phone = (over: Partial<StoredData> = {}): StoredData => ({ exercises: [], templates: [], sessions: [], bodyweights: [], settings: device, ...over });
const file = (over: Partial<RestoreFile> = {}): RestoreFile => ({ exercises: [], templates: [], sessions: [], ...over });
const plan = (mode: RestoreMode, stored: StoredData, f: RestoreFile, restamp = false, loadedInProgress: string[] = []) =>
	planRestore(stored, f, { mode, restamp, nowMs: NOW, loadedInProgress });
const none = { added: 0, updated: 0, kept: 0, deletedHere: 0 };

describe('merge keeps the newer copy', () => {
	it('an edited starter template beats the one a new install came with', () => {
		const p = plan('merge', phone({ templates: [tpl('legs', STARTER)] }), file({ templates: [tpl('legs', OLD, { notes: 'mine' })] }));
		expect(p.templates).toEqual([tpl('legs', OLD, { notes: 'mine' })]);
		expect(p.result.templates).toEqual({ ...none, updated: 1 });
	});

	it('a newer copy on the phone stays, and is counted', () => {
		const p = plan('merge', phone({ templates: [tpl('legs', NEW, { notes: 'later' })] }), file({ templates: [tpl('legs', OLD, { notes: 'before' })] }));
		expect(p.templates).toEqual([]);
		expect(p.result.templates).toEqual({ ...none, kept: 1 });
		expect(p.result.keptTemplates).toEqual(['legs']);
	});

	it('the same record is neither updated nor kept', () => {
		const same = { exercises: [exr('row', STARTER)], templates: [tpl('a', MID)], sessions: [ses('s', MID)] };
		const p = plan('merge', phone(same), file(same));
		expect([p.exercises, p.templates, p.sessions]).toEqual([[], [], []]);
		expect(p.result).toEqual({ exercises: none, templates: none, sessions: none, keptTemplates: [], bodyweights: 0 });
	});

	it('a newer date on the same content is written but not announced', () => {
		const p = plan('merge', phone({ templates: [tpl('a', OLD)] }), file({ templates: [tpl('a', NEW)] }));
		expect(p.templates).toEqual([tpl('a', NEW)]);
		expect(p.result.templates).toEqual(none);
	});

	it('the same date with other content keeps the phone’s, and is not called newer', () => {
		const p = plan('merge', phone({ exercises: [exr('row', STARTER, { defaultRestSec: 90 })] }), file({ exercises: [exr('row', STARTER)] }));
		expect(p.exercises).toEqual([]);
		expect(p.result.exercises).toEqual(none);
	});

	it('the order of the fields is not a difference', () => {
		const { id, ...rest } = tpl('a', OLD);
		expect(plan('merge', phone({ templates: [tpl('a', MID)] }), file({ templates: [{ ...rest, id }] })).result.templates).toEqual(none);
	});

	it('what you deleted here stays deleted, unless the file is newer', () => {
		const stored = phone({ sessions: [ses('gone', MID, { deletedAt: MID }), ses('back', OLD, { deletedAt: OLD })] });
		const p = plan('merge', stored, file({ sessions: [ses('gone', OLD), ses('back', NEW)] }));
		expect(p.sessions).toEqual([ses('back', NEW)]);
		expect(p.result.sessions).toEqual({ ...none, added: 1, deletedHere: 1 });
	});

	it('a deleted record inside a file deletes nothing', () => {
		const p = plan('merge', phone({ sessions: [ses('s', OLD)] }), file({ sessions: [ses('s', NEW, { deletedAt: NEW })] }));
		expect(p.sessions).toEqual([]);
		expect(p.result.sessions).toEqual(none);
	});

	it('body weight is added by id and settings are never touched', () => {
		const at = OLD;
		const p = plan('merge', phone({ bodyweights: [{ id: 'a', at, kg: 80 }] }), file({ bodyweights: [{ id: 'a', at, kg: 99 }, { id: 'b', at, kg: 79 }], settings: { ...device, defaultRestSec: 1 } }));
		expect(p.bodyweights).toEqual([{ id: 'b', at, kg: 79 }]);
		expect(p.settings).toBeNull();
	});
});

describe('measured numbers survive a merge from either side', () => {
	const calories = { kcal: 300, method: 'hr' as const };
	const whoop = { strain: 9, avgHr: 120, maxHr: 160 };

	it('the phone’s newer workout gains what it lacks, and keeps its own date', () => {
		const p = plan('merge', phone({ sessions: [ses('s', NEW, { note: 'edited', whoop })] }), file({ sessions: [ses('s', OLD, { calories, whoop: { ...whoop, strain: 1 } })] }));
		expect(p.sessions).toEqual([ses('s', NEW, { note: 'edited', whoop, calories })]);
		expect(p.result.sessions).toEqual({ ...none, updated: 1 });
	});

	it('the file’s newer workout keeps what only the phone had', () => {
		const p = plan('merge', phone({ sessions: [ses('s', OLD, { calories })] }), file({ sessions: [ses('s', NEW, { note: 'edited' })] }));
		expect(p.sessions).toEqual([ses('s', NEW, { note: 'edited', calories })]);
	});

	it('not when the workout’s times were changed: they were measured between the old ones', () => {
		const p = plan('merge', phone({ sessions: [ses('s', NEW, { endedAt: NEW })] }), file({ sessions: [ses('s', OLD, { calories })] }));
		expect(p.sessions).toEqual([]);
		expect(p.result.sessions).toEqual({ ...none, kept: 1 });
	});
});

describe('files from before change dates', () => {
	it('a record is as old as the last thing known about it', () => {
		const p = plan('replace', phone(), file({
			exercises: [exr('row', undefined)],
			templates: [tpl('a', undefined)],
			sessions: [ses('done', undefined), ses('open', undefined, { endedAt: undefined })]
		}));
		expect(p.exercises[0].updatedAt).toBe(STARTER);
		expect(p.templates[0].updatedAt).toBe(OLD);
		expect(p.sessions.map((s) => s.updatedAt)).toEqual([MID, OLD]);
	});

	it('nothing known at all still gives a date: My Templates leaves out records without one', () => {
		const p = plan('replace', phone(), file({ templates: [tpl('a', undefined, { createdAt: '' }), tpl('b', 'yesterday', { createdAt: 'x' })] }));
		expect(p.templates.map((t) => t.updatedAt)).toEqual([STARTER, STARTER]);
	});

	it('a file with no templates or body weight at all restores', () => {
		const p = plan('replace', phone(), { exercises: [], sessions: [ses('s', OLD)] });
		expect([p.templates, p.bodyweights, p.settings]).toEqual([[], [], null]);
	});
});

describe('replace', () => {
	it('keeps the file’s dates', () => {
		const p = plan('replace', phone({ templates: [tpl('mine', NEW)] }), file({ templates: [tpl('a', OLD), tpl('b', MID)] }));
		expect(p.templates).toEqual([tpl('a', OLD), tpl('b', MID)]);
		expect(p.result.templates).toEqual({ ...none, added: 2 });
	});

	it('with iCloud sync on is dated now, in the same order', () => {
		const p = plan('replace', phone(), file({ templates: [tpl('b', MID), tpl('c', NEW), tpl('a2', OLD), tpl('a1', OLD)] }), true);
		const newestFirst = [...p.templates].sort((x, y) => (x.updatedAt < y.updatedAt ? 1 : -1));
		// a2 and a1 were changed at the same time: the file's order is the one that was on screen
		expect(newestFirst.map((t) => t.id)).toEqual(['c', 'b', 'a2', 'a1']);
		expect(p.templates.every((t) => Date.parse(t.updatedAt) >= NOW)).toBe(true);
	});

	it('an id that is in the file twice comes back once, as the newer', () => {
		const p = plan('replace', phone(), file({ sessions: [ses('s', NEW, { note: 'newer' }), ses('s', OLD)] }));
		expect(p.sessions).toEqual([ses('s', NEW, { note: 'newer' })]);
		expect(p.result.sessions.added).toBe(1);
	});

	it('puts back an exercise Buffy comes with that the file is too old to have', () => {
		const starters = [exr('row', STARTER), exr('rower', STARTER)];
		const f = file({ exercises: [exr('row', OLD, { setupNote: 'mine' })] });
		const p = planRestore(phone(), f, { mode: 'replace', restamp: false, nowMs: NOW, starters });
		expect(p.exercises).toEqual([exr('row', OLD, { setupNote: 'mine' }), exr('rower', STARTER)]);
	});

	it('takes the file’s settings but this phone’s own switches', () => {
		const p = plan('replace', phone(), file({ settings: { ...device, defaultRestSec: 45, cloudSyncEnabled: true, writeToHealth: true, readRecoveryFromHealth: false } }));
		expect(p.settings).toEqual({ ...device, defaultRestSec: 45 });
	});
});

describe('a bodyweight exercise the old form saved as weighted', () => {
	const dips = exr('c-dips', OLD, { equipment: 'bodyweight', loadType: 'total' });
	const lifted = ses('s', OLD, { exercises: [{ exerciseId: 'c-dips', sets: [{ index: 0, completed: true, weight: 10, reps: 5 }] }] });

	it('comes back as reps only', () => {
		for (const mode of ['merge', 'replace'] as const) expect(plan(mode, phone(), file({ exercises: [dips] })).exercises[0].loadType).toBe('bodyweight');
	});

	it('stays weighted when a kg was ever logged, planned, or is in the workout now', () => {
		const planned = tpl('t', OLD, { exercises: [{ exerciseId: 'c-dips', plannedSets: [{ targetWeight: 5 }] }] });
		expect(plan('replace', phone(), file({ exercises: [dips], sessions: [lifted] })).exercises[0].loadType).toBe('total');
		expect(plan('replace', phone(), file({ exercises: [dips], templates: [planned] })).exercises[0].loadType).toBe('total');
		expect(plan('merge', phone({ sessions: [lifted] }), file({ exercises: [dips] })).exercises[0].loadType).toBe('total');
		expect(plan('merge', phone(), file({ exercises: [dips] }), false, ['c-dips']).exercises[0].loadType).toBe('total');
	});
});

describe('what the Backup screen says', () => {
	const result = { exercises: none, templates: none, sessions: none, keptTemplates: [], bodyweights: 0 };

	it('names what was added, updated, kept and left out', () => {
		expect(mergedMessage({
			exercises: { ...none, added: 1 },
			templates: { added: 1, updated: 4, kept: 1, deletedHere: 0 },
			sessions: { added: 2, updated: 0, kept: 3, deletedHere: 2 },
			keptTemplates: ['Chest Tricep'],
			bodyweights: 1
		})).toBe(
			'Merged: added 2 workouts, 1 template, 1 exercise and 1 body-weight entry; updated 4 templates. Kept 3 workouts and Chest Tricep: saved here later than in the file. Left out 2 workouts you deleted here. What was left out and your settings only come back with Replace.'
		);
	});

	it('counts the kept templates when there are many, or one has no name', () => {
		const many = { ...result, templates: { ...none, kept: 4 }, keptTemplates: ['A', 'B', 'C', 'D'] };
		expect(mergedMessage(many)).toContain('Kept 4 templates: saved here later');
		expect(mergedMessage({ ...result, templates: { ...none, kept: 1 }, keptTemplates: [''] })).toContain('Kept 1 template: saved here later');
	});

	it('says so when there was nothing new', () => {
		expect(mergedMessage(result)).toBe('Merged. Nothing in that file was new. Settings only come back with Replace.');
	});

	it('a replace says what was loaded', () => {
		expect(replacedMessage({ ...result, sessions: { ...none, added: 214 }, templates: { ...none, added: 1 }, bodyweights: 2 })).toBe('Replaced. Loaded 214 workouts, 1 template and 2 body-weight entries.');
	});

	it('and that the switches of this phone did not come back, when the file had one on', () => {
		expect(switchesLeftOff({ ...device, writeToHealth: true }, { ...device, writeToHealth: false })).toBe(true);
		expect(switchesLeftOff({ ...device, writeToHealth: true }, { ...device, writeToHealth: true })).toBe(false);
		expect(switchesLeftOff({ ...device, writeToHealth: false }, { ...device, writeToHealth: true })).toBe(false);
		expect(switchesLeftOff(undefined, device)).toBe(false); // a file without settings
		expect(replacedMessage(result, true)).toBe('Replaced. Loaded 0 workouts and 0 templates. iCloud sync and the Apple Health switches are this phone’s own: check them in Settings.');
	});
});
