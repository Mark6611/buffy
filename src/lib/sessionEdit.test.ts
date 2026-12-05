import { afterEach, describe, expect, it } from 'vitest';
import {
	appendSessionEditSet, createSessionEditDraft, createSessionEditExercise,
	isSessionEditDraft, resetDraftTimesForZone, sessionEditFingerprint, sessionTimeToLocal, validateSessionEdit,
	type SessionEditDraft
} from './sessionEdit';
import type { Exercise, WorkoutSession } from './types';

const exercise: Exercise = {
	id: 'squat', name: 'Squat', equipment: 'barbell', trackingType: 'weight_reps',
	loadType: 'total', primaryMuscles: [], secondaryMuscles: [], defaultTargetReps: 5
};
const hold: Exercise = { ...exercise, id: 'plank', trackingType: 'time_hold', loadType: 'bodyweight', defaultTargetDurationSec: 30 };
const cardio: Exercise = { ...exercise, id: 'row', trackingType: 'cardio', cardioMetric: 'distance' };
const catalog = { squat: exercise, plank: hold, row: cardio };
const now = Date.parse('2026-09-08T10:00:00Z');
function session(): WorkoutSession {
	return {
		id: 'workout', title: 'Leg day', note: 'A good day', sourceTemplateId: 'template',
		startedAt: '2026-09-07T01:00:17.234Z', endedAt: '2026-09-07T02:00:24.567Z',
		updatedAt: '2026-09-07T02:00:30Z', calories: { kcal: 200, method: 'met' },
		exercises: [{ exerciseId: 'squat', groupId: 'superset', setupNote: 'Rack 3', sets: [
			{ index: 0, completed: true, weight: 20, reps: 5, restTakenSec: 91, perSide: false },
			{ index: 3, completed: true, weight: 80, reps: 5, rpe: 8, note: 'Depth good' },
			{ index: 4, completed: false, weight: 80, reps: 5 }
		] }]
	};
}
function edit(original: WorkoutSession, change: (draft: SessionEditDraft) => void): WorkoutSession {
	const draft = createSessionEditDraft(original);
	change(draft);
	const result = validateSessionEdit(original, draft, catalog, now);
	expect(result).toEqual({ ok: true, session: expect.any(Object) });
	if (!result.ok) throw new Error(JSON.stringify(result.errors));
	return result.session;
}

