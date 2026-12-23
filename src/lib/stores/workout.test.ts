// Workout store: wall-clock rest timer + persist/restore resume semantics.
// The timers must survive app backgrounding (iOS freezes JS timers) and full
// restarts (WebView purge) — these tests simulate both by jumping the system
// clock without ticking intervals, exactly what suspension looks like to JS.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Exercise, LoggedSet, Template, WorkoutSession } from '$lib/types';

const h = vi.hoisted(() => {
	const upserted: unknown[] = [];
	const exercises: Exercise[] = [];
	const template: { value: unknown } = { value: undefined };
	const lastSession: { value: unknown } = { value: undefined };
	const upsertError: { value: Error | null } = { value: null };
	const calls = {
		cancelRestEndAlert: 0,
		haptics: 0,
		mediumHaptics: 0,
		scheduled: [] as { atMs: number; label?: string }[],
		holdScheduled: [] as { atMs: number; label?: string }[],
		holdCancels: 0
	};
	// what the Lock Screen did while the app was away, and what the app last told it
	const pendingEvents: { value: unknown[] } = { value: [] };
	const liveSyncs: unknown[] = [];
	const liveEnds = { count: 0 };
	return {
		upserted,
		exercises,
		template,
		lastSession,
		upsertError,
		calls,
		pendingEvents,
		liveSyncs,
		liveEnds,
		repo: {
			listExercises: async () => exercises,
			lastSessionForExercise: async () => lastSession.value,
			getTemplate: async () => template.value,
			upsertSession: async (s: unknown) => {
				if (upsertError.value) throw upsertError.value;
				upserted.push(s);
			}
		},
		settings: {
			current: { defaultRestSec: 90, hapticAtRestEnd: false, autoProgression: false },
			load: async () => {}
		}
	};
});
vi.mock('$lib/db', () => ({ getRepository: () => h.repo, ensureSeeded: async () => {} }));
vi.mock('$lib/stores/settings.svelte', () => ({ settings: h.settings }));
vi.mock('$lib/native', () => ({
	haptic: async (kind?: string) => {
		if (kind === 'double') h.calls.haptics++; // the end of a rest: two buzzes, only ever this
		if (kind === 'heavy') h.calls.haptics++; // a timed hold's target
		if (kind === 'medium') h.calls.mediumHaptics++; // a logged set
	},
	scheduleHoldTargetAlert: async (atMs: number, label?: string) => {
		h.calls.holdScheduled.push({ atMs, label });
	},
	cancelHoldTargetAlert: async () => {
		h.calls.holdCancels++;
	},
	isNative: false,
	keepAwake: async () => {},
	allowSleep: async () => {},
	reacquireWakeLock: async () => {},
	scheduleRestEndAlert: async (atMs: number, label?: string) => {
		h.calls.scheduled.push({ atMs, label });
	},
	cancelRestEndAlert: async () => {
		h.calls.cancelRestEndAlert++;
	},
	syncWorkoutLiveActivity: async (state: unknown) => {
		h.liveSyncs.push(state);
	},
	endWorkoutLiveActivity: async () => {
		h.liveEnds.count++;
	},
	consumeWorkoutLiveEvents: async () => {
		const v = h.pendingEvents.value;
		h.pendingEvents.value = []; // consumed, same contract as the native side
		return v;
	},
	onWorkoutLiveEvents: async () => {}
}));

import { workout } from '$lib/stores/workout.svelte';
import { nextOpenSet } from '$lib/workoutNow';
import { isSkippedWarmup } from '$lib/setKind';

const RESUME_KEY = 'buffy:activeWorkout';
const BASE = new Date('2026-06-12T10:00:00Z').getTime();

const press: Exercise = {
	id: 'press',
	name: 'Dumbbell Shoulder Press',
	equipment: 'dumbbell',
	primaryMuscles: ['Shoulders'],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'per_side',
	defaultTargetReps: 10,
	weightStep: 1,
	defaultRestSec: 60
};

let backing: Map<string, string>;

/** Advance the wall clock with NO interval ticks — what iOS suspension looks
 *  like to JS — then sync nowMs the way the visibilitychange handler does. */
function jumpClock(sec: number) {
	vi.setSystemTime(Date.now() + sec * 1000);
	workout.nowMs = Date.now();
}

/** Flush the microtask chain of the store's detached async fetches —
 *  restore()'s hydrateMeta and the add/swap hydrateSuggestionFor + primer. */
async function flush() {
	for (let i = 0; i < 6; i++) await Promise.resolve();
}

function resumeSnapshot(over: Record<string, unknown> = {}) {
	const session: WorkoutSession = {
		id: 'sess-1',
		startedAt: new Date(BASE - 10 * 60 * 1000).toISOString(), // started 10 min ago
		sourceTemplateId: 'shoulder-core',
		title: 'Shoulder Core',
		exercises: [
			{
				exerciseId: 'press',
				groupId: null,
				sets: [
					{ index: 0, completed: true, reps: 10, weight: 12, perSide: true },
					{ index: 1, completed: false, reps: 10, weight: 12, perSide: true }
				]
			}
		]
	};
	return {
		session,
		plannedRest: [[60, 60]],
		activeEx: 0,
		activeSet: 1,
		restRunning: true,
		restSeedSec: 60,
		restForSet: { ex: 0, set: 0 },
		restStartedAtMs: BASE - 90 * 1000, // rest began 90s ago
		restAccumSec: 0,
		...over
	};
}

/** A finished session in history, yesterday, every set completed unless the
 *  caller says otherwise. The shared fixture for the "last time" readout and the
 *  add/swap primer — three copies of this literal used to drift independently. */
function prevSession(sets: Partial<LoggedSet>[], exerciseId = 'press'): WorkoutSession {
	return {
		id: 'prev',
		startedAt: new Date(BASE - 86_400_000).toISOString(),
		endedAt: new Date(BASE - 86_400_000 + 3_600_000).toISOString(),
		sourceTemplateId: null,
		title: 'prev',
		exercises: [
			{
				exerciseId,
				groupId: null,
				sets: sets.map((st, i) => ({ index: i, completed: true, ...st }))
			}
		]
	};
}

beforeEach(() => {
	vi.useFakeTimers({ now: BASE });
	backing = new Map();
	globalThis.localStorage = {
		getItem: (k: string) => backing.get(k) ?? null,
		setItem: (k: string, v: string) => void backing.set(k, String(v)),
		removeItem: (k: string) => void backing.delete(k),
		clear: () => backing.clear(),
		key: (i: number) => [...backing.keys()][i] ?? null,
		get length() {
			return backing.size;
		}
	} as Storage;
	h.exercises.length = 0;
	h.exercises.push(press);
	h.upserted.length = 0;
	h.template.value = undefined;
	h.lastSession.value = undefined;
	h.upsertError.value = null;
	h.calls.cancelRestEndAlert = 0;
	h.calls.haptics = 0;
	h.calls.mediumHaptics = 0;
	h.calls.scheduled.length = 0;
	h.calls.holdScheduled.length = 0;
	h.calls.holdCancels = 0;
	h.pendingEvents.value = [];
	h.liveSyncs.length = 0;
	h.liveEnds.count = 0;
	h.settings.current.autoProgression = false;
	h.settings.current.hapticAtRestEnd = false;
});

afterEach(() => {
	workout.cancel();
	vi.useRealTimers();
});

describe('the buzz at the end of a rest', () => {
	/** Out of sight and back, as WKWebView sees it: visibilityState flips, then the event. */
	function setVisible(visible: boolean) {
		vi.stubGlobal('document', { visibilityState: visible ? 'visible' : 'hidden', addEventListener: () => {} });
	}
	afterEach(() => vi.unstubAllGlobals());
	function rest60() {
		h.settings.current.hapticAtRestEnd = true;
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0); // 60 s rest
	}

	it('buzzes once when the rest runs out with the app open', () => {
		rest60();
		vi.advanceTimersByTime(59_000);
		expect(h.calls.haptics).toBe(0);
		vi.advanceTimersByTime(5_000);
		expect(h.calls.haptics).toBe(1);
		vi.advanceTimersByTime(30_000);
		expect(h.calls.haptics).toBe(1);
	});
	it('does not buzz again on coming back after the OS alert went off — timer first', () => {
		rest60();
		vi.advanceTimersByTime(10_000);
		setVisible(false);
		workout.visibilityChanged(); // the alert is handed to the OS…
		expect(h.calls.scheduled).toHaveLength(1);
		jumpClock(5 * 60); // …suspended: no ticks while it went off
		setVisible(true);
		vi.advanceTimersByTime(1_000); // the resumed timer can run before visibilitychange
		workout.visibilityChanged();
		vi.advanceTimersByTime(3_000);
		expect(workout.restElapsedSec).toBeGreaterThan(60);
		expect(h.calls.haptics).toBe(0);
	});
	it('does not buzz again on coming back after the OS alert went off — event first', () => {
		rest60();
		setVisible(false);
		workout.visibilityChanged();
		jumpClock(5 * 60);
		setVisible(true);
		workout.visibilityChanged();
		vi.advanceTimersByTime(3_000);
		expect(h.calls.haptics).toBe(0);
	});
	it('still buzzes when the app came back before the rest ran out', () => {
		rest60();
		setVisible(false);
		workout.visibilityChanged();
		jumpClock(30); // away for half of it: the OS alert never went off
		setVisible(true);
		workout.visibilityChanged();
		vi.advanceTimersByTime(40_000);
		expect(h.calls.haptics).toBe(1);
	});
	it('still buzzes after a stall in the foreground (a confirm() dialog), if late', () => {
		rest60();
		vi.advanceTimersByTime(10_000);
		jumpClock(5 * 60); // the page never left the screen: nothing was handed to the OS
		vi.advanceTimersByTime(1_000);
		expect(h.calls.haptics).toBe(1);
	});
});

describe('rest timer — wall-clock derived', () => {
	it('counts down from the exercise rest seed', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		expect(workout.restRunning).toBe(true);
		expect(workout.restSeedSec).toBe(60);
		jumpClock(25);
		expect(workout.restElapsedSec).toBeCloseTo(25, 0);
		expect(workout.restRemaining).toBeCloseTo(35, 0);
		expect(workout.restOver).toBe(false);
	});

	it('keeps counting through a background freeze (no ticks)', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		// app backgrounded for 145s: zero interval ticks, only the clock moves
		jumpClock(145);
		expect(workout.restElapsedSec).toBeCloseTo(145, 0);
		expect(workout.restOver).toBe(true);
		// session clock also tracked the gap
		expect(workout.elapsedSec).toBeCloseTo(145, 0);
	});

	it('pause banks elapsed; time while paused does not count', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		jumpClock(20);
		workout.togglePause(); // bank 20s
		jumpClock(300); // five minutes paused — must not count
		expect(workout.restElapsedSec).toBeCloseTo(20, 0);
		workout.togglePause(); // resume
		jumpClock(10);
		expect(workout.restElapsedSec).toBeCloseTo(30, 0);
	});

	it('adjustRest floors the seed at 5s', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		workout.adjustRest(-500);
		expect(workout.restSeedSec).toBe(5);
	});

	it('finish folds the running rest into the set and keeps only completed sets', async () => {
		workout.startAdhoc();
		workout.addExercise(press); // 3 prefilled sets
		workout.toggleSet(0, 0);
		jumpClock(30);
		const res = await workout.finish();
		expect(res.status).toBe('saved');
		const saved = h.upserted[0] as WorkoutSession;
		expect(saved.exercises).toHaveLength(1);
		expect(saved.exercises[0].sets).toHaveLength(1); // 2 unchecked sets dropped
		expect(saved.exercises[0].sets[0].restTakenSec).toBe(30);
		expect(backing.has(RESUME_KEY)).toBe(false); // resume state cleared
	});
});

describe('the planned rests a finished workout hands to its template', () => {
	it('come back beside the kept sets, marked where they were typed in the list', async () => {
		workout.startAdhoc();
		workout.addExercise(press); // 3 sets at the exercise's 60 s
		workout.setPlannedRest(0, 2, 150);
		workout.toggleSet(0, 0);
		jumpClock(30);
		workout.toggleSet(0, 2); // set 2 is skipped
		jumpClock(4);
		const res = await workout.finish();
		if (res.status !== 'saved') throw new Error(res.status);
		expect(res.session).toEqual(h.upserted[0]);
		expect(res.session.exercises[0].sets.map((x) => x.restTakenSec)).toEqual([30, 4]);
		expect(res.rests).toEqual([[{ sec: 60, typed: false }, { sec: 150, typed: true }]]);
	});
	it('leave out an exercise nothing was logged for, so they stay beside their own', async () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.addExercise({ ...press, id: 'other', defaultRestSec: 200 });
		workout.toggleSet(1, 0);
		const res = await workout.finish();
		if (res.status !== 'saved') throw new Error(res.status);
		expect(res.session.exercises.map((e) => e.exerciseId)).toEqual(['other']);
		expect(res.rests).toEqual([[{ sec: 200, typed: false }]]);
	});
	it('a typed rest is still a typed one after the app was closed, and moves with its set', async () => {
		const snap = resumeSnapshot({ plannedRest: [[60, 45]], typedRest: [[false, true]] });
		backing.set(RESUME_KEY, JSON.stringify(snap));
		workout.restore();
		workout.removeSetAt(0, 0); // the typed one is now its first set
		workout.addExercise({ ...press, id: 'other' });
		workout.moveExercise(1, -1); // …of the second exercise
		workout.toggleSet(1, 0);
		const res = await workout.finish();
		if (res.status !== 'saved') throw new Error(res.status);
		expect(res.rests).toEqual([[{ sec: 45, typed: true }]]);
	});
	it('remember the planned set each one was started from, through a deletion, a move and a relaunch', async () => {
		const row = (sec: number) => ({ targetReps: 8, targetWeight: 40, targetRestSec: sec });
		h.template.value = { id: 'tpl-1', name: 'T', groups: [], createdAt: '', updatedAt: '', exercises: [
			{ exerciseId: 'gone', groupId: null, plannedSets: [row(10)] }, // not in the catalog: skipped, but it counts
			{ exerciseId: 'press', groupId: null, plannedSets: [{ ...row(60), kind: 'warmup' }, row(75), row(90), row(150)] },
			{ exerciseId: 'press', groupId: null, plannedSets: [row(30)] }
		] };
		await workout.startFromTemplate('tpl-1');
		workout.removeSetAt(0, 1); // its first working set
		workout.moveExercise(1, -1);
		workout.addSet(1); // the workout's own: started from no row
		const live = workout.session!;
		const planRow = [
			[{ ex: 2, warmup: false, nth: 0 }],
			[{ ex: 1, warmup: true, nth: 0 }, { ex: 1, warmup: false, nth: 1 }, { ex: 1, warmup: false, nth: 2 }, null]
		];
		workout.toggleSet(0, 0);
		workout.toggleSet(1, 0);
		workout.toggleSet(1, 1);
		workout.toggleSet(1, 2);
		workout.toggleSet(1, 3);
		// what the layout's effect writes (it never runs here: node has no window), restored
		const snap = resumeSnapshot({ session: JSON.parse(JSON.stringify(live)), plannedRest: [[30], [60, 90, 150, 150]], planRow });
		const res = await workout.finish();
		if (res.status !== 'saved') throw new Error(res.status);
		const from = (r: typeof res) => r.rests.map((sets) => sets.map((x) => x.from ?? null));
		expect(from(res)).toEqual(planRow);
		backing.set(RESUME_KEY, JSON.stringify(snap));
		workout.restore();
		const again = await workout.finish();
		if (again.status !== 'saved') throw new Error(again.status);
		expect(from(again)).toEqual(planRow);
	});
	it('a snapshot from an older build has none typed', async () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		workout.restore();
		const res = await workout.finish();
		if (res.status !== 'saved') throw new Error(res.status);
		expect(res.rests.flat().some((r) => r.typed)).toBe(false);
	});
});