describe('finished workout draft preservation', () => {
	it('round trips a workout exactly without mutating any original rows', () => {
		const original = session();
		const snapshot = structuredClone(original);
		const draft = createSessionEditDraft(original);
		expect(validateSessionEdit(original, draft, catalog, now)).toEqual({ ok: true, session: original });
		draft.exercises[0].sets[0].weight = '999';
		draft.exercises.splice(0, 1);
		expect(original).toEqual(snapshot);
	});
	it('changes only the requested field, preserving unknown metadata and incomplete sets', () => {
		const original = session();
		Object.assign(original, { legacySession: { value: 'keep' } });
		Object.assign(original.exercises[0], { legacyRow: 4 });
		Object.assign(original.exercises[0].sets[1], { legacySet: 'keep' });
		const updated = edit(original, (draft) => { draft.exercises[0].sets[1].weight = '82.5'; });
		const expected = structuredClone(original);
		expected.exercises[0].sets[1].weight = 82.5;
		expect(updated).toEqual(expected);
		expect(original.exercises[0].sets[1].weight).toBe(80);
	});
	it('preserves exact milliseconds and offsets when local minute inputs are untouched', () => {
		const original = session();
		original.startedAt = '2026-09-07T08:00:17.234+07:00';
		const updated = edit(original, (draft) => { draft.title = '  Better title  '; });
		expect(updated.title).toBe('Better title');
		expect(updated.startedAt).toBe(original.startedAt);
		expect(updated.endedAt).toBe(original.endedAt);
		expect(updated.calories).toEqual(original.calories);
	});
	it('preserves missing and null legacy measurements while editing another field', () => {
		const original = session();
		delete original.exercises[0].sets[0].reps;
		Object.assign(original.exercises[0].sets[0], { weight: null });
		const updated = edit(original, (draft) => { draft.title = 'Correct name'; });
		expect(updated.exercises).toEqual(original.exercises);
	});
	it('keeps deleted-library exercises editable without changing their metadata', () => {
		const original = session();
		original.exercises[0].exerciseId = 'deleted-exercise';
		const updated = edit(original, (draft) => { draft.exercises[0].sets[0].note = 'Recorded on old machine'; });
		expect(updated.exercises[0].exerciseId).toBe('deleted-exercise');
		expect(updated.exercises[0].sets[0].note).toBe('Recorded on old machine');
	});
	it('allows clearing optional notes and RPE without converting them to zero', () => {
		const updated = edit(session(), (draft) => {
			draft.note = '';
			draft.exercises[0].sets[1].note = '  ';
			draft.exercises[0].sets[1].rpe = '';
		});
		expect(updated).not.toHaveProperty('note');
		expect(updated.exercises[0].sets[1]).not.toHaveProperty('note');
		expect(updated.exercises[0].sets[1]).not.toHaveProperty('rpe');
	});
	it('does not renumber after removal and never reuses the removed set index', () => {
		const updated = edit(session(), (draft) => {
			draft.exercises[0].sets.splice(1, 2);
			appendSessionEditSet(draft.exercises[0], exercise);
		});
		expect(updated.exercises[0].sets.map((set) => set.index)).toEqual([0, 5]);
		expect(updated.exercises[0].sets[1]).toMatchObject({ completed: true, weight: 20, reps: 5 });
		expect(updated.exercises[0].sets[1]).not.toHaveProperty('restTakenSec');
	});
	it('allows a new exercise with measurements and leaves its template link alone', () => {
		const original = session();
		const updated = edit(original, (draft) => { draft.exercises.push(createSessionEditExercise(hold)); });
		expect(updated.exercises[1]).toMatchObject({ exerciseId: 'plank', sets: [{ index: 0, completed: true, durationSec: 30 }] });
		expect(updated.sourceTemplateId).toBe(original.sourceTemplateId);
	});
	it('accepts seconds or m:ss for hold, cardio and rest', () => {
		const updated = edit(session(), (draft) => {
			const holdRow = createSessionEditExercise(hold);
			holdRow.sets[0].durationSec = '1:30';
			holdRow.sets[0].restTakenSec = '0:45';
			const cardioRow = createSessionEditExercise(cardio);
			cardioRow.sets[0].timeSec = '12:05';
			cardioRow.sets[0].distanceMeters = '2000';
			draft.exercises.push(holdRow, cardioRow);
		});
		expect(updated.exercises[1].sets[0]).toMatchObject({ durationSec: 90, restTakenSec: 45 });
		expect(updated.exercises[2].sets[0]).toMatchObject({ timeSec: 725, distanceMeters: 2000 });
	});
});

describe('finished workout validation', () => {
	it.each(['-10', 'NaN', 'Infinity', '0x20', '1e3', '5 kg'])('rejects invalid weight %s without changing the original', (weight) => {
		const original = session();
		const before = structuredClone(original);
		const draft = createSessionEditDraft(original);
		draft.exercises[0].sets[0].weight = weight;
		expect(validateSessionEdit(original, draft, catalog, now)).toEqual({ ok: false, errors: { 'exercises/e:0/e:0/s:0/weight': expect.any(String) } });
		expect(original).toEqual(before);
	});
	it.each(['2.5', '0', ''])('rejects invalid edited reps %s', (reps) => {
		const draft = createSessionEditDraft(session());
		draft.exercises[0].sets[0].reps = reps;
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
	});
	it('permits zero weight and decimal RPE inside its supported range', () => {
		const updated = edit(session(), (draft) => { draft.exercises[0].sets[0].weight = '0'; draft.exercises[0].sets[0].rpe = '7.5'; });
		expect(updated.exercises[0].sets[0]).toMatchObject({ weight: 0, rpe: 7.5 });
	});
	it.each(['5.5', '10.5'])('rejects out of range RPE %s', (rpe) => {
		const draft = createSessionEditDraft(session());
		draft.exercises[0].sets[0].rpe = rpe;
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
	});
	it('requires measurements when a previously uncompleted set is marked complete', () => {
		const original = session();
		delete original.exercises[0].sets[2].reps;
		const draft = createSessionEditDraft(original);
		draft.exercises[0].sets[2].completed = true;
		expect(validateSessionEdit(original, draft, catalog, now).ok).toBe(false);
	});
	it('rejects invalid m:ss input and missing new cardio distance', () => {
		const draft = createSessionEditDraft(session());
		const row = createSessionEditExercise(cardio);
		row.sets[0].timeSec = '1:90';
		draft.exercises.push(row);
		const result = validateSessionEdit(session(), draft, catalog, now);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(Object.keys(result.errors)).toHaveLength(2);
	});
	it('rejects empty exercises and empty workout', () => {
		const draft = createSessionEditDraft(session());
		draft.exercises[0].sets = [];
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
		draft.exercises = [];
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
	});
	it('rejects silent renumbering and new sets reusing deleted original indices', () => {
		const draft = createSessionEditDraft(session());
		draft.exercises[0].sets[1].index = 1;
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
		draft.exercises[0].sets.splice(1, 1);
		appendSessionEditSet(draft.exercises[0], exercise);
		draft.exercises[0].sets.at(-1)!.index = 3;
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
	});
});

describe('local workout times', () => {
	const originalTz = process.env.TZ;
	// Assigning undefined to process.env stores the STRING "undefined", which Node reads
	// as UTC for the rest of the worker — delete the variable to really restore it.
	afterEach(() => {
		if (originalTz === undefined) delete process.env.TZ;
		else process.env.TZ = originalTz;
	});
	it('converts Thai local wall time to the correct UTC instant and clears stale health', () => {
		process.env.TZ = 'Asia/Bangkok';
		expect(sessionTimeToLocal('2026-09-07T01:00:17.234Z')).toBe('2026-09-07T08:00:17');
		const updated = edit(session(), (draft) => { draft.startedAtLocal = '2026-09-07T08:15'; });
		expect(updated.startedAt).toBe('2026-09-07T01:15:00.000Z');
		expect(updated).not.toHaveProperty('calories');
	});
	it('accepts a workout across midnight and rejects end before start', () => {
		process.env.TZ = 'Asia/Bangkok';
		const original = session();
		const draft = createSessionEditDraft(original);
		draft.startedAtLocal = '2026-09-06T23:45';
		draft.endedAtLocal = '2026-09-07T00:20';
		expect(validateSessionEdit(original, draft, catalog, now).ok).toBe(true);
		draft.endedAtLocal = '2026-09-06T23:40';
		expect(validateSessionEdit(original, draft, catalog, now)).toEqual({ ok: false, errors: { endedAtLocal: expect.any(String) } });
	});
	it.each(['2026-02-30T08:00', '2026-09-07T25:00', 'not-a-date', ''])('rejects nonexistent or malformed dates: %s', (date) => {
		const draft = createSessionEditDraft(session());
		draft.startedAtLocal = date;
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
	});
	it('rejects a nonexistent daylight-saving local time', () => {
		process.env.TZ = 'America/New_York';
		const draft = createSessionEditDraft(session());
		draft.startedAtLocal = '2026-03-08T02:30';
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
	});
	it('rejects newly entered future times but leaves existing clock-skewed records editable', () => {
		process.env.TZ = 'UTC';
		const draft = createSessionEditDraft(session());
		draft.endedAtLocal = '2026-09-09T02:00';
		expect(validateSessionEdit(session(), draft, catalog, now).ok).toBe(false);
		const original = session();
		original.startedAt = '2026-09-10T01:00:00Z';
		original.endedAt = '2026-09-10T02:00:00Z';
		expect(edit(original, (input) => { input.note = 'Correct note'; }).note).toBe('Correct note');
	});
});

describe('draft cache and optimistic conflict identity', () => {
	it('recognizes valid drafts and rejects corrupted nested values', () => {
		const draft = createSessionEditDraft(session());
		expect(isSessionEditDraft(draft)).toBe(true);
		for (const value of [null, {}, { ...draft, exercises: [null] }, { ...draft, exercises: [{ ...draft.exercises[0], sets: [null] }] }]) expect(isSessionEditDraft(value)).toBe(false);
		Object.assign(draft.exercises[0].sets[0], { weight: 40 });
		expect(isSessionEditDraft(draft)).toBe(false);
	});
	it('ignores health backfill and timestamp-only writes but catches notes, sets and tombstones', () => {
		const original = session();
		expect(sessionEditFingerprint({ ...original, updatedAt: 'later', calories: { kcal: 500, method: 'hr' } })).toBe(sessionEditFingerprint(original));
		for (const changed of [{ ...original, note: 'Cloud note' }, { ...original, deletedAt: 'deleted' }, edit(original, (draft) => { draft.exercises[0].sets[0].reps = '6'; })]) expect(sessionEditFingerprint(changed)).not.toBe(sessionEditFingerprint(original));
	});
	it('ignores object property insertion order', () => {
		const original = session();
		const reverse = Object.fromEntries(Object.entries(original).reverse()) as unknown as WorkoutSession;
		expect(sessionEditFingerprint(reverse)).toBe(sessionEditFingerprint(original));
	});
});