describe('the forgotten last set, ticked on the way out', () => {
	it('remembers where a >2 h gap began', () => {
		workout.startAdhoc();
		workout.addExercise(press); // 3 prefilled sets
		workout.toggleSet(0, 0);
		const lastReal = Date.now();
		jumpClock(3.5 * 3600); // left the app running
		workout.toggleSet(0, 1); // ticked on coming back
		expect(workout.idleFromMs).toBe(lastReal);
		expect(workout.resumedAtMs).toBe(Date.now());
		expect(workout.lastSetAtMs).toBe(Date.now());
	});
	it('restores the gap from the snapshot (0 from an older build’s)', () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot({ lastSetAtMs: BASE - 60_000, idleFromMs: BASE - 3 * 3_600_000, resumedAtMs: BASE - 60_000 })));
		workout.restore();
		expect(workout.idleFromMs).toBe(BASE - 3 * 3_600_000);
		expect(workout.resumedAtMs).toBe(BASE - 60_000);
		workout.cancel();
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		workout.restore();
		expect(workout.idleFromMs).toBe(0);
		expect(workout.resumedAtMs).toBe(0);
	});
	it('does not record the gap as the previous set’s rest', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0); // a 60 s rest starts
		jumpClock(3.5 * 3600);
		workout.toggleSet(0, 1);
		expect(workout.session!.exercises[0].sets[0].restTakenSec).toBeUndefined();
	});
	it('a normal gap between sets leaves nothing behind', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		jumpClock(90);
		workout.toggleSet(0, 1);
		expect(workout.idleFromMs).toBe(0);
		expect(workout.session!.exercises[0].sets[0].restTakenSec).toBe(90);
	});
	it('ending at an earlier last set records no rest for a set ticked after it', async () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		const lastReal = Date.now();
		jumpClock(3.5 * 3600);
		workout.toggleSet(0, 1); // its rest begins now, after the chosen end
		const res = await workout.finish(lastReal);
		expect(res.status).toBe('saved');
		const saved = h.upserted[0] as WorkoutSession;
		expect(saved.endedAt).toBe(new Date(lastReal).toISOString());
		expect(saved.exercises[0].sets[1].restTakenSec).toBeUndefined();
	});
	it('ending now, hours after the last set, records no multi-hour rest on it', async () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		jumpClock(5 * 3600);
		await workout.finish();
		const saved = h.upserted[0] as WorkoutSession;
		expect(saved.exercises[0].sets[0].restTakenSec).toBeUndefined();
	});
	it('Skip after hours away records no rest (and a short Skip still does)', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		jumpClock(3 * 3600);
		workout.skipRest();
		expect(workout.session!.exercises[0].sets[0].restTakenSec).toBeUndefined();
		workout.toggleSet(0, 1);
		jumpClock(40);
		workout.skipRest();
		expect(workout.session!.exercises[0].sets[1].restTakenSec).toBe(40);
	});
	it('coming back with the app still in memory drops the stale rest', async () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		jumpClock(3 * 3600);
		h.pendingEvents.value = [];
		await (workout as unknown as { reconcileLiveEvents(): Promise<void> }).reconcileLiveEvents();
		expect(workout.restForSet).toBeNull();
		expect(workout.restRunning).toBe(false);
	});
	it('a workout from an older build keeps its last-set time unknown', () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot({ restRunning: false, restForSet: null, restStartedAtMs: 0 })));
		workout.restore();
		expect(workout.lastSetUnknown).toBe(true);
		workout.toggleSet(0, 1); // the forgotten set, ticked on the way out
		expect(workout.lastSetUnknown).toBe(true);
		workout.cancel();
		expect(workout.lastSetUnknown).toBe(false);
		// a running rest dates its last set: known enough
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		workout.restore();
		expect(workout.lastSetUnknown).toBe(false);
	});
	it('start and cancel clear the gap', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		jumpClock(3 * 3600);
		workout.toggleSet(0, 1);
		workout.cancel();
		expect(workout.idleFromMs).toBe(0);
		expect(workout.resumedAtMs).toBe(0);
	});
});

describe('restore — resume after app restart', () => {
	it('restores the session and the rest timer keeps real elapsed time', async () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		workout.restore();
		expect(workout.active).toBe(true);
		expect(workout.session?.id).toBe('sess-1');
		expect(workout.session?.exercises[0].sets[0].completed).toBe(true);
		// rest began 90s ago against a 60s seed → 30s over, still running
		expect(workout.restRunning).toBe(true);
		expect(workout.restElapsedSec).toBeCloseTo(90, 0);
		expect(workout.restOver).toBe(true);
		// session clock reflects the original start, not the restore moment
		expect(workout.elapsedSec).toBeCloseTo(600, 0);
		await flush(); // exercise metadata re-hydrates async
		expect(workout.meta[0]?.name).toBe('Dumbbell Shoulder Press');
	});

	it('drops a rest left running for over an hour as stale', () => {
		backing.set(
			RESUME_KEY,
			JSON.stringify(resumeSnapshot({ restStartedAtMs: BASE - 2 * 3600 * 1000 }))
		);
		workout.restore();
		expect(workout.active).toBe(true); // workout survives
		expect(workout.restForSet).toBeNull(); // stale rest dropped
		expect(workout.restRunning).toBe(false);
	});

	it('does nothing without a snapshot, and never clobbers a live session', () => {
		workout.restore();
		expect(workout.active).toBe(false);
		workout.startAdhoc();
		const id = workout.session?.id;
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		workout.restore(); // must not replace the live session
		expect(workout.session?.id).toBe(id);
	});

	it('cancel clears the persisted resume state', () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		workout.restore();
		expect(workout.active).toBe(true);
		workout.cancel();
		expect(workout.active).toBe(false);
		expect(backing.has(RESUME_KEY)).toBe(false);
	});

	it('keeps suggestions attached to the right rows if exercises move during hydration', async () => {
		h.exercises.push(curl);
		const last = prevSession([{ reps: 10, weight: 12 }]);
		last.exercises.push({ exerciseId: 'curl', sets: [{ index: 0, completed: true, reps: 8, weight: 6 }] });
		let resolve!: (s: WorkoutSession) => void;
		const pending = new Promise<WorkoutSession>((r) => { resolve = r; });
		const lookup = vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation(() => pending);
		try {
			const snap = resumeSnapshot();
			snap.session.sourceTemplateId = null;
			snap.session.exercises.push({ exerciseId: 'curl', sets: [{ index: 0, completed: false, reps: 8, weight: 6 }] });
			backing.set(RESUME_KEY, JSON.stringify({ ...snap, meta: [press, curl], plannedRest: [[60, 60], [60]] }));
			workout.restore();
			await flush();
			expect(lookup).toHaveBeenCalled();
			workout.moveExercise(0, 1);
			resolve(last);
			await flush();
			expect(workout.session?.exercises.map((e) => e.exerciseId)).toEqual(['curl', 'press']);
			expect(workout.suggestions[0]?.last).toContain('8×6kg');
			expect(workout.suggestions[1]?.last).toContain('10×12kg');
		} finally {
			lookup.mockRestore();
		}
	});

	it('restores reordered duplicate proposals from the resume snapshot', async () => {
		h.settings.current.autoProgression = true;
		h.template.value = templateWith([], { exercises: [
			{ exerciseId: 'press', plannedSets: [{ targetReps: 5, targetWeight: 14 }] },
			{ exerciseId: 'press', plannedSets: [{ targetReps: 12, targetWeight: 8 }] }
		] });
		const last = prevSession([{ reps: 5, weight: 14 }]);
		last.exercises.push({ exerciseId: 'press', sets: [{ index: 0, completed: true, reps: 12, weight: 8 }] });
		h.lastSession.value = last;
		await workout.startFromTemplate('tpl-1', true);
		workout.moveExercise(0, 1);
		const snapshot = JSON.stringify({
			...resumeSnapshot(), session: workout.session, meta: workout.meta,
			plannedRest: workout.plannedRest, suggestions: workout.suggestions, restRunning: false, restForSet: null
		});
		workout.cancel();
		backing.set(RESUME_KEY, snapshot);
		workout.restore();
		await flush();
		expect(workout.suggestions.map((sg) => sg?.nextSets?.[0].weight)).toEqual([9, 15]);
		expect(workout.session?.exercises.map((e) => e.sets[0].weight)).toEqual([9, 15]);
	});
});

describe('superset round-cycling', () => {
	/** A and B in a superset, two sets each; A's rests 30 s, B's 90 s. */
	function restoreSuperset() {
		const session: WorkoutSession = {
			id: 'ss',
			startedAt: new Date(BASE).toISOString(),
			sourceTemplateId: 't',
			title: 'SS',
			exercises: [
				{ exerciseId: 'a', groupId: 'g', sets: [{ index: 0, completed: false }, { index: 1, completed: false }] },
				{ exerciseId: 'b', groupId: 'g', sets: [{ index: 0, completed: false }, { index: 1, completed: false }] }
			]
		};
		backing.set(
			RESUME_KEY,
			JSON.stringify({
				session,
				plannedRest: [[30, 30], [90, 90]],
				activeEx: 0,
				activeSet: 0,
				restRunning: false,
				restSeedSec: 0,
				restForSet: null,
				restStartedAtMs: 0,
				restAccumSec: 0
			})
		);
		workout.restore();
	}

	it('cycles A1→B1→A2→B2 within a group, resting only after each round', () => {
		restoreSuperset();
		expect([workout.activeEx, workout.activeSet]).toEqual([0, 0]); // A1
		workout.toggleSet(0, 0);
		expect([workout.activeEx, workout.activeSet]).toEqual([1, 0]); // → B1
		expect(workout.restForSet).toBeNull(); // straight on: no rest mid-round
		jumpClock(20);
		workout.toggleSet(1, 0);
		expect([workout.activeEx, workout.activeSet]).toEqual([0, 1]); // → A2
		expect(workout.restForSet).toEqual({ ex: 1, set: 0 }); // the round is done: rest
		expect(workout.restSeedSec).toBe(90); // as planned on its last exercise
		jumpClock(75);
		workout.toggleSet(0, 1);
		expect([workout.activeEx, workout.activeSet]).toEqual([1, 1]); // → B2
		expect(workout.restForSet).toBeNull();
		const sets = workout.session!.exercises;
		expect(sets[1].sets[0].restTakenSec).toBe(75); // the rest between rounds, recorded on B1
		expect(sets[0].sets[0].restTakenSec).toBeUndefined(); // nothing timed between A1 and B1
	});

	it('the round\'s rest is its last exercise\'s, whichever exercise ends it', () => {
		restoreSuperset();
		workout.toggleSet(1, 0); // B1 first: A1 still to go
		expect(workout.restForSet).toBeNull();
		workout.toggleSet(0, 0); // A1 ends the round
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		expect(workout.restSeedSec).toBe(90); // B's, not A's 30
	});

	it('straight sets on one exercise of a superset still rest', () => {
		restoreSuperset();
		workout.toggleSet(0, 0);
		expect(workout.restForSet).toBeNull(); // the app was pointing at B1
		workout.toggleSet(0, 1); // A2, with B1 still open: not following the rounds
		expect(workout.restForSet).toEqual({ ex: 0, set: 1 });
		expect(workout.restSeedSec).toBe(90);
	});

	it('non-grouped exercises stay linear', () => {
		workout.startAdhoc();
		workout.addExercise(press); // groupId null
		workout.toggleSet(0, 0);
		expect([workout.activeEx, workout.activeSet]).toEqual([0, 1]); // next set, same exercise
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
	});
});

describe('interactive Live Activity reconciliation', () => {
	it('applies a pending +30s adjustment made from the Dynamic Island on resume', async () => {
		// rest began 30s ago against a 60s seed → 30s left; the Island's +30 button
		// extended it to end 60s from BASE (i.e. 60s remaining from "now")
		const endTimeMs = BASE + 60_000;
		h.pendingEvents.value = [{ type: 'addRest', sessionId: 'sess-1', endTimeMs, atMs: BASE - 5_000 }];
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot({ restStartedAtMs: BASE - 30_000 })));
		workout.restore();
		await flush();
		expect(workout.restForSet).not.toBeNull();
		expect(workout.restRemaining).toBeCloseTo(60, 0);
	});

	it('applies a pending skip made from the Dynamic Island on resume', async () => {
		h.pendingEvents.value = [{ type: 'skipRest', sessionId: 'sess-1', atMs: BASE }];
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot({ restStartedAtMs: BASE - 30_000 })));
		workout.restore();
		await flush();
		expect(workout.restForSet).toBeNull();
		expect(workout.restRunning).toBe(false);
	});

	it('is a no-op with nothing pending', async () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot({ restStartedAtMs: BASE - 30_000, restSeedSec: 60 })));
		workout.restore();
		await flush();
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		expect(workout.restRemaining).toBeCloseTo(30, 0);
	});
});

const row: Exercise = {
	id: 'row',
	name: 'Cable Row',
	equipment: 'cable',
	primaryMuscles: ['Back'],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'total',
	defaultTargetReps: 10,
	weightStep: 2.5,
	defaultRestSec: 60
};

const curl: Exercise = {
	id: 'curl',
	name: 'Dumbbell Bicep Curl',
	equipment: 'dumbbell',
	primaryMuscles: ['Biceps'],
	secondaryMuscles: [],
	trackingType: 'weight_reps',
	loadType: 'per_side',
	defaultTargetReps: 12,
	weightStep: 1,
	defaultRestSec: 45
};

describe('removeExercise', () => {
	it('drops the exercise and its meta/rest rows together', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.addExercise(curl);
		workout.removeExercise(0);
		expect(workout.session?.exercises).toHaveLength(1);
		expect(workout.session?.exercises[0].exerciseId).toBe('curl');
		expect(workout.meta.map((e) => e.id)).toEqual(['curl']);
		expect(workout.plannedRest).toHaveLength(1);
	});

	it('clears the rest timer when the exercise currently being rested for is removed', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0); // starts a rest against exercise 0
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		workout.removeExercise(0);
		expect(workout.restForSet).toBeNull();
		expect(workout.restRunning).toBe(false);
		expect(workout.session?.exercises).toHaveLength(0);
	});

	it('shifts restForSet.ex down when an earlier exercise is removed', () => {
		workout.startAdhoc();
		workout.addExercise(press); // ex 0
		workout.addExercise(curl); // ex 1
		workout.toggleSet(1, 0); // rest against exercise 1 (curl)
		expect(workout.restForSet).toEqual({ ex: 1, set: 0 });
		workout.removeExercise(0); // remove press — curl shifts to index 0
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		expect(workout.restRunning).toBe(true);
		expect(workout.session?.exercises[0].exerciseId).toBe('curl');
	});

	it('leaves an unrelated running rest untouched when a later exercise is removed', () => {
		workout.startAdhoc();
		workout.addExercise(press); // ex 0
		workout.addExercise(curl); // ex 1
		workout.toggleSet(0, 0); // rest against exercise 0
		workout.removeExercise(1); // remove curl — press keeps index 0
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		expect(workout.restRunning).toBe(true);
	});

	it('is a no-op past the end of the exercise list', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.removeExercise(5);
		expect(workout.session?.exercises).toHaveLength(1);
	});

	it('clamps activeEx when the last exercise is removed with every set complete', () => {
		workout.startAdhoc();
		workout.addExercise(press); // ex 0, 3 sets
		workout.addExercise(curl); // ex 1, 3 sets
		for (let e = 0; e < 2; e++) for (let s = 0; s < 3; s++) workout.toggleSet(e, s);
		expect(workout.activeEx).toBe(1); // nothing incomplete — active stays on the last set
		workout.removeExercise(1);
		expect(workout.session?.exercises).toHaveLength(1);
		expect(workout.activeEx).toBe(0); // in range, not "2/1"
		expect(workout.activeSet).toBe(0);
	});
});

describe('swapExercise', () => {
	it('replaces the exercise with a fresh set list at the new exercise defaults', () => {
		workout.startAdhoc();
		workout.addExercise(press); // 3 sets, press defaults
		workout.toggleSet(0, 0); // log one set of press
		workout.swapExercise(0, curl);
		const le = workout.session?.exercises[0];
		expect(le?.exerciseId).toBe('curl');
		expect(le?.sets).toHaveLength(3); // same set count as what it replaced
		expect(le?.sets.every((s) => !s.completed)).toBe(true); // nothing carries over as "done"
		expect(le?.sets[0].reps).toBe(curl.defaultTargetReps);
		expect(workout.meta[0]).toBe(curl);
		expect(workout.plannedRest[0]).toEqual([curl.defaultRestSec, curl.defaultRestSec, curl.defaultRestSec]);
	});

	it('preserves the set count of the exercise it replaces', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.addSet(0);
		workout.addSet(0); // now 5 sets
		workout.swapExercise(0, curl);
		expect(workout.session?.exercises[0].sets).toHaveLength(5);
	});

	it('clears an in-progress rest for the exercise being swapped', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0); // starts a rest against exercise 0
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		workout.swapExercise(0, curl);
		expect(workout.restForSet).toBeNull();
		expect(workout.restRunning).toBe(false);
	});

	it('drops the stale suggestion for the exerciseId that was swapped out', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.suggestions[0] = { last: 'old', stepLabel: 'hold', hit: false };
		workout.swapExercise(0, curl);
		expect(workout.suggestions[0]).toBeNull();
	});

	it('is a no-op past the end of the exercise list', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.swapExercise(5, curl);
		expect(workout.session?.exercises[0].exerciseId).toBe('press');
	});
});

describe('addSet / removeSetAt', () => {
	it('removeSetAt drops the set and its planned rest, and reindexes the rest', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		const n = workout.session!.exercises[0].sets.length;
		workout.removeSetAt(0, 0);
		const sets = workout.session!.exercises[0].sets;
		expect(sets).toHaveLength(n - 1);
		expect(sets.map((x) => x.index)).toEqual(sets.map((_, i) => i));
		expect(workout.plannedRest[0]).toHaveLength(n - 1);
	});

	it('clears the rest timer when the set being rested after is removed', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0); // rest now runs against set 0
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		workout.removeSetAt(0, 0);
		expect(workout.restForSet).toBeNull();
		expect(workout.restRunning).toBe(false);
	});

	it('shifts restForSet.set down when an earlier set is removed', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		workout.toggleSet(0, 1); // rest moves to set 1
		expect(workout.restForSet).toEqual({ ex: 0, set: 1 });
		workout.removeSetAt(0, 0); // remove set 0 — rested set shifts to index 0
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		expect(workout.restRunning).toBe(true);
	});

	it('never removes the last remaining set', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		const n = workout.session!.exercises[0].sets.length;
		for (let i = 0; i < n; i++) workout.removeSetAt(0, 0);
		expect(workout.session!.exercises[0].sets).toHaveLength(1);
	});

	it('addSet copies the last set values and becomes the next target when all were complete', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		const le = workout.session!.exercises[0];
		le.sets.forEach((_, i) => workout.toggleSet(0, i));
		const before = le.sets.length;
		le.sets[before - 1].weight = 42.5;
		workout.addSet(0);
		expect(le.sets).toHaveLength(before + 1);
		expect(le.sets[before].weight).toBe(42.5);
		expect(le.sets[before].completed).toBe(false);
		expect(workout.plannedRest[0]).toHaveLength(before + 1);
		expect(workout.activeEx).toBe(0);
		expect(workout.activeSet).toBe(before);
	});
});

describe('moveExercise', () => {
	it('swaps a standalone exercise with its neighbor (both directions, arrays in lockstep)', () => {
		workout.startAdhoc();
		workout.addExercise(press); // 0
		workout.addExercise(curl); // 1
		workout.moveExercise(0, 1);
		expect(workout.session!.exercises.map((e) => e.exerciseId)).toEqual(['curl', 'press']);
		expect(workout.meta.map((e) => e.id)).toEqual(['curl', 'press']);
		workout.moveExercise(1, -1);
		expect(workout.session!.exercises.map((e) => e.exerciseId)).toEqual(['press', 'curl']);
	});

	it('is a no-op at the boundaries', () => {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.addExercise(curl);
		workout.moveExercise(0, -1);
		workout.moveExercise(1, 1);
		expect(workout.session!.exercises.map((e) => e.exerciseId)).toEqual(['press', 'curl']);
	});

	it('keeps the rest pointer on the same set through a move', () => {
		workout.startAdhoc();
		workout.addExercise(press); // 0
		workout.addExercise(curl); // 1
		workout.toggleSet(0, 0); // rest against press set 0
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		workout.moveExercise(0, 1); // press moves to index 1
		expect(workout.restForSet).toEqual({ ex: 1, set: 0 });
		expect(workout.session!.exercises[1].exerciseId).toBe('press');
		expect(workout.restRunning).toBe(true);
	});

	it('moves a superset block as a unit and jumps a standalone neighbor over it', () => {
		workout.startAdhoc();
		workout.addExercise(press); // 0 standalone
		workout.addExercise(curl); // 1
		workout.addExercise(row); // 2
		// group curl+row as a superset block
		workout.session!.exercises[1].groupId = 'g';
		workout.session!.exercises[2].groupId = 'g';
		workout.moveExercise(1, -1); // move the BLOCK up past press
		expect(workout.session!.exercises.map((e) => e.exerciseId)).toEqual(['curl', 'row', 'press']);
		expect(workout.meta.map((e) => e.id)).toEqual(['curl', 'row', 'press']);
		// moving the standalone back up jumps the whole block
		workout.moveExercise(2, -1);
		expect(workout.session!.exercises.map((e) => e.exerciseId)).toEqual(['press', 'curl', 'row']);
	});
});

const treadmill: Exercise = {
	id: 'treadmill',
	name: 'Treadmill',
	equipment: 'cardio',
	primaryMuscles: ['Cardio'],
	secondaryMuscles: [],
	trackingType: 'cardio',
	loadType: 'total',
	cardioMetric: 'distance',
	defaultRestSec: 0
};

function templateWith(exerciseIds: string[], over: Partial<Template> = {}): Template {
	return {
		id: 'tpl-1',
		name: 'Test Template',
		exercises: exerciseIds.map((id) => ({
			exerciseId: id,
			groupId: null,
			plannedSets: [{ targetReps: 10, targetWeight: 20 }]
		})),
		groups: [],
		createdAt: new Date(BASE).toISOString(),
		updatedAt: new Date(BASE).toISOString(),
		...over
	};
}

describe('starting never overwrites a live workout', () => {
	it('startAdhoc refuses while a session is in progress', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0); // a real logged set that exists nowhere else yet
		const id = workout.session?.id;

		const res = await workout.startAdhoc();
		expect(res).toEqual({ ok: false, reason: 'in-progress' });
		expect(workout.session?.id).toBe(id);
		expect(workout.session?.exercises[0].sets[0].completed).toBe(true);
	});

	it('startFromTemplate refuses while a session is in progress', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		const id = workout.session?.id;
		h.template.value = templateWith(['press']);

		const res = await workout.startFromTemplate('tpl-1');
		expect(res).toEqual({ ok: false, reason: 'in-progress' });
		expect(workout.session?.id).toBe(id);
		expect(workout.session?.title).toBe('Quick log'); // not replaced by the template's
		expect(workout.session?.exercises[0].sets[0].completed).toBe(true);
	});

	it('the guard lifts once the live workout is cancelled', async () => {
		await workout.startAdhoc();
		workout.cancel();
		const res = await workout.startAdhoc();
		expect(res.ok).toBe(true);
		expect(workout.active).toBe(true);
	});
});

describe('startFromTemplate', () => {
	it('accepts 3×5 using the template targets and keeps each load separate', async () => {
		h.settings.current.autoProgression = true;
		const plannedSets = [10, 12, 14].map((targetWeight) => ({ targetReps: 5, targetWeight }));
		h.template.value = templateWith([], { exercises: [{ exerciseId: 'press', plannedSets }] });
		h.lastSession.value = prevSession(plannedSets.map((ps) => ({ reps: 5, weight: ps.targetWeight })));
		await workout.startFromTemplate('tpl-1', true);
		expect(workout.suggestions[0]?.hit).toBe(true);
		expect(workout.session?.exercises[0].sets.map((s) => s.weight)).toEqual([11, 13, 15]);
		expect(workout.session?.exercises[0].sets.map((s) => s.reps)).toEqual([5, 5, 5]);
		expect(plannedSets.map((ps) => ps.targetWeight)).toEqual([10, 12, 14]);
	});

	it('steps by the dumbbell step from Settings, not the one written on the exercise', async () => {
		h.settings.current.autoProgression = true;
		h.template.value = templateWith([], { exercises: [{ exerciseId: 'press', plannedSets: [{ targetReps: 5, targetWeight: 10 }] }] });
		h.lastSession.value = prevSession([{ reps: 5, weight: 10 }]);
		const current = h.settings.current as { increments?: object };
		current.increments = { barbell: 2.5, dumbbellPerSide: 2, machinePin: 5 };
		try {
			await workout.startFromTemplate('tpl-1', true);
			expect(workout.session?.exercises[0].sets[0].weight).toBe(12); // the exercise's own step is 1
		} finally {
			delete current.increments;
		}
	});

	it('applies separate suggestions to repeated exercises and moves them with their rows', async () => {
		h.settings.current.autoProgression = true;
		h.template.value = templateWith([], { exercises: [
			{ exerciseId: 'press', plannedSets: [{ targetReps: 5, targetWeight: 14 }] },
			{ exerciseId: 'press', plannedSets: [{ targetReps: 12, targetWeight: 8 }] }
		] });
		const last = prevSession([{ reps: 5, weight: 14 }]);
		last.exercises.push({ exerciseId: 'press', sets: [{ index: 0, completed: true, reps: 12, weight: 8 }] });
		h.lastSession.value = last;
		await workout.startFromTemplate('tpl-1', true);
		expect(workout.session?.exercises.map((e) => e.sets[0].weight)).toEqual([15, 9]);
		expect(workout.suggestions.map((sg) => sg?.nextSets?.[0].weight)).toEqual([15, 9]);
		workout.moveExercise(0, 1);
		expect(workout.suggestions.map((sg) => sg?.nextSets?.[0].weight)).toEqual([9, 15]);
		workout.removeExercise(0);
		expect(workout.suggestions.map((sg) => sg?.nextSets?.[0].weight)).toEqual([15]);
	});

	it('leaves explicit per-set targets unchanged when suggestions are not accepted', async () => {
		h.settings.current.autoProgression = true;
		h.template.value = templateWith([], { exercises: [{ exerciseId: 'press', plannedSets: [
			{ targetReps: 5, targetWeight: 10 }, { targetReps: 5, targetWeight: 12 }
		] }] });
		h.lastSession.value = prevSession([{ reps: 5, weight: 10 }, { reps: 5, weight: 12 }]);
		await workout.startFromTemplate('tpl-1');
		expect(workout.session?.exercises[0].sets.map((s) => s.weight)).toEqual([10, 12]);
	});

	it('skips an exercise the catalog no longer has instead of throwing', async () => {
		h.template.value = templateWith(['press', 'ghost', 'curl']);
		h.exercises.push(curl);

		const res = await workout.startFromTemplate('tpl-1');
		expect(res).toEqual({ ok: true, skippedExerciseIds: ['ghost'] });
		expect(workout.session?.exercises.map((e) => e.exerciseId)).toEqual(['press', 'curl']);
		// the three parallel arrays must stay index-aligned or the table renders
		// one exercise's columns against another's sets
		expect(workout.meta.map((e) => e.id)).toEqual(['press', 'curl']);
		expect(workout.plannedRest).toHaveLength(2);
	});

	it('reports a missing template without starting anything', async () => {
		h.template.value = undefined;
		const res = await workout.startFromTemplate('gone');
		expect(res).toEqual({ ok: false, reason: 'missing-template' });
		expect(workout.active).toBe(false);
	});

	it('prefills the cardio distance target so it does not have to be retyped', async () => {
		h.exercises.push(treadmill);
		h.template.value = templateWith([], {
			exercises: [
				{
					exerciseId: 'treadmill',
					groupId: null,
					plannedSets: [{ targetTimeSec: 600, targetDistanceMeters: 2000 }]
				}
			]
		});
		await workout.startFromTemplate('tpl-1');
		expect(workout.session?.exercises[0].sets[0].distanceMeters).toBe(2000);
		expect(workout.session?.exercises[0].sets[0].timeSec).toBe(600);
	});

	it('reads the last-time history even with auto-progression off', async () => {
		// the setting governs the suggested STEP; the history readout is not the feature
		expect(h.settings.current.autoProgression).toBe(false);
		h.lastSession.value = prevSession([{ reps: 10, weight: 12 }]);
		h.template.value = templateWith(['press']);
		await workout.startFromTemplate('tpl-1');
		expect(workout.suggestions[0]?.last).toBe('10×12kg ×2');
	});
});

describe('rest seed of zero means no rest', () => {
	it('logging a cardio set with a 0 seed starts no timer', async () => {
		await workout.startAdhoc();
		workout.addExercise(treadmill); // defaultRestSec 0
		expect(workout.plannedRest[0]).toEqual([0]); // one run, not three sets of it
		workout.toggleSet(0, 0);
		expect(workout.session?.exercises[0].sets[0].completed).toBe(true); // still logged
		expect(workout.restRunning).toBe(false);
		expect(workout.restForSet).toBeNull();
		expect(workout.restOver).toBe(false); // no phantom "rest overage" banner
	});

	it('setPlannedRest keeps 0 as "no rest" but floors any real value at 5s', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		workout.setPlannedRest(0, 0, 0); // blanking the cell
		expect(workout.plannedRest[0][0]).toBe(0);
		workout.setPlannedRest(0, 1, 3);
		expect(workout.plannedRest[0][1]).toBe(5);
		workout.setPlannedRest(0, 2, 75);
		expect(workout.plannedRest[0][2]).toBe(75);
	});
});