describe('sets unticked in the editor', () => {
	it('drops a set unticked in this edit, as finishing would have, and keeps an old unticked record', () => {
		const original = session();
		const updated = edit(original, (draft) => { draft.exercises[0].sets[1].completed = false; });
		// index 3 was done and is now unticked → gone; index 4 was stored unticked → untouched
		expect(updated.exercises[0].sets.map((set) => [set.index, set.completed])).toEqual([[0, true], [4, false]]);
		expect(original.exercises[0].sets).toHaveLength(3);
	});
	it('drops a set that was added and left unticked, and an exercise that ends up with none', () => {
		const original = session();
		original.exercises.push({ exerciseId: 'plank', sets: [{ index: 0, completed: true, durationSec: 45 }] });
		const updated = edit(original, (draft) => {
			appendSessionEditSet(draft.exercises[0], exercise);
			draft.exercises[0].sets.at(-1)!.completed = false;
			draft.exercises[1].sets[0].completed = false;
		});
		expect(updated.exercises.map((row) => row.exerciseId)).toEqual(['squat']);
		expect(updated.exercises[0].sets.map((set) => set.index)).toEqual([0, 3, 4]);
	});
	it('refuses a save that would leave no completed set at all', () => {
		const original = session();
		const draft = createSessionEditDraft(original);
		draft.exercises[0].sets[0].completed = false;
		draft.exercises[0].sets[1].completed = false;
		expect(validateSessionEdit(original, draft, catalog, now)).toEqual({ ok: false, errors: { exercises: expect.stringContaining('at least one completed set') } });
	});
});

describe('times that were not edited', () => {
	it('treats a value handed back without its seconds as untouched', () => {
		const original = session();
		const updated = edit(original, (draft) => {
			// what a native picker that cannot show seconds returns for 01:00:17
			draft.startedAtLocal = draft.startedAtLocal.slice(0, 16);
			draft.endedAtLocal = draft.endedAtLocal.slice(0, 16);
			draft.note = 'only the note changed';
		});
		expect(updated.startedAt).toBe(original.startedAt);
		expect(updated.endedAt).toBe(original.endedAt);
		expect(updated.calories).toEqual(original.calories); // same window → health kept
	});
	it('but seconds that were typed are an edit, even within the same minute', () => {
		const original = session(); // started …:17.234, finished …:24.567
		const start = sessionTimeToLocal(original.startedAt);
		const updated = edit(original, (draft) => { draft.startedAtLocal = `${start.slice(0, 16)}:45`; });
		expect(updated.startedAt).not.toBe(original.startedAt);
		expect(new Date(updated.startedAt).getSeconds()).toBe(45);
		expect(updated.calories).toBeUndefined(); // the window moved: health no longer describes it
		// ":00" is what a picker without seconds appends — still untouched
		const zeroed = edit(original, (draft) => { draft.startedAtLocal = `${start.slice(0, 16)}:00`; draft.note = 'n'; });
		expect(zeroed.startedAt).toBe(original.startedAt);
	});
	it('lets a record whose finish is not after its start be corrected without touching its times', () => {
		const original = session();
		original.endedAt = original.startedAt;
		const updated = edit(original, (draft) => { draft.note = 'fixed the note'; });
		expect(updated.note).toBe('fixed the note');
		expect(updated.endedAt).toBe(original.endedAt);
		// but a time the user does set is still checked
		const draft = createSessionEditDraft(original);
		draft.endedAtLocal = sessionTimeToLocal('2026-09-06T23:00:00.000Z');
		expect(validateSessionEdit(original, draft, catalog, now)).toEqual({ ok: false, errors: { endedAtLocal: expect.any(String) } });
	});
});