describe('finish with nothing ticked', () => {
	// The autopersist $effect is window-gated and never runs under the node env, so
	// these seed RESUME_KEY by hand: its survival is the proof that cancel() — which
	// removes it, along with the session note — was NOT called.
	it('keeps the workout alive instead of discarding it silently', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		workout.setNote('felt strong');
		backing.set(RESUME_KEY, 'snapshot');
		const res = await workout.finish();
		expect(res).toEqual({ status: 'nothing-logged' });
		expect(h.upserted).toHaveLength(0); // no empty session written
		expect(workout.active).toBe(true); // …and nothing destroyed
		expect(workout.session?.note).toBe('felt strong');
		expect(backing.has(RESUME_KEY)).toBe(true);
	});

	it('still drops an empty shell quietly', async () => {
		await workout.startAdhoc(); // no exercises ever added
		backing.set(RESUME_KEY, 'snapshot');
		const res = await workout.finish();
		expect(res).toEqual({ status: 'empty' });
		expect(workout.active).toBe(false);
		expect(backing.has(RESUME_KEY)).toBe(false);
	});

	it('leaves the workout resumable when the write fails', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
		backing.set(RESUME_KEY, 'snapshot');
		h.upsertError.value = new Error('QuotaExceededError');
		await expect(workout.finish()).rejects.toThrow('QuotaExceededError');
		expect(workout.active).toBe(true);
		expect(workout.session?.exercises[0].sets[0].completed).toBe(true);
		expect(backing.has(RESUME_KEY)).toBe(true);
	});
});

describe('propagateWeight', () => {
	it('carries an edited load to the later sets that still agreed with the old one', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets.forEach((s) => (s.weight = 20));
		sets[0].weight = 25; // the input's oninput already wrote the new value
		workout.propagateWeight(0, 0, 20);
		expect(sets.map((s) => s.weight)).toEqual([25, 25, 25]);
	});

	it('leaves a deliberate pyramid alone', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets[0].weight = 20;
		sets[1].weight = 30;
		sets[2].weight = 40;
		sets[0].weight = 25;
		workout.propagateWeight(0, 0, 20);
		expect(sets.map((s) => s.weight)).toEqual([25, 30, 40]);
	});

	it('never rewrites a set that is already logged, or an earlier one', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets.forEach((s) => (s.weight = 20));
		workout.toggleSet(0, 2); // set 3 is a record now, not a plan
		sets[1].weight = 25;
		workout.propagateWeight(0, 1, 20);
		expect(sets.map((s) => s.weight)).toEqual([20, 25, 20]);
	});
});

describe('applyToUnlogged — "apply this weight/time to the rest"', () => {
	it('overwrites every unlogged set regardless of what it held (unlike propagateWeight)', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets[0].weight = 25;
		sets[1].weight = 30; // a pyramid propagateWeight would deliberately preserve
		sets[2].weight = 40;
		expect(workout.applyToUnlogged(0, 0, 'weight')).toBe(2);
		expect(sets.map((s) => s.weight)).toEqual([25, 25, 25]);
	});

	it('NEVER touches a logged set — its numbers are a record, not a plan', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets[0].weight = 100;
		sets[1].weight = 60;
		sets[2].weight = 60;
		workout.toggleSet(0, 1); // set 2 is now history
		const logged = { ...sets[1] };

		expect(workout.applyToUnlogged(0, 0, 'weight')).toBe(1); // only set 3
		expect(sets[1]).toEqual(logged); // byte-identical
		expect(sets.map((s) => s.weight)).toEqual([100, 60, 100]);
	});

	it('reaches unlogged sets ABOVE the edited one too — "all that are not logged"', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets.forEach((s) => (s.weight = 20));
		sets[2].weight = 35;
		expect(workout.applyToUnlogged(0, 2, 'weight')).toBe(2);
		expect(sets.map((s) => s.weight)).toEqual([35, 35, 35]);
	});

	it('spreadCount counts only what would change, so the chip stays hidden when there is nothing to do', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets.forEach((s) => (s.weight = 20));
		// every other set already holds 20 — offering "apply 20 kg" would be a no-op
		expect(workout.spreadCount(0, 0, 'weight')).toBe(0);
		sets[1].weight = 22;
		expect(workout.spreadCount(0, 0, 'weight')).toBe(1);
	});

	it('spreads hold time and cardio time, and ignores a set with no source value', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		const sets = workout.session!.exercises[0].sets;
		sets[0].durationSec = 45;
		expect(workout.applyToUnlogged(0, 0, 'durationSec')).toBe(2);
		expect(sets.map((s) => s.durationSec)).toEqual([45, 45, 45]);

		sets[0].timeSec = 300;
		expect(workout.applyToUnlogged(0, 0, 'timeSec')).toBe(2);
		expect(sets.map((s) => s.timeSec)).toEqual([300, 300, 300]);

		// nothing to spread from an empty cell
		sets[0].weight = undefined;
		expect(workout.applyToUnlogged(0, 0, 'weight')).toBe(0);
	});

	it('stays inside its own exercise', async () => {
		await workout.startAdhoc();
		workout.addExercise(press);
		workout.addExercise({ ...press, id: 'row', name: 'Row' });
		const a = workout.session!.exercises[0].sets;
		const b = workout.session!.exercises[1].sets;
		b.forEach((s) => (s.weight = 60));
		a[0].weight = 90;
		workout.applyToUnlogged(0, 0, 'weight');
		expect(b.map((s) => s.weight)).toEqual([60, 60, 60]);
	});
});

describe('resume snapshot carries exercise metadata', () => {
	it('restores the table shape on the first paint, before hydrateMeta lands', async () => {
		// a snapshot written by the current build, for a CARDIO exercise: without meta
		// the table paints Rest/Reps/kg bound to the wrong fields until the async
		// hydrate lands, and the Live Activity says "Rest" instead of the exercise name
		h.exercises.push(treadmill);
		const snap = resumeSnapshot();
		snap.session.exercises[0].exerciseId = 'treadmill';
		backing.set(RESUME_KEY, JSON.stringify({ ...snap, meta: [treadmill] }));
		workout.restore();
		// synchronously — no await: this is the frame the workout screen first paints
		expect(workout.meta[0]?.trackingType).toBe('cardio');
		await flush();
		expect(workout.meta[0]?.id).toBe('treadmill');
	});

	it('still restores a snapshot written before meta was persisted', async () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		workout.restore();
		expect(workout.active).toBe(true);
		expect(workout.meta).toEqual([]);
		await flush();
		expect(workout.meta[0]?.name).toBe('Dumbbell Shoulder Press');
	});

	it('cancels the pending OS rest alert on a cold relaunch', () => {
		backing.set(RESUME_KEY, JSON.stringify(resumeSnapshot()));
		h.calls.cancelRestEndAlert = 0;
		workout.restore();
		// a cold relaunch never fires visibilitychange, so restore() owns the cancel
		expect(h.calls.cancelRestEndAlert).toBeGreaterThan(0);
	});
});

describe('addExercise', () => {
	it('reads the added exercise history so the "last time" anchor appears', async () => {
		h.lastSession.value = prevSession([{ reps: 10, weight: 12 }]);
		await workout.startAdhoc();
		workout.addExercise(press);
		await flush();
		expect(workout.suggestions[0]?.last).toBe('10×12kg ×2');
	});
});

describe('adding an exercise mid-workout primes blank cells from the last session', () => {
	it('fills every blank weight with the top completed working weight', async () => {
		// back-off on the last set: the anchor is the TOP completed load, not the last one
		h.lastSession.value = prevSession([{ reps: 10, weight: 14 }, { reps: 10, weight: 14 }, { reps: 12, weight: 12 }]);
		workout.startAdhoc();
		workout.addExercise(press);
		await flush();
		expect(workout.session!.exercises[0].sets.map((s) => s.weight)).toEqual([14, 14, 14]);
	});

	it('ignores sets that were planned but never ticked in the last session', async () => {
		h.lastSession.value = prevSession([{ reps: 10, weight: 14 }, { reps: 10, weight: 20, completed: false }]);
		workout.startAdhoc();
		workout.addExercise(press);
		await flush();
		expect(workout.session!.exercises[0].sets.map((s) => s.weight)).toEqual([14, 14, 14]);
	});

	it('never overwrites a weight typed while the lookup was in flight', async () => {
		h.lastSession.value = prevSession([{ reps: 10, weight: 14 }]);
		workout.startAdhoc();
		workout.addExercise(press);
		workout.session!.exercises[0].sets[0].weight = 20; // typed before the fetch landed
		await flush();
		expect(workout.session!.exercises[0].sets.map((s) => s.weight)).toEqual([20, 14, 14]);
	});

	it('leaves a set that was already ticked alone', async () => {
		h.lastSession.value = prevSession([{ reps: 10, weight: 14 }]);
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0); // logged blank, deliberately
		await flush();
		const sets = workout.session!.exercises[0].sets;
		expect(sets[0].completed).toBe(true);
		expect(sets[0].weight).toBeUndefined();
		expect(sets[1].weight).toBe(14);
	});

	it('stays blank with no history, and for a bodyweight exercise', async () => {
		h.lastSession.value = undefined;
		workout.startAdhoc();
		workout.addExercise(press);
		await flush();
		expect(workout.session!.exercises[0].sets.every((s) => s.weight == null)).toBe(true);

		const pullups: Exercise = { ...press, id: 'pullups', name: 'Pull-ups', equipment: 'bodyweight', loadType: 'bodyweight' };
		h.lastSession.value = prevSession([{ reps: 8, weight: 10 }], 'pullups'); // a logged load, so only the loadType guard can keep the cells blank
		workout.addExercise(pullups);
		await flush();
		expect(workout.session!.exercises[1].sets.every((s) => s.weight == null)).toBe(true);
	});

	it('primes hold time for a time-hold exercise', async () => {
		const plank: Exercise = { ...press, id: 'plank', name: 'Plank', equipment: 'bodyweight', trackingType: 'time_hold', loadType: 'bodyweight' };
		h.lastSession.value = prevSession([{ durationSec: 60 }, { durationSec: 45 }], 'plank');
		workout.startAdhoc();
		workout.addExercise(plank);
		await flush();
		expect(workout.session!.exercises[0].sets.map((s) => s.durationSec)).toEqual([60, 60, 60]);
	});

	it('primes a swapped-in exercise too', async () => {
		h.lastSession.value = undefined;
		workout.startAdhoc();
		workout.addExercise(press);
		await flush();
		const curl: Exercise = { ...press, id: 'curl', name: 'Dumbbell Curl' };
		h.lastSession.value = prevSession([{ reps: 12, weight: 16 }], 'curl');
		workout.swapExercise(0, curl);
		await flush();
		expect(workout.session!.exercises[0].sets.map((s) => s.weight)).toEqual([16, 16, 16]);
	});

	it('writes nothing if the exercise was removed before the lookup landed', async () => {
		h.lastSession.value = prevSession([{ reps: 10, weight: 14 }]);
		workout.startAdhoc();
		workout.addExercise(press);
		workout.addExercise({ ...press, id: 'other', name: 'Other' });
		const removed = workout.session!.exercises[0];
		workout.removeExercise(0); // the press row is gone before the fetch resolves
		await flush();
		expect(workout.session!.exercises).toHaveLength(1);
		expect(workout.session!.exercises[0].exerciseId).toBe('other');
		// the 14 landed nowhere: not on the detached row, not on whoever now sits at
		// index 0 — and the readout for the removed exercise was not resurrected
		expect(removed.sets.every((s) => s.weight == null)).toBe(true);
		expect(workout.session!.exercises[0].sets.every((s) => s.weight == null)).toBe(true);
		expect(workout.suggestions).toEqual([null]);
	});
});

describe('gyms', () => {
	const row: Exercise = {
		id: 'row', name: 'Seated Cable Row', equipment: 'cable', primaryMuscles: ['Back'], secondaryMuscles: [],
		trackingType: 'weight_reps', loadType: 'total', defaultTargetReps: 8, weightStep: 5, defaultRestSec: 60
	};
	const bench: Exercise = { ...row, id: 'bench', name: 'Bench Press', equipment: 'barbell', weightStep: 2.5 };
	const done = (id: string, day: number, gym: string | undefined, exerciseId: string, weight: number): WorkoutSession => ({
		id, gym, sourceTemplateId: 'tpl-1',
		startedAt: `2026-06-${String(day).padStart(2, '0')}T08:00:00.000Z`,
		endedAt: `2026-06-${String(day).padStart(2, '0')}T09:00:00.000Z`,
		exercises: [{ exerciseId, sets: [0, 1].map((index) => ({ index, completed: true, weight, reps: 8 })) }]
	});
	const history = [
		done('home-row', 1, 'Home', 'row', 40),
		done('jetts-row', 5, 'Jetts', 'row', 25),
		done('jetts-bench', 6, 'Jetts', 'bench', 60),
		done('home-bench', 3, 'Home', 'bench', 55)
	];
	const template = (gym?: string): Template => ({
		id: 'tpl-1', name: 'Pull', gym, groups: [], createdAt: '', updatedAt: '',
		exercises: [
			{ exerciseId: 'row', plannedSets: [0, 1].map(() => ({ targetWeight: 40, targetReps: 8 })) },
			{ exerciseId: 'bench', plannedSets: [0, 1].map(() => ({ targetWeight: 55, targetReps: 8 })) }
		]
	});
	const gymAware = () =>
		vi.spyOn(h.repo, 'lastSessionForExercise').mockImplementation((async (id: string, opts: { gym?: string } = {}) =>
			[...history]
				.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
				// the repository's rule: with a gym, sessions at that gym OR naming none
				.find((s) => (opts.gym === undefined || !s.gym || s.gym.toLowerCase() === opts.gym.toLowerCase()) && s.exercises.some((e) => e.exerciseId === id))) as never);
	const weights = (i: number) => workout.session!.exercises[i].sets.map((set) => set.weight);

	beforeEach(() => {
		h.exercises.push(row, bench);
	});
	afterEach(() => {
		h.settings.current.autoProgression = false;
		vi.restoreAllMocks();
	});

	it('a workout starts at its template\'s gym and reads a cable exercise from that gym only', async () => {
		const lookup = gymAware();
		h.template.value = template('Home');
		await workout.startFromTemplate('tpl-1');
		expect(workout.session!.gym).toBe('Home');
		// the cable row: Home's 40, not the more recent 25 from Jetts
		expect(workout.suggestions[0]?.last).toBe('8×40kg');
		expect(workout.suggestions[0]?.elsewhere).toBeUndefined();
		// the barbell is the same bar everywhere: the latest session anywhere
		expect(workout.suggestions[1]?.last).toBe('8×60kg');
		expect(lookup.mock.calls.filter((c) => (c as unknown[])[0] === 'bench').every((c) => (c as unknown[])[1] === undefined)).toBe(true);
	});

	it('a template with no gym starts a workout with none, exactly as before', async () => {
		gymAware();
		h.template.value = template(undefined);
		await workout.startFromTemplate('tpl-1');
		expect(workout.session!.gym).toBeUndefined();
		expect('gym' in workout.session!).toBe(false);
		expect(workout.suggestions[0]?.last).toBe('8×25kg'); // most recent anywhere
	});

	it('moving the workout re-reads the cable exercise and starts its rows where last time ended there', async () => {
		gymAware();
		h.template.value = template('Home');
		h.settings.current.autoProgression = true;
		await workout.startFromTemplate('tpl-1'); // a plain Start: rows hold the plan, the step is only offered
		expect(weights(0)).toEqual([40, 40]);
		workout.session!.exercises[1].sets[0].weight = 57.5; // typed on the bar
		await workout.setGym('  jetts ');
		expect(workout.session!.gym).toBe('jetts');
		// history at Jetts is 25 for every rep; the plan's 40 was Home's and is no floor here
		expect(workout.suggestions[0]?.last).toBe('8×25kg');
		expect(workout.suggestions[0]?.nextSets?.map((s) => s.weight)).toEqual([30, 30]); // the offer
		expect(weights(0)).toEqual([25, 25]); // the rows: no step, exactly like a plain Start
		expect(weights(1)).toEqual([57.5, 55]); // the barbell rows were not touched
		// and back: moving away and returning changes nothing
		await workout.setGym('Home');
		expect(workout.suggestions[0]?.last).toBe('8×40kg');
		expect(weights(0)).toEqual([40, 40]);
	});

	it('a workout started by accepting the suggestions keeps the step when it moves', async () => {
		gymAware();
		h.template.value = template('Home');
		h.settings.current.autoProgression = true;
		await workout.startFromTemplate('tpl-1', true);
		expect(weights(0)).toEqual([45, 45]); // Home: 40 for every rep → +5
		await workout.setGym('Jetts');
		expect(weights(0)).toEqual([30, 30]); // Jetts: 25 → +5
		await workout.setGym('Home');
		expect(weights(0)).toEqual([45, 45]);
	});

	it('leaves alone an exercise already under way, and a number the user typed', async () => {
		gymAware();
		h.template.value = template('Home');
		await workout.startFromTemplate('tpl-1');
		workout.toggleSet(0, 0); // set 1 of the row logged at 40: today's numbers are 40
		await workout.setGym('Jetts');
		expect(workout.suggestions[0]?.last).toBe('8×25kg'); // the readout still follows the gym
		expect(workout.session!.exercises[0].sets[0]).toMatchObject({ completed: true, weight: 40 });
		expect(workout.session!.exercises[0].sets[1].weight).toBe(40);
		workout.cancel();

		await workout.startFromTemplate('tpl-1');
		workout.session!.exercises[0].sets[1].weight = 37.5; // typed before logging anything
		await workout.setGym('Jetts');
		expect(weights(0)).toEqual([25, 37.5]);
	});

	it('at a gym never trained at, starts the rows from the other gym and adds nothing', async () => {
		gymAware();
		h.template.value = template('Home');
		h.settings.current.autoProgression = true;
		await workout.startFromTemplate('tpl-1', true);
		await workout.setGym('Hotel Gym');
		const sg = workout.suggestions[0]!;
		expect(sg.elsewhere).toBe('Jetts'); // the latest session that names a gym
		expect(sg.stepLabel).toBe('start at');
		expect(sg.nextSets?.map((s) => s.weight)).toEqual([25, 25]);
		expect(weights(0)).toEqual([25, 25]); // the rows say what the readout says
		// clearing the gym goes back to "most recent anywhere"
		await workout.setGym(undefined);
		expect('gym' in workout.session!).toBe(false);
		expect(workout.suggestions[0]?.elsewhere).toBeUndefined();
		expect(workout.suggestions[0]?.last).toBe('8×25kg');
	});

	it('a session that names no gym counts as here, not as another gym', async () => {
		history.push(done('untagged-row', 8, undefined, 'row', 42.5));
		try {
			gymAware();
			h.template.value = template('Home');
			await workout.startFromTemplate('tpl-1');
			// newer than Home's own 40 and not known to be anywhere else
			expect(workout.suggestions[0]?.last).toBe('8×42.5kg');
			expect(workout.suggestions[0]?.elsewhere).toBeUndefined();
		} finally {
			history.pop();
		}
	});

	it('does not guess for the same exercise twice: no readout, no fill', async () => {
		gymAware();
		const twice = template('Home');
		twice.exercises = [
			{ exerciseId: 'row', plannedSets: [{ targetWeight: 60, targetReps: 5 }] },
			{ exerciseId: 'row', plannedSets: [{ targetWeight: 30, targetReps: 15 }] }
		];
		h.template.value = twice;
		await workout.startFromTemplate('tpl-1');
		await workout.setGym('Jetts');
		expect(workout.suggestions).toEqual([null, null]);
		expect([weights(0), weights(1)]).toEqual([[60], [30]]); // the heavy and the light block keep their own
	});

	it('a quick log names no gym until the user sets one, and a rename in Settings relabels a live workout', async () => {
		await workout.startAdhoc();
		expect('gym' in workout.session!).toBe(false);
		await workout.setGym('Jetts');
		workout.relabelGym('Home', 'Somewhere Else'); // a different gym: not this workout's
		expect(workout.session!.gym).toBe('Jetts');
		workout.relabelGym('jetts', 'Jetts Asok');
		expect(workout.session!.gym).toBe('Jetts Asok');
		workout.relabelGym('Jetts Asok', undefined);
		expect('gym' in workout.session!).toBe(false);
	});

	it('re-spelling the same gym changes the name and nothing else', async () => {
		const lookup = gymAware();
		h.template.value = template('Home');
		await workout.startFromTemplate('tpl-1');
		const calls = lookup.mock.calls.length;
		await workout.setGym('HOME');
		expect(workout.session!.gym).toBe('HOME');
		expect(lookup.mock.calls.length).toBe(calls);
	});

	it('the gym is saved with the finished workout', async () => {
		gymAware();
		h.template.value = template('Home');
		await workout.startFromTemplate('tpl-1');
		workout.toggleSet(0, 0);
		await workout.finish();
		expect((h.upserted.at(-1) as WorkoutSession).gym).toBe('Home');
	});
});

describe('warm-up sets', () => {
	const bench: Exercise = {
		id: 'bench', name: 'Bench Press', equipment: 'barbell', primaryMuscles: ['Chest'], secondaryMuscles: [],
		trackingType: 'weight_reps', loadType: 'total', defaultTargetReps: 8, weightStep: 2.5, defaultRestSec: 120
	};
	const ramped: Template = {
		id: 'tpl-1', name: 'Push', groups: [], createdAt: '', updatedAt: '',
		exercises: [{ exerciseId: 'bench', plannedSets: [
			{ targetWeight: 40, targetReps: 8, targetRestSec: 60, kind: 'warmup' },
			{ targetWeight: 80, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }
		] }]
	};
	const rows = () => workout.session!.exercises[0].sets;

	beforeEach(() => {
		h.exercises.push(bench);
	});
	afterEach(() => {
		h.settings.current.autoProgression = false;
	});

	it('a workout carries the template\'s warm-ups, and working sets carry no mark', async () => {
		h.template.value = ramped;
		await workout.startFromTemplate('tpl-1');
		expect(rows().map((s) => s.kind)).toEqual(['warmup', undefined, undefined]);
		expect('kind' in rows()[1]).toBe(false);
		expect(workout.plannedRest[0]).toEqual([60, 120, 120]);
	});

	it('marks and unmarks a set — logged or not — and the mark is saved with the workout', async () => {
		h.template.value = { ...ramped, exercises: [{ exerciseId: 'bench', plannedSets: [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8 })) }] };
		await workout.startFromTemplate('tpl-1');
		workout.toggleSet(0, 0);
		workout.markWarmup(0, 0, true); // tagging the ramp-up after doing it
		expect(rows()[0]).toMatchObject({ completed: true, kind: 'warmup', weight: 80 });
		workout.markWarmup(0, 1, true);
		workout.markWarmup(0, 1, false);
		expect('kind' in rows()[1]).toBe(false);
		workout.markWarmup(0, 9, true); // no such set: nothing happens
		workout.toggleSet(0, 1);
		await workout.finish();
		const saved = h.upserted.at(-1) as WorkoutSession;
		expect(saved.exercises[0].sets.map((s) => s.kind)).toEqual(['warmup', undefined]);
	});

	it('marking a set as a warm-up after a later working set is done moves the pointer off it', async () => {
		h.template.value = { ...ramped, exercises: [{ exerciseId: 'bench', plannedSets: [0, 1, 2].map(() => ({ targetWeight: 80, targetReps: 8 })) }] };
		await workout.startFromTemplate('tpl-1');
		workout.toggleSet(0, 1);
		expect(workout.activeSet).toBe(0); // row 1 is still the first open set
		workout.markWarmup(0, 0, true); // now a skipped warm-up: set 2 done after it
		expect(workout.activeSet).toBe(2);
		expect(nextOpenSet(workout.session!.exercises, workout.activeEx, workout.activeSet)).toEqual({ ex: 0, set: 2 });
	});

	it('the last open set left is a skipped warm-up: nothing is next, and the pointed row is that skipped warm-up', async () => {
		h.template.value = { ...ramped, exercises: [{ exerciseId: 'bench', plannedSets: [{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, { targetWeight: 80, targetReps: 8 }] }] };
		await workout.startFromTemplate('tpl-1');
		expect(workout.activeSet).toBe(0); // on the warm-up
		workout.toggleSet(0, 1); // the top set first
		expect(nextOpenSet(workout.session!.exercises, workout.activeEx, workout.activeSet)).toBeNull();
		// the pointer has nowhere to go, so the row highlight must ask isSkippedWarmup (+page.svelte)
		expect(isSkippedWarmup(rows(), workout.activeSet)).toBe(true);
	});

	it('"one more set" copies the last WORKING set and is a working set', async () => {
		h.template.value = { ...ramped, exercises: [{ exerciseId: 'bench', plannedSets: [{ targetWeight: 80, targetReps: 8 }, { targetWeight: 30, targetReps: 12, kind: 'warmup' }] }] };
		await workout.startFromTemplate('tpl-1');
		workout.addSet(0);
		expect(rows().at(-1)).toMatchObject({ weight: 80, reps: 8, completed: false });
		expect('kind' in rows().at(-1)!).toBe(false);
	});

	it('typing a weight does not carry across the warm-up / working boundary', async () => {
		h.template.value = { ...ramped, exercises: [{ exerciseId: 'bench', plannedSets: [
			{ targetWeight: 80, targetReps: 8, kind: 'warmup' }, { targetWeight: 80, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }
		] }] };
		await workout.startFromTemplate('tpl-1');
		rows()[0].weight = 50; // the warm-up, made lighter
		workout.propagateWeight(0, 0, 80);
		expect(rows().map((s) => s.weight)).toEqual([50, 80, 80]);
		rows()[1].weight = 82.5; // a working set: carries to the working sets after it
		workout.propagateWeight(0, 1, 80);
		expect(rows().map((s) => s.weight)).toEqual([50, 82.5, 82.5]);
	});

	it('accepting the suggestion steps the working rows and leaves the warm-up row its own', async () => {
		h.template.value = ramped;
		h.settings.current.autoProgression = true;
		h.lastSession.value = {
			id: 'last', startedAt: '2026-06-01T08:00:00.000Z', endedAt: '2026-06-01T09:00:00.000Z', sourceTemplateId: 'tpl-1',
			exercises: [{ exerciseId: 'bench', sets: [
				{ index: 0, completed: true, weight: 40, reps: 8, kind: 'warmup' },
				{ index: 1, completed: true, weight: 80, reps: 8 }, { index: 2, completed: true, weight: 80, reps: 8 }
			] }]
		};
		await workout.startFromTemplate('tpl-1', true);
		expect(rows().map((s) => s.weight)).toEqual([40, 82.5, 82.5]);
		expect(workout.suggestions[0]).toMatchObject({ hit: true, last: '8×80kg' });
	});

	it('"apply to more sets" stays within a kind', async () => {
		h.template.value = { ...ramped, exercises: [{ exerciseId: 'bench', plannedSets: [
			{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, { targetWeight: 55, targetReps: 5, kind: 'warmup' },
			{ targetWeight: 80, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }
		] }] };
		await workout.startFromTemplate('tpl-1');
		rows()[0].weight = 45; // a warm-up made heavier: one other warm-up could take it, no working set
		expect(workout.spreadCount(0, 0, 'weight')).toBe(1);
		rows()[2].weight = 82.5; // the first working set: the other two working sets, never the ladder
		expect(workout.spreadCount(0, 2, 'weight')).toBe(2);
		expect(workout.applyToUnlogged(0, 2, 'weight')).toBe(2);
		expect(rows().map((s) => s.weight)).toEqual([45, 55, 82.5, 82.5, 82.5]);
	});

	it('"one more set" takes its rest from the working set it copies', async () => {
		h.template.value = { ...ramped, exercises: [{ exerciseId: 'bench', plannedSets: [
			{ targetWeight: 80, targetReps: 8, targetRestSec: 150 }, { targetWeight: 30, targetReps: 12, targetRestSec: 45, kind: 'warmup' }
		] }] };
		await workout.startFromTemplate('tpl-1');
		workout.addSet(0);
		expect(workout.plannedRest[0]).toEqual([150, 45, 150]);
	});

	it('in a superset, warm-ups come first and the rounds are of working sets', async () => {
		const row: Exercise = { ...bench, id: 'row', name: 'Row' };
		h.exercises.push(row);
		h.template.value = { ...ramped, groups: [{ id: 'g', restSec: 60 }], exercises: [
			{ exerciseId: 'bench', groupId: 'g', plannedSets: [
				{ targetWeight: 40, targetReps: 8, kind: 'warmup' }, { targetWeight: 55, targetReps: 5, kind: 'warmup' },
				{ targetWeight: 80, targetReps: 8 }, { targetWeight: 80, targetReps: 8 }
			] },
			{ exerciseId: 'row', groupId: 'g', plannedSets: [{ targetWeight: 60, targetReps: 8 }, { targetWeight: 60, targetReps: 8 }] }
		] };
		await workout.startFromTemplate('tpl-1');
		const order: string[] = [];
		for (let i = 0; i < 6; i++) {
			const le = workout.session!.exercises[workout.activeEx];
			const set = le.sets[workout.activeSet];
			order.push(`${le.exerciseId}:${set.kind === 'warmup' ? 'W' : 'S'}${workout.activeSet}`);
			workout.toggleSet(workout.activeEx, workout.activeSet);
		}
		// bench W, bench W, then round 1 (bench, row), round 2 (bench, row)
		expect(order).toEqual(['bench:W0', 'bench:W1', 'bench:S2', 'row:S0', 'bench:S3', 'row:S1']);
	});

	it('a lift + cardio superset rests after each round as planned on the lift (cardio has no Rest field)', async () => {
		const erg: Exercise = { ...bench, id: 'erg', name: 'Rower', equipment: 'cardio', trackingType: 'cardio', defaultRestSec: 0 };
		h.exercises.push(erg);
		h.template.value = { ...ramped, groups: [{ id: 'g', restSec: 60 }], exercises: [
			{ exerciseId: 'bench', groupId: 'g', plannedSets: [{ targetWeight: 80, targetReps: 8, targetRestSec: 150 }, { targetWeight: 80, targetReps: 8, targetRestSec: 150 }] },
			{ exerciseId: 'erg', groupId: 'g', plannedSets: [{ targetTimeSec: 60, targetRestSec: 0 }, { targetTimeSec: 60, targetRestSec: 0 }] }
		] };
		await workout.startFromTemplate('tpl-1');
		workout.toggleSet(0, 0);
		expect(workout.restForSet).toBeNull(); // straight on to the rower
		workout.toggleSet(1, 0);
		expect(workout.restForSet).toEqual({ ex: 1, set: 0 }); // the round is done
		expect(workout.restSeedSec).toBe(150); // the bench's, not the rower's 0
	});
});