describe('a draft recovered in another time zone', () => {
	it('keeps the recovered edits but takes the stored times, so nothing moves', () => {
		const original = session();
		const recovered = createSessionEditDraft(original);
		recovered.note = 'typed before the flight';
		recovered.startedAtLocal = '2026-09-07T08:00:17'; // Bangkok wall clock, cached there
		expect(resetDraftTimesForZone(recovered, original, 'Asia/Bangkok', 'Asia/Kuala_Lumpur')).toBe(true);
		expect(recovered.startedAtLocal).toBe(sessionTimeToLocal(original.startedAt));
		expect(recovered.note).toBe('typed before the flight');
		const result = validateSessionEdit(original, recovered, catalog, now);
		expect(result.ok && result.session.startedAt).toBe(original.startedAt);
	});
	it('leaves the draft alone in the same zone, and resets one cached without a zone', () => {
		const original = session();
		const recovered = createSessionEditDraft(original);
		recovered.startedAtLocal = '2026-09-07T07:00';
		expect(resetDraftTimesForZone(recovered, original, 'Asia/Bangkok', 'Asia/Bangkok')).toBe(false);
		expect(recovered.startedAtLocal).toBe('2026-09-07T07:00');
		expect(resetDraftTimesForZone(recovered, original, undefined, 'Asia/Bangkok')).toBe(true);
	});
});

describe('the gym a workout was done at', () => {
	it('sets, re-spells and clears it, and leaves it alone when untouched', () => {
		const original = session();
		expect('gym' in edit(original, (draft) => { draft.note = 'x'; })).toBe(false);
		const tagged = edit(original, (draft) => { draft.gym = '  Jetts   Asok '; });
		expect(tagged.gym).toBe('Jetts Asok');
		expect(tagged.calories).toEqual(original.calories); // not a time change: health kept
		const cleared = edit({ ...original, gym: 'Jetts Asok' }, (draft) => { draft.gym = '   '; });
		expect('gym' in cleared).toBe(false);
		expect(edit({ ...original, gym: 'Jetts Asok' }, (draft) => { draft.note = 'x'; }).gym).toBe('Jetts Asok');
	});
	it('is part of the conflict fingerprint and of a valid cached draft', () => {
		const original = session();
		expect(sessionEditFingerprint({ ...original, gym: 'Home' })).not.toBe(sessionEditFingerprint(original));
		const draft = createSessionEditDraft(original);
		expect(isSessionEditDraft(draft)).toBe(true);
		const { gym: _gym, ...withoutGym } = draft;
		expect(isSessionEditDraft(withoutGym)).toBe(true); // a draft cached before the field existed is kept
		expect(isSessionEditDraft({ ...draft, gym: 5 })).toBe(false);
	});
});

describe('warm-up sets in the editor', () => {
	it('marks and unmarks a set, changes nothing else, and leaves no key behind', () => {
		const original = session();
		const marked = edit(original, (draft) => { draft.exercises[0].sets[0].warmup = true; });
		expect(marked.exercises[0].sets[0]).toEqual({ ...original.exercises[0].sets[0], kind: 'warmup' });
		expect(marked.exercises[0].sets[1]).toEqual(original.exercises[0].sets[1]);
		const back = edit(marked, (draft) => { draft.exercises[0].sets[0].warmup = false; });
		expect('kind' in back.exercises[0].sets[0]).toBe(false);
		expect(createSessionEditDraft(marked).exercises[0].sets.map((s) => s.warmup)).toEqual([true, false, false]);
	});
	it('keeps a stored warm-up when a draft cached before the field existed is saved', () => {
		const original = session();
		original.exercises[0].sets[0].kind = 'warmup';
		const draft = createSessionEditDraft(original);
		draft.note = 'edited';
		for (const set of draft.exercises[0].sets) delete (set as { warmup?: boolean }).warmup;
		expect(isSessionEditDraft(draft)).toBe(true);
		const result = validateSessionEdit(original, draft, catalog, now);
		expect(result.ok && result.session.exercises[0].sets[0].kind).toBe('warmup');
	});
	it('a new set is a working set, whatever came before it', () => {
		const original = session();
		original.exercises[0].sets.forEach((s) => (s.kind = 'warmup'));
		const draft = createSessionEditDraft(original);
		appendSessionEditSet(draft.exercises[0], exercise);
		expect(draft.exercises[0].sets.at(-1)!.warmup).toBe(false);
	});
});