describe('the Lock Screen activity', () => {
	type Sync = { sessionId: string; resting: boolean; startTime: number; endTime: number; label: string; queue: { ex: number; set: number; exerciseId: string; title: string; detail: string; restSec: number }[] };
	const last = () => h.liveSyncs.at(-1) as Sync;
	const row: Exercise = { ...press, id: 'row', name: 'Cable Row', loadType: 'total', defaultRestSec: 90 };
	const tpl: Template = {
		id: 'tpl-1', name: 'Upper', groups: [{ id: 'g', restSec: 60 }], createdAt: '', updatedAt: '',
		exercises: [
			{ exerciseId: 'press', groupId: 'g', plannedSets: [
				{ targetWeight: 6, targetReps: 12, targetRestSec: 45, kind: 'warmup' },
				{ targetWeight: 12, targetReps: 10, targetRestSec: 60 }, { targetWeight: 12, targetReps: 10, targetRestSec: 60 }
			] },
			{ exerciseId: 'row', groupId: 'g', plannedSets: [{ targetWeight: 40, targetReps: 8, targetRestSec: 90 }, { targetWeight: 40, targetReps: 8, targetRestSec: 0 }] }
		]
	};
	const start = async () => {
		h.exercises.push(row);
		h.template.value = tpl;
		await workout.startFromTemplate('tpl-1');
	};

	it('is up from the moment the workout starts, with the whole workout queued in order', async () => {
		await start();
		const sync = last();
		expect(sync.sessionId).toBe(workout.session!.id);
		expect(sync.resting).toBe(false);
		expect(sync.label).toBe('');
		expect(sync.queue.map((q) => q.exerciseId)).toEqual(['press', 'press', 'row', 'press', 'row']);
		// a superset: straight on from the press to the row, the row's rest after each round
		expect(sync.queue.map((q) => `${q.title} · ${q.detail} · ${q.restSec}`)).toEqual([
			'Dumbbell Shoulder Press · warm-up 1 · 6×12 · 45',
			'Dumbbell Shoulder Press · set 1/2 · 12×10 · 0',
			'Cable Row · set 1/2 · 40×8 · 90',
			'Dumbbell Shoulder Press · set 2/2 · 12×10 · 0',
			'Cable Row · set 2/2 · 40×8 · 0'
		]);
	});

	it('the queue is exactly the order the app itself logs sets in', async () => {
		await start();
		const queued = last().queue.map((q) => `${q.ex}:${q.set}`);
		const walked: string[] = [];
		for (let i = 0; i < queued.length; i++) {
			walked.push(`${workout.activeEx}:${workout.activeSet}`);
			workout.toggleSet(workout.activeEx, workout.activeSet);
		}
		expect(walked).toEqual(queued);
	});

	it('shows the rest and what comes next after a set is logged, and comes down when the workout ends', async () => {
		await start();
		workout.toggleSet(0, 0);
		const sync = last();
		expect(sync.resting).toBe(true);
		expect(sync.label).toBe('Dumbbell Shoulder Press');
		expect(Math.round((sync.endTime - sync.startTime) / 1000)).toBe(45);
		expect(sync.queue).toHaveLength(4);
		expect(sync.queue[0]).toMatchObject({ ex: 0, set: 1, detail: 'set 1/2 · 12×10' });
		// rest over, nothing tapped: still up, no longer counting
		jumpClock(60);
		workout.addSet(1);
		expect(last().resting).toBe(false);
		expect(last().queue).toHaveLength(5);
		expect(h.liveEnds.count).toBe(0);
		workout.cancel();
		expect(h.liveEnds.count).toBe(1);
	});

	it('a quick log with nothing in it yet is up with an empty queue; no workout to restore clears it', async () => {
		await workout.startAdhoc();
		expect(last().queue).toEqual([]);
		workout.cancel();
		h.liveEnds.count = 0;
		workout.restore(); // nothing saved
		expect(h.liveEnds.count).toBe(1);
	});

	describe('replaying what was done from it', () => {
		const done = (ex: number, set: number, atMs: number, sessionId?: string) => ({ type: 'done' as const, sessionId: sessionId ?? workout.session!.id, ex, set, atMs });

		it('logs each set as of its tap: real rest between them, and a rest that began at the last tap', async () => {
			await start();
			// phone locked; the warm-up, then 50 s later the press, then 15 s later the row
			// (straight on — no rest mid-round), then 20 s pass
			const t1 = BASE + 10_000;
			const t2 = t1 + 50_000;
			const t3 = t2 + 15_000;
			jumpClock(95);
			workout.applyLiveEvents([done(0, 0, t1), done(0, 1, t2), done(1, 0, t3)]);
			const sets = workout.session!.exercises[0].sets;
			expect(sets.map((s) => s.completed)).toEqual([true, true, false]);
			expect(sets[0].restTakenSec).toBe(50); // what it really got, not the 45 planned or the 85 since
			expect(sets[1].restTakenSec).toBeUndefined(); // no rest timed between press and row
			expect(workout.restForSet).toEqual({ ex: 1, set: 0 });
			expect(workout.restStartedAtMs).toBe(t3);
			expect(workout.restSeedSec).toBe(90);
			expect(workout.restRemaining).toBeCloseTo(70, 0); // 90 planned, 20 gone
			expect([workout.activeEx, workout.activeSet]).toEqual([0, 2]); // round 2: back to the press
		});

		it('keeps +30 s and Skip in the order they happened', async () => {
			await start();
			const t = BASE + 5_000;
			jumpClock(40);
			workout.applyLiveEvents([
				done(0, 0, t), // rest 45 s from t
				{ type: 'addRest', sessionId: workout.session!.id, endTimeMs: t + 75_000, atMs: t + 20_000 }
			]);
			expect(workout.restSeedSec).toBe(75);
			expect(workout.restRemaining).toBeCloseTo(40, 0); // 75 − 35 elapsed
			workout.applyLiveEvents([{ type: 'skipRest', sessionId: workout.session!.id, atMs: t + 30_000 }]);
			expect(workout.restForSet).toBeNull();
			expect(workout.session!.exercises[0].sets[0].restTakenSec).toBe(30); // at the tap, not at replay
		});

		it('a set with no rest planned starts none', async () => {
			await start();
			const sets = workout.session!.exercises;
			sets[0].sets.forEach((s) => (s.completed = true));
			sets[1].sets[0].completed = true;
			workout.applyLiveEvents([done(1, 1, BASE + 1_000)]);
			expect(sets[1].sets[1].completed).toBe(true);
			expect(workout.restForSet).toBeNull();
		});

		it('drops what no longer fits instead of guessing', async () => {
			await start();
			workout.toggleSet(0, 0);
			const before = JSON.stringify(workout.session);
			const rest = () => [workout.restForSet, workout.restStartedAtMs, workout.restSeedSec, workout.restRunning];
			const restBefore = JSON.stringify(rest());
			workout.applyLiveEvents([
				done(0, 0, BASE + 1_000), // already logged in the app
				done(0, 9, BASE + 2_000), // no such set
				done(7, 0, BASE + 3_000), // no such exercise
				done(0, 1, BASE + 4_000, 'some-other-workout'),
				{ type: 'addRest', sessionId: 'some-other-workout', endTimeMs: BASE + 900_000, atMs: BASE + 5_000 },
				{ type: 'skipRest', sessionId: 'some-other-workout', atMs: BASE + 6_000 }
			]);
			expect(JSON.stringify(workout.session)).toBe(before);
			expect(JSON.stringify(rest())).toBe(restBefore);
		});

		it('drops a Done whose place in the workout now holds another exercise', async () => {
			await start();
			const before = JSON.stringify(workout.session);
			// tapped for the row at position 0 — but position 0 is the press now
			workout.applyLiveEvents([{ ...done(0, 0, BASE + 1_000), exerciseId: 'row' }]);
			expect(JSON.stringify(workout.session)).toBe(before);
			workout.applyLiveEvents([{ ...done(0, 0, BASE + 2_000), exerciseId: 'press' }]);
			expect(workout.session!.exercises[0].sets[0].completed).toBe(true);
		});

		it('a Done older than what the app did since logs the set but leaves the newer rest alone', async () => {
			await start();
			jumpClock(30);
			workout.toggleSet(0, 0); // in the app, 30 s in: a 45 s rest from then
			const id = workout.session!.id;
			const sets = workout.session!.exercises[0].sets;
			workout.applyLiveEvents([
				done(0, 1, BASE + 10_000), // tapped on the Lock Screen 20 s BEFORE that
				{ type: 'addRest', sessionId: id, endTimeMs: BASE + 200_000, atMs: BASE + 12_000 }
			]);
			expect(sets[1].completed).toBe(true);
			expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
			expect(workout.restStartedAtMs).toBe(BASE + 30_000);
			expect(workout.restSeedSec).toBe(45);
			expect(sets[0].restTakenSec).toBeUndefined();
		});

		it('+30 s and Skip that followed a dropped Done are dropped with it', async () => {
			await start();
			workout.toggleSet(0, 0); // in the app: a 45 s rest from BASE
			jumpClock(20);
			const id = workout.session!.id;
			workout.applyLiveEvents([
				done(0, 0, BASE + 10_000), // already logged in the app: its rest only ever ran on the card
				{ type: 'addRest', sessionId: id, endTimeMs: BASE + 100_000, atMs: BASE + 15_000 },
				{ type: 'skipRest', sessionId: id, atMs: BASE + 18_000 }
			]);
			expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
			expect(workout.restSeedSec).toBe(45);
			expect(workout.restRunning).toBe(true);
		});

		it('a rest replayed hours after its tap is dropped, as on resume', async () => {
			await start();
			jumpClock(3 * 3600);
			workout.applyLiveEvents([done(0, 0, BASE + 150_000)]);
			expect(workout.session!.exercises[0].sets[0].completed).toBe(true);
			expect(workout.restForSet).toBeNull(); // no three-hour rest for finish() to record
		});

		it('storage that cannot be read is not "no workout": the card and its taps are left alone', () => {
			h.liveEnds.count = 0;
			globalThis.localStorage.getItem = () => {
				throw new Error('unavailable');
			};
			workout.restore();
			expect(h.liveEnds.count).toBe(0);
		});

		it('before restore() has run, nothing ends the card or takes its taps', async () => {
			vi.resetModules();
			const { workout: fresh } = await import('$lib/stores/workout.svelte');
			const internals = fresh as unknown as { reconcileLiveEvents(): Promise<void>; restLiveSync(): void };
			h.pendingEvents.value = [{ type: 'done', sessionId: 'sess-1', ex: 0, set: 0, atMs: BASE }];
			h.liveEnds.count = 0;
			// what the visibility handler does on its way in, and on its way out
			await internals.reconcileLiveEvents();
			internals.restLiveSync();
			expect(h.liveEnds.count).toBe(0);
			expect(h.pendingEvents.value).toHaveLength(1);
			// once it has run and found nothing, the card does come down
			fresh.restore();
			expect(h.liveEnds.count).toBe(1);
		});

		it('on return to the app: replays, cancels the alert native set, and re-syncs the Lock Screen', async () => {
			await start();
			const id = workout.session!.id;
			// the app is closed and comes back from its resume snapshot
			const snapshot = {
				session: JSON.parse(JSON.stringify(workout.session)), plannedRest: [[45, 60, 60], [90, 0]], meta: [press, row],
				suggestions: [null, null], activeEx: 0, activeSet: 0, restRunning: false, restSeedSec: 0, restForSet: null, restStartedAtMs: 0, restAccumSec: 0
			};
			workout.cancel();
			backing.set(RESUME_KEY, JSON.stringify(snapshot));
			h.pendingEvents.value = [{ type: 'done', sessionId: id, ex: 0, set: 0, atMs: BASE - 20_000 }];
			h.liveSyncs.length = 0;
			h.calls.cancelRestEndAlert = 0;
			workout.restore();
			await flush();
			expect(workout.session!.exercises[0].sets[0].completed).toBe(true);
			expect(workout.restRemaining).toBeCloseTo(25, 0); // 45 planned, 20 s ago
			expect(h.pendingEvents.value).toEqual([]); // consumed
			expect(h.calls.cancelRestEndAlert).toBeGreaterThanOrEqual(2); // on restore, and again for native's
			expect(h.calls.scheduled).toEqual([]); // in front, the banner owns the cue
			expect(last().resting).toBe(true);
			expect(last().queue[0]).toMatchObject({ ex: 0, set: 1 });
		});

		// A Done tap on the Lock Screen relaunches a KILLED app in the background to run the
		// intent. The store restores there, out of sight — and must not treat that as
		// "back in the app".
		describe('when the app was relaunched in the background by the tap', () => {
			const snapshotOf = () => ({
				session: JSON.parse(JSON.stringify(workout.session)), plannedRest: [[45, 60, 60], [90, 0]], meta: [press, row],
				suggestions: [null, null], activeEx: 0, activeSet: 0, restRunning: false, restSeedSec: 0, restForSet: null, restStartedAtMs: 0, restAccumSec: 0
			});
			beforeEach(() => {
				vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener: () => {} });
			});
			afterEach(() => {
				vi.unstubAllGlobals();
			});

			it('keeps the rest alert, aimed at the end of the rest the tap started', async () => {
				await start();
				const id = workout.session!.id;
				const snapshot = snapshotOf();
				workout.cancel();
				backing.set(RESUME_KEY, JSON.stringify(snapshot));
				const tap = BASE - 5_000;
				h.pendingEvents.value = [{ type: 'done', sessionId: id, ex: 0, set: 0, atMs: tap }];
				h.calls.cancelRestEndAlert = 0;
				h.calls.scheduled.length = 0;
				workout.restore();
				await flush();
				expect(workout.session!.exercises[0].sets[0].completed).toBe(true);
				expect(h.calls.cancelRestEndAlert).toBe(0); // the intent's alert is left standing…
				expect(h.calls.scheduled).toEqual([{ atMs: tap + 45_000, label: 'Dumbbell Shoulder Press' }]); // …and re-aimed at the same moment
			});

			it('leaves the alert alone when there was nothing to replay', async () => {
				await start();
				workout.toggleSet(0, 0); // resting, 45 s
				const snapshot = { ...snapshotOf(), restRunning: true, restSeedSec: 45, restForSet: { ex: 0, set: 0 }, restStartedAtMs: BASE, activeSet: 1 };
				workout.cancel();
				backing.set(RESUME_KEY, JSON.stringify(snapshot));
				h.calls.cancelRestEndAlert = 0;
				h.calls.scheduled.length = 0;
				workout.restore();
				await flush();
				// whatever is pending was placed by whoever started this rest; an intent about to
				// run will move it. Touching it from here could only race that.
				expect(h.calls.cancelRestEndAlert).toBe(0);
				expect(h.calls.scheduled).toEqual([]);
			});
		});
	});
});


describe('starting before the layout has restored', () => {
	// A route's onMount runs before the layout's restore(): a cold load of /quick used to
	// start a fresh quick log over the saved workout, and the next save wrote over it.
	it('a start reads the saved workout first and refuses to replace it', async () => {
		const saved: WorkoutSession = {
			id: 'saved', startedAt: new Date(BASE).toISOString(), sourceTemplateId: 't', title: 'Push Day',
			exercises: [{ exerciseId: 'press', groupId: null, sets: [{ index: 0, completed: true, weight: 12, reps: 10 }] }]
		};
		backing.set(RESUME_KEY, JSON.stringify({
			session: saved, plannedRest: [[60]], activeEx: 0, activeSet: 0,
			restRunning: false, restSeedSec: 0, restForSet: null, restStartedAtMs: 0, restAccumSec: 0
		}));
		vi.resetModules();
		const { workout: fresh } = await import('$lib/stores/workout.svelte');
		expect(await fresh.startAdhoc()).toEqual({ ok: false, reason: 'in-progress' });
		expect(fresh.session?.id).toBe('saved');
		expect(await fresh.startFromTemplate('tpl-1')).toEqual({ ok: false, reason: 'in-progress' });
		expect(fresh.session?.title).toBe('Push Day');
		fresh.cancel();
	});
});

describe('Skip with Undo (the status-column timer)', () => {
	/** A quick log with the press (60 s rest), its first set ticked: resting. */
	function resting() {
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 0);
	}
	const restState = () => ({
		restForSet: workout.restForSet ? { ...workout.restForSet } : null,
		restSeedSec: workout.restSeedSec,
		restRunning: workout.restRunning,
		restStartedAtMs: workout.restStartedAtMs,
		restAccumSec: workout.restAccumSec
	});
	const set0 = () => workout.session!.exercises[0].sets[0];

	it('puts the rest back exactly, its start included — and the set loses the rest Skip stamped', () => {
		resting();
		jumpClock(20);
		const before = restState();
		expect('restTakenSec' in set0()).toBe(false);
		const token = workout.skipRestUndoable();
		expect(token).not.toBeNull();
		expect(workout.restForSet).toBeNull();
		expect(set0().restTakenSec).toBe(20);
		expect(workout.skipUndoToken).toBe(token);
		h.liveSyncs.length = 0;
		jumpClock(2);
		expect(workout.undoSkipRest(token!)).toBe(true);
		expect(restState()).toEqual(before);
		expect('restTakenSec' in set0()).toBe(false); // absent again, not undefined
		// wall-clock: the two seconds since the skip were rest too
		expect(Math.round(workout.restElapsedSec)).toBe(22);
		// the Lock Screen shows the rest again
		expect((h.liveSyncs[h.liveSyncs.length - 1] as { resting: boolean }).resting).toBe(true);
		expect(workout.skipUndoToken).toBeNull();
	});
	it('restores a rest the set already carried (a value, not its absence)', () => {
		resting();
		set0().restTakenSec = 33;
		jumpClock(20);
		const token = workout.skipRestUndoable()!;
		expect(set0().restTakenSec).toBe(20);
		expect(workout.undoSkipRest(token)).toBe(true);
		expect(set0().restTakenSec).toBe(33);
	});
	it('restores a paused rest paused, with its banked time', () => {
		resting();
		jumpClock(10);
		workout.togglePause();
		jumpClock(30);
		const before = restState();
		const token = workout.skipRestUndoable()!;
		expect(workout.undoSkipRest(token)).toBe(true);
		expect(restState()).toEqual(before);
		expect(workout.restRunning).toBe(false);
		expect(Math.round(workout.restRemaining)).toBe(50);
	});
	it('restores a rest that ran over without buzzing for it a second time', () => {
		h.settings.current.hapticAtRestEnd = true;
		resting();
		vi.advanceTimersByTime(65_000);
		expect(h.calls.haptics).toBe(1);
		const token = workout.skipRestUndoable()!;
		expect(workout.undoSkipRest(token)).toBe(true);
		expect(workout.restOver).toBe(true);
		vi.advanceTimersByTime(3_000);
		expect(h.calls.haptics).toBe(1);
	});
	it('refuses after a tick or an untick', () => {
		resting();
		let token = workout.skipRestUndoable()!;
		workout.toggleSet(0, 1);
		expect(workout.skipUndoToken).toBeNull();
		workout.toggleSet(0, 1); // untick: no rest running again, and still no Undo
		expect(workout.undoSkipRest(token)).toBe(false);
		workout.cancel();
		resting();
		token = workout.skipRestUndoable()!;
		workout.toggleSet(0, 0); // untick the set the rest was for
		expect(workout.undoSkipRest(token)).toBe(false);
		expect(workout.restForSet).toBeNull();
	});
	it('refuses once another rest has started', () => {
		resting();
		const token = workout.skipRestUndoable()!;
		workout.toggleSet(0, 1); // a new rest
		expect(workout.restForSet).toEqual({ ex: 0, set: 1 });
		expect(workout.undoSkipRest(token)).toBe(false);
		expect(workout.restForSet).toEqual({ ex: 0, set: 1 }); // untouched
	});
	it('refuses after a Lock Screen replay', () => {
		resting();
		const token = workout.skipRestUndoable()!;
		workout.applyLiveEvents([{ type: 'addRest', sessionId: workout.session!.id, atMs: Date.now(), endTimeMs: Date.now() + 30_000 }]);
		expect(workout.undoSkipRest(token)).toBe(false);
		expect(workout.restForSet).toBeNull();
	});
	it('refuses when the set or its exercise is gone', () => {
		resting();
		let token = workout.skipRestUndoable()!;
		workout.removeSetAt(0, 0);
		expect(workout.undoSkipRest(token)).toBe(false);
		workout.cancel();
		resting();
		token = workout.skipRestUndoable()!;
		workout.removeExercise(0);
		expect(workout.undoSkipRest(token)).toBe(false);
		expect(workout.restForSet).toBeNull();
		// a set removed ABOVE it: another logged set now sits at its row — still refused
		workout.cancel();
		workout.startAdhoc();
		workout.addExercise(press);
		workout.toggleSet(0, 2);
		workout.toggleSet(0, 1); // resting after set 2 (row 1)
		token = workout.skipRestUndoable()!;
		workout.removeSetAt(0, 0); // row 1 is now the logged set 3
		expect(workout.session!.exercises[0].sets[1].completed).toBe(true);
		expect(workout.undoSkipRest(token)).toBe(false);
		expect(workout.restForSet).toBeNull();
	});
	it('lapses after 5 s — even if the timeout never ran — and on Finish', async () => {
		resting();
		let token = workout.skipRestUndoable()!;
		vi.advanceTimersByTime(4_900);
		expect(workout.skipUndoToken).toBe(token);
		vi.advanceTimersByTime(200);
		expect(workout.skipUndoToken).toBeNull();
		expect(workout.undoSkipRest(token)).toBe(false);
		// the page was suspended: the clock moved, the timeout did not run
		workout.toggleSet(0, 1);
		token = workout.skipRestUndoable()!;
		vi.setSystemTime(Date.now() + 6_000);
		expect(workout.undoSkipRest(token)).toBe(false);
		expect(workout.restForSet).toBeNull();
		// Finish
		workout.toggleSet(0, 2);
		token = workout.skipRestUndoable()!;
		await workout.finish();
		expect(workout.session).toBeNull();
		expect(workout.undoSkipRest(token)).toBe(false);
		// and a token from another skip never works
		resting();
		token = workout.skipRestUndoable()!;
		expect(workout.undoSkipRest(token + 1)).toBe(false);
	});
});

/** Two exercises of three sets each, and a third after them; 60 s rests. */
function threeExercises(over: { sourceTemplateId?: string | null } = {}) {
	void workout.startAdhoc();
	if (over.sourceTemplateId) workout.session!.sourceTemplateId = over.sourceTemplateId;
	workout.addExercise(press);
	workout.addExercise({ ...press, id: 'curl', name: 'Dumbbell Curl' });
	workout.addExercise({ ...press, id: 'raise', name: 'Lateral Raise' });
}
const at = () => `${workout.session!.exercises[workout.activeEx].exerciseId}${workout.activeSet}`;
const lastQueue = () => (h.liveSyncs[h.liveSyncs.length - 1] as { queue: { ex: number; set: number; restSec: number }[] }).queue;

describe('what comes next stays with the exercise you are on', () => {
	it('after skipping ahead, the rest of THAT exercise comes first, then back to the skipped one', () => {
		threeExercises();
		expect(at()).toBe('press0');
		workout.toggleSet(1, 0); // the press bench was taken: on with the curls
		expect(at()).toBe('curl1');
		workout.toggleSet(1, 1);
		expect(at()).toBe('curl2');
		workout.toggleSet(1, 2); // curls done
		expect(at()).toBe('press0');
	});
	it('the Lock Screen is handed the same order, so its Done logs the same sets', () => {
		threeExercises();
		workout.toggleSet(1, 0);
		const queued = lastQueue().map((q) => `${workout.session!.exercises[q.ex].exerciseId}${q.set}`);
		const walked: string[] = [];
		for (let i = 0; i < 8; i++) {
			walked.push(at());
			workout.toggleSet(workout.activeEx, workout.activeSet);
		}
		expect(queued).toEqual(walked);
		expect(queued.slice(0, 3)).toEqual(['curl1', 'curl2', 'press0']);
	});
	it('a Done tapped on the Lock Screen moves you on the same way', () => {
		threeExercises();
		const id = workout.session!.id;
		workout.applyLiveEvents([{ type: 'done', sessionId: id, atMs: Date.now(), ex: 1, set: 0, exerciseId: 'curl' }] as never);
		expect(at()).toBe('curl1');
	});
	it('follows the exercise when it is moved, and stays in the place of one swapped out', () => {
		threeExercises();
		workout.toggleSet(1, 0);
		workout.moveExercise(1, 1); // curls now last
		expect(at()).toBe('curl1');
		workout.swapExercise(2, { ...press, id: 'hammer', name: 'Hammer Curl' });
		expect(at()).toBe('hammer0');
	});
	it('goes back to the plain order when the exercise you were on is removed', () => {
		threeExercises();
		workout.toggleSet(1, 0);
		workout.removeExercise(1);
		expect(at()).toBe('press0');
	});
	it('in a superset it stays with the group, round by round, also when one partner is removed', () => {
		threeExercises();
		const rows = workout.session!.exercises;
		rows[1].groupId = 'g';
		rows[2].groupId = 'g';
		workout.toggleSet(1, 0);
		expect(at()).toBe('raise0');
		workout.toggleSet(2, 0);
		expect(at()).toBe('curl1');
		workout.toggleSet(1, 1);
		workout.removeExercise(1);
		expect(at()).toBe('raise1'); // not back to the press
	});
	it('survives a relaunch; a snapshot without it uses the set being rested on', async () => {
		const three = () => {
			const snap = resumeSnapshot({ restRunning: false, restForSet: null, activeEx: 1, activeSet: 1 });
			const row = (id: string, done: boolean[]) => ({
				exerciseId: id, groupId: null, sets: done.map((completed, index) => ({ index, completed, reps: 10, weight: 12 }))
			});
			snap.session.exercises = [row('press', [false, false]), row('curl', [true, false, false])] as never;
			return { ...snap, plannedRest: [[60, 60], [60, 60, 60]] };
		};
		backing.set(RESUME_KEY, JSON.stringify({ ...three(), onEx: 1 }));
		workout.restore();
		workout.toggleSet(0, 0); // onto the press by hand…
		workout.toggleSet(0, 0); // …by mistake: back to the curls
		expect(at()).toBe('curl1');
		workout.cancel();
		// build 31 kept its pointer on the press skipped: one Done would have logged that
		const old = { ...three(), activeEx: 0, activeSet: 0, restForSet: { ex: 1, set: 0 }, restRunning: true, restStartedAtMs: BASE - 10_000 };
		backing.set(RESUME_KEY, JSON.stringify(old));
		workout.restore();
		expect(at()).toBe('curl1');
		await flush();
	});
	it('an exercise added when everything else is done is next, here and on the Lock Screen', () => {
		void workout.startAdhoc();
		workout.addExercise(press, 1);
		workout.toggleSet(0, 0);
		workout.addExercise({ ...press, id: 'curl', name: 'Dumbbell Curl' });
		expect(at()).toBe('curl0');
		expect(lastQueue()[0]).toMatchObject({ ex: 1, set: 0 });
	});
});

describe('a wrong tick can be taken back whole', () => {
	const rest = () => ({ on: workout.restForSet && { ...workout.restForSet }, seed: workout.restSeedSec, start: workout.restStartedAtMs, running: workout.restRunning });
	it('gives the rest it ended back, still counting, and what it stamped on the set before', () => {
		threeExercises();
		workout.setPlannedRest(0, 0, 120);
		workout.toggleSet(0, 0);
		jumpClock(20);
		const before = rest();
		expect(before).toMatchObject({ on: { ex: 0, set: 0 }, seed: 120, running: true });
		const lastSet = workout.lastSetAtMs;
		workout.toggleSet(1, 2); // the wrong row
		expect(workout.session!.exercises[0].sets[0].restTakenSec).toBe(20);
		expect(workout.restForSet).toEqual({ ex: 1, set: 2 });
		jumpClock(5);
		workout.toggleSet(1, 2);
		expect(rest()).toEqual(before);
		expect(Math.round(workout.restElapsedSec)).toBe(25); // the time since was rest too
		expect('restTakenSec' in workout.session!.exercises[0].sets[0]).toBe(false);
		expect(workout.lastSetAtMs).toBe(lastSet);
		expect(at()).toBe('press1');
		expect((h.liveSyncs[h.liveSyncs.length - 1] as { resting: boolean }).resting).toBe(true);
	});
	it('also when that tick started no rest of its own (mid-superset)', () => {
		threeExercises();
		workout.session!.exercises[1].groupId = 'g';
		workout.session!.exercises[2].groupId = 'g';
		workout.toggleSet(0, 0);
		jumpClock(10);
		workout.toggleSet(1, 0);
		expect(workout.restForSet).toBeNull();
		workout.toggleSet(1, 0);
		expect(workout.restForSet).toEqual({ ex: 0, set: 0 });
		expect(Math.round(workout.restElapsedSec)).toBe(10);
	});
	it('a rest that ran out meanwhile comes back over, without a buzz for it', () => {
		h.settings.current.hapticAtRestEnd = true;
		threeExercises();
		workout.toggleSet(0, 0);
		jumpClock(50);
		workout.toggleSet(1, 0);
		jumpClock(30);
		workout.toggleSet(1, 0);
		vi.advanceTimersByTime(3_000);
		expect(workout.restOver).toBe(true);
		expect(h.calls.haptics).toBe(0);
	});
	it('a paused rest comes back paused', () => {
		threeExercises();
		workout.toggleSet(0, 0);
		jumpClock(10);
		workout.togglePause();
		workout.toggleSet(1, 0);
		jumpClock(30);
		workout.toggleSet(1, 0);
		expect(workout.restRunning).toBe(false);
		expect(Math.round(workout.restElapsedSec)).toBe(10);
	});
	it('finds its set again after the list moved, and gives nothing back when it is gone', () => {
		threeExercises();
		workout.toggleSet(0, 0);
		workout.toggleSet(1, 0);
		workout.moveExercise(0, 1); // press is now second
		workout.toggleSet(0, 0); // the curls' first set, unticked
		expect(workout.restForSet).toEqual({ ex: 1, set: 0 });
		workout.toggleSet(0, 0);
		workout.removeExercise(1);
		workout.toggleSet(0, 0);
		expect(workout.restForSet).toBeNull();
	});
	it('only the LAST tick: unticking an earlier set leaves the running rest alone', () => {
		threeExercises();
		workout.toggleSet(0, 0);
		workout.toggleSet(0, 1);
		workout.toggleSet(0, 2);
		workout.toggleSet(0, 0);
		expect(workout.restForSet).toEqual({ ex: 0, set: 2 });
	});
	it('after Skip, unticking starts nothing again; after Skip and Undo it does', () => {
		threeExercises();
		workout.toggleSet(0, 0);
		workout.toggleSet(1, 0);
		workout.skipRest();
		workout.toggleSet(1, 0);
		expect(workout.restForSet).toBeNull();
		workout.toggleSet(0, 1);
		workout.toggleSet(1, 0);
		workout.undoSkipRest(workout.skipRestUndoable()!);
		workout.toggleSet(1, 0);
		expect(workout.restForSet).toEqual({ ex: 0, set: 1 });
	});
});

describe('+15 once the rest is over', () => {
	it('is fifteen seconds from now, and buzzes again at its end', () => {
		h.settings.current.hapticAtRestEnd = true;
		threeExercises();
		workout.toggleSet(0, 0);
		vi.advanceTimersByTime(100_000); // 60 s rest, 40 over
		expect(h.calls.haptics).toBe(1);
		workout.adjustRest(15);
		expect(Math.round(workout.restRemaining)).toBe(15);
		expect(workout.restOver).toBe(false);
		vi.advanceTimersByTime(16_000);
		expect(h.calls.haptics).toBe(2);
	});
	it('still just lengthens one that is running', () => {
		threeExercises();
		workout.toggleSet(0, 0);
		jumpClock(20);
		workout.adjustRest(15);
		expect(workout.restSeedSec).toBe(75);
	});
});

describe('after the very last set', () => {
	it('a workout from a template rests no more, and the Lock Screen is told so', () => {
		threeExercises({ sourceTemplateId: 'shoulder-core' });
		workout.toggleSet(0, 0);
		const queue = lastQueue();
		expect(queue.map((q) => q.restSec)).toEqual([...Array(queue.length - 1).fill(60), 0]);
		for (const [e, r] of [[0, 1], [0, 2], [1, 0], [1, 1], [1, 2], [2, 0], [2, 1]]) workout.toggleSet(e, r);
		expect(workout.restForSet).toEqual({ ex: 2, set: 1 }); // one still to go
		workout.toggleSet(2, 2);
		expect(workout.restForSet).toBeNull();
	});
	describe('one more after all', () => {
		const finishAll = () => {
			threeExercises({ sourceTemplateId: 'shoulder-core' });
			workout.removeExercise(2);
			workout.removeExercise(1);
			for (const r of [0, 1, 2]) {
				workout.toggleSet(0, r);
				jumpClock(10);
			}
			expect(workout.restForSet).toBeNull();
		};
		const lastSync = () => h.liveSyncs[h.liveSyncs.length - 1] as { resting: boolean };
		it('a set added: the rest of the last one runs, counted from when it was logged', () => {
			finishAll();
			workout.addSet(0);
			expect(workout.restForSet).toEqual({ ex: 0, set: 2 });
			expect(Math.round(workout.restElapsedSec)).toBe(10);
			expect(lastSync().resting).toBe(true);
			jumpClock(30);
			workout.toggleSet(0, 3);
			expect(workout.session!.exercises[0].sets[2].restTakenSec).toBe(40);
			expect(workout.restForSet).toBeNull(); // the last one again
		});
		it('an exercise added: the same', () => {
			finishAll();
			workout.addExercise({ ...press, id: 'curl', name: 'Dumbbell Curl' });
			expect(workout.restForSet).toEqual({ ex: 0, set: 2 });
			expect(Math.round(workout.restRemaining)).toBe(50);
		});
		it('one whose rest is already over does not buzz for it', () => {
			h.settings.current.hapticAtRestEnd = true;
			finishAll();
			jumpClock(120);
			workout.addSet(0);
			vi.advanceTimersByTime(3_000);
			expect(workout.restOver).toBe(true);
			expect(h.calls.haptics).toBe(0);
		});
		it('taken away again: the workout is over, and its rest with it; added once more, it is back', () => {
			h.settings.current.hapticAtRestEnd = true;
			finishAll();
			workout.addSet(0);
			workout.removeSet(0);
			expect(workout.restForSet).toBeNull();
			expect(lastSync().resting).toBe(false);
			vi.advanceTimersByTime(90_000);
			expect(h.calls.haptics).toBe(0);
			workout.addExercise({ ...press, id: 'curl', name: 'Dumbbell Curl' });
			expect(workout.restForSet).toEqual({ ex: 0, set: 2 });
			workout.removeExercise(1);
			expect(workout.restForSet).toBeNull();
			expect(lastSync().resting).toBe(false);
			expect('restTakenSec' in workout.session!.exercises[0].sets[2]).toBe(false);
		});
		it('the last set given up while resting before it ends that rest; with others open it runs on', () => {
			threeExercises({ sourceTemplateId: 'shoulder-core' });
			workout.toggleSet(0, 0);
			workout.toggleSet(0, 1);
			workout.removeSet(0);
			expect(workout.restForSet).toEqual({ ex: 0, set: 1 }); // two exercises to go
			workout.removeExercise(2);
			expect(workout.restForSet).toEqual({ ex: 0, set: 1 });
			workout.removeExercise(1);
			expect(workout.restForSet).toBeNull();
		});
		it('nothing starts where sets were still open, or where the last set has no rest', () => {
			threeExercises({ sourceTemplateId: 'shoulder-core' });
			workout.toggleSet(0, 0);
			workout.skipRest();
			workout.addSet(0);
			expect(workout.restForSet).toBeNull();
			workout.cancel();
			finishAll();
			workout.toggleSet(0, 2);
			workout.setPlannedRest(0, 2, 0);
			workout.toggleSet(0, 2);
			workout.addExercise({ ...press, id: 'curl', name: 'Dumbbell Curl' });
			expect(workout.restForSet).toBeNull();
		});
	});
	it('nor when all that is left is a warm-up passed over', () => {
		threeExercises({ sourceTemplateId: 'shoulder-core' });
		workout.removeExercise(2);
		workout.removeExercise(1);
		workout.markWarmup(0, 0, true);
		workout.toggleSet(0, 1);
		workout.toggleSet(0, 2);
		expect(workout.restForSet).toBeNull();
	});
	it('a quick log still does: there may be another exercise to add', () => {
		threeExercises();
		workout.removeExercise(2);
		workout.removeExercise(1);
		for (const r of [0, 1, 2]) workout.toggleSet(0, r);
		expect(workout.restForSet).toEqual({ ex: 0, set: 2 });
		expect(workout.restSeedSec).toBe(60);
		workout.addSet(0);
		workout.removeSet(0);
		expect(workout.restForSet).toEqual({ ex: 0, set: 2 });
	});
});

describe('cardio rows', () => {
	it('start as one, and "Add set" repeats its time, incline, speed and distance', () => {
		void workout.startAdhoc();
		workout.addExercise(treadmill);
		const sets = workout.session!.exercises[0].sets;
		expect(sets).toHaveLength(1);
		Object.assign(sets[0], { timeSec: 600, incline: 6, speed: 5.5, distanceMeters: 900 });
		workout.addSet(0);
		expect(sets[1]).toMatchObject({ timeSec: 600, incline: 6, speed: 5.5, distanceMeters: 900, completed: false });
	});
	it('swapping to or from cardio starts at the new kind\'s own number of rows', () => {
		void workout.startAdhoc();
		workout.addExercise(press, 5);
		workout.swapExercise(0, treadmill);
		expect(workout.session!.exercises[0].sets).toHaveLength(1);
		expect(workout.plannedRest[0]).toHaveLength(1);
		workout.swapExercise(0, press);
		expect(workout.session!.exercises[0].sets).toHaveLength(3);
	});
});

describe('the header\'s target reps', () => {
	it('is the plan\'s, not the exercise\'s default, and does not follow what is typed or marked', async () => {
		h.template.value = {
			id: 't', name: 'T', createdAt: '', updatedAt: '', groups: [],
			exercises: [{ exerciseId: 'press', plannedSets: [{ targetReps: 15, kind: 'warmup' }, { targetReps: 8 }, { targetReps: 8 }, { targetReps: 6 }] }]
		};
		await workout.startFromTemplate('t');
		const le = () => workout.session!.exercises[0];
		expect(workout.plannedReps(le())).toBe('6–8');
		le().sets[3].reps = 3;
		expect(workout.plannedReps(le())).toBe('6–8');
		workout.addSet(0);
		expect(workout.plannedReps(le())).toBe('6–8');
	});
	it('is the default for an exercise added by hand, and nothing where nothing was planned', () => {
		void workout.startAdhoc();
		workout.addExercise(press);
		expect(workout.plannedReps(workout.session!.exercises[0])).toBe('10');
		workout.addExercise({ ...press, id: 'free', defaultTargetReps: undefined });
		expect(workout.plannedReps(workout.session!.exercises[1])).toBe('');
	});
});

describe('timed holds (the status-column timer)', () => {
	const plank: Exercise = {
		id: 'plank',
		name: 'Plank',
		equipment: 'bodyweight',
		primaryMuscles: ['Abs'],
		secondaryMuscles: [],
		trackingType: 'time_hold',
		loadType: 'bodyweight',
		defaultRestSec: 60
	};
	/** A quick log with a plank (3 sets, 45 s each) and the press. */
	async function holds() {
		workout.startAdhoc();
		workout.addExercise(plank);
		workout.addExercise(press);
		await flush();
		for (const set of workout.session!.exercises[0].sets) set.durationSec = 45;
	}
	const plankSets = () => workout.session!.exercises[0].sets;

	it('Stop writes the seconds actually held, ticks that set and starts its rest', async () => {
		await holds();
		expect(workout.startHold(0, 1)).toBe(true);
		expect(workout.hold).toMatchObject({ ex: 0, setIndex: 1, targetSec: 45 });
		vi.advanceTimersByTime(47_400);
		expect(workout.holdElapsedSec).toBe(47);
		h.liveSyncs.length = 0;
		expect(workout.stopHold()).toBe(47);
		expect(plankSets()[1]).toMatchObject({ completed: true, durationSec: 47 });
		expect(plankSets()[0]).toMatchObject({ completed: false, durationSec: 45 });
		expect(workout.restForSet).toEqual({ ex: 0, set: 1 });
		expect(workout.restRunning).toBe(true);
		expect(workout.restSeedSec).toBe(60);
		expect(h.calls.mediumHaptics).toBe(1); // the tick's own haptic
		expect(workout.hold).toBeNull();
		expect((h.liveSyncs[h.liveSyncs.length - 1] as { resting: boolean }).resting).toBe(true);
	});
	it('Stop returns the very seconds it wrote, whatever the 1 Hz tick\'s phase', async () => {
		await holds();
		vi.advanceTimersByTime(600); // the session's interval now ticks 0.6 s into each second
		expect(workout.startHold(0, 0)).toBe(true);
		vi.advanceTimersByTime(47_500); // the last tick was at +47.4 s into the hold
		vi.setSystemTime(Date.now() + 500); // Stop lands at +48.0 s, before the next tick
		expect(workout.holdElapsedSec).toBe(47); // what the digits said a moment ago
		const said = workout.stopHold();
		expect(said).toBe(48);
		expect(plankSets()[0].durationSec).toBe(said);
		expect(workout.holdElapsedSec).toBe(0);
	});
	it('Cancel changes nothing', async () => {
		await holds();
		const before = JSON.stringify(workout.session);
		workout.startHold(0, 0);
		vi.advanceTimersByTime(10_000);
		workout.cancelHold();
		expect(workout.hold).toBeNull();
		expect(JSON.stringify(workout.session)).toBe(before);
		expect(workout.restForSet).toBeNull();
		expect(workout.stopHold()).toBeNull(); // nothing to stop
	});
	it('ends unlogged when its set is ticked by hand or from the Lock Screen', async () => {
		await holds();
		workout.startHold(0, 0);
		workout.toggleSet(0, 0);
		expect(workout.hold).toBeNull();
		expect(plankSets()[0].durationSec).toBe(45); // the typed target, not a timed one
		workout.toggleSet(0, 0); // untick
		workout.startHold(0, 1);
		workout.applyLiveEvents([{ type: 'done', sessionId: workout.session!.id, ex: 0, set: 1, atMs: Date.now() }]);
		expect(workout.hold).toBeNull();
		expect(plankSets()[1].durationSec).toBe(45);
	});
	it('ends unlogged when its set is removed, moved, or its Hold cell edited', async () => {
		await holds();
		workout.startHold(0, 2);
		workout.removeSetAt(0, 0); // set 3 is now at row 1: not where the hold left it
		expect(workout.hold).toBeNull();
		workout.startHold(0, 1);
		workout.moveExercise(0, 1);
		expect(workout.hold).toBeNull();
		workout.moveExercise(1, -1);
		workout.startHold(0, 0);
		plankSets()[0].durationSec = 30; // typed while it ran
		vi.advanceTimersByTime(1_000);
		expect(workout.hold).toBeNull();
		expect(workout.stopHold()).toBeNull();
		expect(plankSets()[0].completed).toBe(false);
	});
	it('ticking a different set does not end it', async () => {
		await holds();
		workout.startHold(0, 0);
		workout.toggleSet(1, 0);
		expect(workout.hold).not.toBeNull();
	});
	it('buzzes once at the target, with the rest-end setting; counting goes on', async () => {
		h.settings.current.hapticAtRestEnd = true;
		await holds();
		workout.startHold(0, 0);
		vi.advanceTimersByTime(44_000);
		expect(h.calls.haptics).toBe(0);
		vi.advanceTimersByTime(2_000);
		expect(h.calls.haptics).toBe(1);
		expect(workout.hold?.reached).toBe(true);
		vi.advanceTimersByTime(30_000);
		expect(h.calls.haptics).toBe(1);
		expect(workout.holdElapsedSec).toBe(76);
		workout.cancelHold();
		h.settings.current.hapticAtRestEnd = false;
		workout.startHold(0, 0);
		vi.advanceTimersByTime(50_000);
		expect(h.calls.haptics).toBe(1); // off: no buzz
	});
	it('is refused during a rest, on a lift, on a logged set, or with one already running', async () => {
		await holds();
		expect(workout.startHold(1, 0)).toBe(false); // the press
		workout.toggleSet(0, 0);
		expect(workout.startHold(0, 1)).toBe(false); // resting
		workout.skipRest();
		expect(workout.startHold(0, 0)).toBe(false); // logged
		expect(workout.startHold(0, 1)).toBe(true);
		expect(workout.startHold(0, 2)).toBe(false); // one at a time
	});
	describe('out of sight', () => {
		function setVisible(visible: boolean) {
			vi.stubGlobal('document', { visibilityState: visible ? 'visible' : 'hidden', addEventListener: () => {} });
		}
		afterEach(() => vi.unstubAllGlobals());
		it('hands the target to an OS alert, and does not buzz again on the way back', async () => {
			h.settings.current.hapticAtRestEnd = true;
			await holds();
			workout.startHold(0, 0);
			const started = Date.now();
			vi.advanceTimersByTime(10_000);
			setVisible(false);
			workout.visibilityChanged();
			expect(h.calls.holdScheduled).toEqual([{ atMs: started + 45_000, label: 'Plank' }]);
			jumpClock(60); // locked: the alert went off
			setVisible(true);
			vi.advanceTimersByTime(1_000); // the resumed timer can tick first
			workout.visibilityChanged();
			vi.advanceTimersByTime(3_000);
			expect(h.calls.haptics).toBe(0);
			expect(h.calls.holdCancels).toBe(1);
			expect(workout.hold?.reached).toBe(true);
		});
		it('…and the event first (no tick before visibilitychange): still no second buzz', async () => {
			h.settings.current.hapticAtRestEnd = true;
			await holds();
			workout.startHold(0, 0);
			setVisible(false);
			workout.visibilityChanged();
			jumpClock(60); // locked: the alert went off
			setVisible(true);
			workout.visibilityChanged(); // before any tick
			expect(workout.hold?.reached).toBe(true);
			vi.advanceTimersByTime(3_000);
			expect(h.calls.haptics).toBe(0);
		});
		it('back before the target: the alert is dropped and the app buzzes itself', async () => {
			h.settings.current.hapticAtRestEnd = true;
			await holds();
			workout.startHold(0, 0);
			setVisible(false);
			workout.visibilityChanged();
			jumpClock(20);
			setVisible(true);
			workout.visibilityChanged();
			expect(h.calls.holdCancels).toBe(1);
			vi.advanceTimersByTime(30_000);
			expect(h.calls.haptics).toBe(1);
		});
	});
});
