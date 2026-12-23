// Active-workout state machine: drives the live screen.
// Logging is linear (exercise by exercise); superset groups render together but
// log in order — full round-cycling is a planned refinement (the data model
// already carries groupId so it can layer on without schema change).
import { getRepository } from '$lib/db';
import type { Exercise, LoggedExercise, LoggedSet, PlannedSet, WorkoutSession } from '$lib/types';
import { settings } from './settings.svelte';
import { applySuggestion, computeSuggestion, topCompletedLoad, type Suggestion } from '$lib/progression';
import { recovery } from './recovery.svelte';
import { isGymScoped, lastTimeFor, normalizeGym, planWeightsApply, sameGym } from '$lib/gyms';
import { isWarmup, lastWorkOrAny, setWarmup } from '$lib/setKind';
import { continuesRound, groupBounds, holdsRest, nextUp, restSource, upcomingSets } from '$lib/workoutOrder';
import {
	haptic,
	keepAwake,
	allowSleep,
	reacquireWakeLock,
	scheduleRestEndAlert,
	cancelRestEndAlert,
	syncWorkoutLiveActivity,
	endWorkoutLiveActivity,
	consumeWorkoutLiveEvents,
	onWorkoutLiveEvents,
	scheduleHoldTargetAlert,
	cancelHoldTargetAlert,
	type WorkoutLiveEvent
} from '$lib/native';
import { heldSeconds, holdTargetSec, isHoldExercise, restSeedAfter, UNDO_WINDOW_MS } from '$lib/workoutTimer';
import { defaultSetCount, repsLabel } from '$lib/workoutNow';
import { newId } from '$lib/id';
import { IDLE_AFTER_LAST_SET_MS } from '$lib/finishCheck';
import type { PlanRow, SetRest } from '$lib/templateSync';

// In-progress workouts are persisted here so a backgrounded or killed app (iOS
// purges the WebView under memory pressure) resumes exactly where it left off,
// timers included. This is transient, device-local resume state — not a domain
// record (sessions only reach the repository on finish()) — so localStorage is
// the right store and the repository boundary doesn't apply.
const RESUME_KEY = 'buffy:activeWorkout';

interface ResumeSnapshot {
	session: WorkoutSession;
	plannedRest: number[][];
	/** Which of those the user typed in the list. Absent in snapshots from older builds. */
	typedRest?: boolean[][];
	/** The planned set each one was started from (SetRest.from). Absent likewise. */
	planRow?: (PlanRow | null)[][];
	/** The reps each set was planned with. Absent in snapshots from builds up to 31. */
	planReps?: (number | null)[][];
	/** The exercise a set was last logged in (onRow), by position. Absent likewise. */
	onEx?: number | null;
	/** Exercise metadata parallel to session.exercises. Snapshotted (rather than
	 *  re-read on resume) so the table renders with the RIGHT columns on the first
	 *  paint, and so the Live Activity keeps the exercise name instead of falling
	 *  back to a generic "Rest". Optional — snapshots written by older builds
	 *  don't carry it and still restore. */
	meta?: Exercise[];
	/** Preserve proposals with their rows when repeated exercises are reordered. */
	suggestions?: (Suggestion | null)[];
	activeEx: number;
	activeSet: number;
	restRunning: boolean;
	restSeedSec: number;
	restForSet: { ex: number; set: number } | null;
	restStartedAtMs: number;
	restAccumSec: number;
	/** When the last set was logged (ms). Lets Finish notice a workout left running
	 *  for hours after its last set. Absent in snapshots from older builds. */
	lastSetAtMs?: number;
	/** The last set before the most recent >2 h gap, and the tick that ended the gap —
	 *  the forgotten last set, ticked on coming back to Finish (see completeSetAt). */
	idleFromMs?: number;
	resumedAtMs?: number;
	/** Restored from a build that did not keep lastSetAtMs, with sets already logged: when
	 *  the last of them happened is unknown for the rest of this workout. */
	lastSetUnknown?: boolean;
}

/** The numeric fields "apply to the rest of this exercise" can spread. REPS are
 *  deliberately absent: reps are what you actually managed on the day, and the
 *  plan already prefills them — spreading one set's outcome over the rest would
 *  overwrite the target, not fill it in. Weight and the two time metrics are the
 *  ones that genuinely repeat across a working set. */
export type SpreadField = 'weight' | 'durationSec' | 'timeSec';

/** Outcome of a start attempt. A live workout is never overwritten — the caller
 *  decides what to offer (resume it, or cancel() then start again). */
export type StartResult =
	| { ok: true; skippedExerciseIds: string[] }
	| { ok: false; reason: 'in-progress' | 'missing-template' };

/** Outcome of finish(). `nothing-logged` does NOT discard: cancel() wipes the
 *  resume snapshot and the session note, so the caller has to confirm first. */
export type FinishResult =
	| {
			status: 'saved';
			id: string;
			/** what was written: the page shows its totals before anything is read back */
			session: WorkoutSession;
			/** the rests its sets were planned, parallel to session.exercises and their sets:
			 *  a template made from this workout keeps those, never the ones taken */
			rests: SetRest[][];
	  }
	| { status: 'nothing-logged' }
	| { status: 'empty' };

/**
 * "Last time" and the suggestion for one exercise in a workout at `gym`. A machine or
 * cable exercise reads the latest session AT THAT GYM (gyms.ts); when the workout is
 * at a different gym than the template's own, the template's weights are another
 * gym's and are left out — its reps, holds and rest still apply.
 *
 * `start` is the same reading with no step added: where the rows should begin. It is
 * what a plain Start shows (rows hold the plan, the step is only offered), so it is
 * also what a move to another gym fills in.
 */
async function suggestAtGym(
	ex: Exercise,
	gym: string | undefined,
	plan: { plannedSets?: readonly PlannedSet[]; planEditedAt?: string; templateGym?: string; occurrence: number }
): Promise<{ last: WorkoutSession | undefined; suggestion: Suggestion | null; start: Suggestion | null }> {
	const repo = getRepository();
	const { last, elsewhere } = await lastTimeFor((id, opts) => repo.lastSessionForExercise(id, opts), ex, gym);
	const weightsApply = planWeightsApply(ex, plan.templateGym, gym);
	const plannedSets = plan.plannedSets && !weightsApply
		? plan.plannedSets.map((ps) => ({ ...ps, targetWeight: undefined }))
		: plan.plannedSets;
	const opts = {
		readiness: recovery.current?.band,
		plannedSets,
		occurrence: plan.occurrence,
		// a hand edit of the template's targets is about ITS gym's numbers
		planEditedAt: weightsApply ? plan.planEditedAt : undefined,
		elsewhere,
		increments: settings.current.increments // Settings → Auto-progression
	};
	return { last, suggestion: computeSuggestion(ex, last, opts), start: computeSuggestion(ex, last, { ...opts, hold: true }) };
}

/**
 * A timed hold running from the status-column timer (startHold). It remembers its set by
 * OBJECT and by position: anything else that ticks, removes, moves or edits that set
 * first cancels it, unlogged. In memory only — never in the resume snapshot, so a cold
 * relaunch mid-hold comes back with no hold running (the set is still open).
 */
export interface ActiveHold {
	session: WorkoutSession;
	le: LoggedExercise;
	set: LoggedSet;
	ex: number;
	setIndex: number;
	/** the set's Hold cell when the hold began: a change to it is an edit, and cancels */
	planned: number | undefined;
	/** what to buzz at, seconds; 0 = no target (it just counts) */
	targetSec: number;
	startedAtMs: number;
	/** the target has been reached (and buzzed for, or handed to the OS alert) */
	reached: boolean;
}

/** A rest as it stood, to be put back (Skip's Undo, a tick taken back). */
interface RestState {
	restSeedSec: number;
	restRunning: boolean;
	restStartedAtMs: number;
	restAccumSec: number;
	restHapticFired: boolean;
}

/** Everything Skip changed, for Undo (skipRestUndoable / undoSkipRest). */
interface SkipUndo {
	token: number;
	atMs: number;
	session: WorkoutSession;
	set: LoggedSet | null;
	ex: number;
	setIndex: number;
	hadTaken: boolean;
	taken: number | undefined;
	rest: RestState & { restForSet: { ex: number; set: number } };
	/** the tick that rest followed can still be taken back once the skip is undone */
	tick: TickUndo | null;
}

/**
 * Everything the last tick changed besides the set itself, so that unticking the same set
 * takes ALL of it back: a tick on the wrong row used to end the rest that was running and
 * stamp it on the set before, and unticking gave neither back.
 * The rows are held by OBJECT, so a move or a deletion in between needs no bookkeeping. In
 * memory only: after a relaunch an untick just unticks.
 */
interface TickUndo {
	set: LoggedSet;
	on: LoggedExercise | null;
	lastSetAtMs: number;
	idleFromMs: number;
	resumedAtMs: number;
	/** the rest the tick ended, and what it stamped on the set that rest was for */
	rest: (RestState & { le: LoggedExercise; set: LoggedSet; hadTaken: boolean; taken: number | undefined }) | null;
}

class WorkoutStore {
	session = $state<WorkoutSession | null>(null);
	meta = $state<Exercise[]>([]); // parallel to session.exercises
	plannedRest = $state<number[][]>([]); // seed seconds per [ex][set]
	// Parallel to exercises, like meta: repeated occurrences can have different plans.
	suggestions = $state<(Suggestion | null)[]>([]);
	/** Started with "Accept all & Start": the rows hold the suggested step, not the plan.
	 *  A move to another gym fills the same way the workout was started (see setGym). */
	private acceptedSuggestions = false;
	/** The weight THIS STORE last put in an unlogged set (the plan at Start, an accepted
	 *  step, a gym move). A cell that no longer holds it was typed by the user and is
	 *  theirs — a gym move leaves it alone. Not persisted: after a relaunch every cell
	 *  counts as typed, so a move re-reads the readouts and fills nothing. */
	private autoWeight = new WeakMap<LoggedSet, number | undefined>();
	/** Sets whose planned rest the user typed in the list (setPlannedRest). By object, so
	 *  rows can move and go without keeping a third parallel array; persisted by position. */
	private typedRest = new WeakSet<LoggedSet>();
	/** The planned set each one was started from — kept the same way, for the same reason:
	 *  after a skip, a move or a deletion it can no longer be found by counting. */
	private planRow = new WeakMap<LoggedSet, PlanRow>();

	/** The reps each set was planned with, for the exercise's header: the cell itself
	 *  becomes what was really done. Kept and persisted like the two above. */
	private planReps = new WeakMap<LoggedSet, number>();

	activeEx = $state(0);
	activeSet = $state(0);
	/** The exercise a set was last logged in: what comes next stays in it (or in its
	 *  superset) until it is done — see nextUp in $lib/workoutOrder. By object, so moving
	 *  the list around it changes nothing; persisted by position. */
	private onRow = $state.raw<LoggedExercise | null>(null);

	// Rest timer — wall-clock based. Elapsed is DERIVED from timestamps (see the
	// restElapsedSec getter), never incremented tick-by-tick, so it stays correct
	// across app backgrounding (the WebView's JS timers freeze when suspended).
	restRunning = $state(false);
	restSeedSec = $state(0);
	restForSet = $state<{ ex: number; set: number } | null>(null);
	restStartedAtMs = $state(0); // when the current running rest segment began
	restAccumSec = $state(0); // rest banked from earlier segments (before pauses)
	private restHapticFired = false;
	/** restore() has run. Until it has, "no session" means "not read yet", not "no
	 *  workout": nothing may end the Lock Screen activity or take its taps. */
	private restored = false;
	/** When the last set was logged, ms (0 = none yet). Persisted in the snapshot. */
	lastSetAtMs = 0;
	/** Where the most recent >2 h gap between sets began, and the tick that ended it
	 *  (0 = no such gap). Persisted. Lets Finish still offer to end at the real last set
	 *  after the forgotten one is ticked on the way out ($lib/finishCheck endQuestion). */
	idleFromMs = 0;
	resumedAtMs = 0;
	/** See ResumeSnapshot.lastSetUnknown. Persisted. Keeps Finish's "open N hours" warning
	 *  alive after the forgotten set is ticked on the way out (lastSetAtMs is then fresh). */
	lastSetUnknown = false;
	private liveSyncTimer: ReturnType<typeof setTimeout> | null = null;

	nowMs = $state(Date.now());
	private interval: ReturnType<typeof setInterval> | null = null;
	/** When the rest-over alert handed to the OS goes off, ms (0 = none handed off). */
	private restAlertAtMs = 0;

	/** The timed hold running, if any (see ActiveHold). .raw: it holds the store's own
	 *  row objects, which must compare as themselves. */
	hold = $state.raw<ActiveHold | null>(null);
	/** When the hold-target alert handed to the OS goes off, ms (0 = none handed off). */
	private holdAlertAtMs = 0;
	/** Skip's Undo, for UNDO_WINDOW_MS after a skip from the status-column timer. */
	private skipUndo = $state.raw<SkipUndo | null>(null);
	private skipUndoTimer: ReturnType<typeof setTimeout> | null = null;
	private undoSeq = 0;
	/** What the last tick changed, until another tick or a skipped rest (see TickUndo). */
	private tickUndo: TickUndo | null = null;

	constructor() {
		if (typeof document !== 'undefined') {
			// Returning to the foreground: refresh the clock immediately so both
			// timers jump to the real elapsed time instead of waiting for the next
			// tick (and the interval, which iOS suspended, resumes on its own).
			document.addEventListener('visibilitychange', () => this.visibilityChanged());
		}
		if (typeof window !== 'undefined') {
			// A tap was just logged natively (the intents run in this process): replay it
			// now. With the app in front nothing else would — see onWorkoutLiveEvents.
			void onWorkoutLiveEvents(() => void this.reconcileLiveEvents());
			// Auto-persist on any change — including direct set edits (reps/weight
			// inputs mutate the set object, not via a method). The deep snapshot read
			// tracks every nested field; nowMs is deliberately NOT read here so we
			// don't write every second. Removal is explicit (cancel) to avoid a
			// startup race where the first run wipes a session before restore() reads.
			$effect.root(() => {
				$effect(() => {
					if (!this.session) return;
					const snap: ResumeSnapshot = {
						session: $state.snapshot(this.session) as WorkoutSession,
						plannedRest: $state.snapshot(this.plannedRest) as number[][],
						typedRest: this.session.exercises.map((le) => le.sets.map((set) => this.typedRest.has(set))),
						planRow: this.session.exercises.map((le) => le.sets.map((set) => this.planRow.get(set) ?? null)),
						planReps: this.session.exercises.map((le) => le.sets.map((set) => this.planReps.get(set) ?? null)),
						onEx: this.onIndex,
						meta: $state.snapshot(this.meta) as Exercise[],
						suggestions: $state.snapshot(this.suggestions),
						activeEx: this.activeEx,
						activeSet: this.activeSet,
						restRunning: this.restRunning,
						restSeedSec: this.restSeedSec,
						restForSet: this.restForSet ? { ...this.restForSet } : null,
						restStartedAtMs: this.restStartedAtMs,
						restAccumSec: this.restAccumSec,
						lastSetAtMs: this.lastSetAtMs,
						idleFromMs: this.idleFromMs,
						resumedAtMs: this.resumedAtMs,
						lastSetUnknown: this.lastSetUnknown
					};
					try {
						localStorage.setItem(RESUME_KEY, JSON.stringify(snap));
					} catch {
						/* storage unavailable — resume is best-effort */
					}
					// …and the Lock Screen, a moment later. The methods sync it themselves when
					// what comes next changes; this catches the rest — a typed weight or reps, a
					// target filled in by an async read — so Done never logs a set whose target
					// the card is not showing. Debounced: typing must not cross the bridge per key.
					if (this.liveSyncTimer) clearTimeout(this.liveSyncTimer);
					this.liveSyncTimer = setTimeout(() => {
						this.liveSyncTimer = null;
						this.restLiveSync();
					}, 400);
				});
			});
		}
	}

	get active(): boolean {
		return this.session !== null;
	}
	get restElapsedSec(): number {
		if (this.restForSet == null) return 0;
		const running = this.restRunning ? (this.nowMs - this.restStartedAtMs) / 1000 : 0;
		return Math.max(0, this.restAccumSec + running);
	}
	get restRemaining(): number {
		return this.restSeedSec - this.restElapsedSec;
	}
	get restOver(): boolean {
		return this.restRemaining < 0;
	}
	get elapsedSec(): number {
		if (!this.session) return 0;
		return Math.max(0, (this.nowMs - Date.parse(this.session.startedAt)) / 1000);
	}
	get exerciseCount(): number {
		return this.session?.exercises.length ?? 0;
	}

	private ensureInterval() {
		if (this.interval) return;
		this.interval = setInterval(() => {
			this.nowMs = Date.now();
			if (this.restRunning && this.restForSet && !this.restHapticFired && this.restElapsedSec >= this.restSeedSec) {
				// Handed to the OS (the app went out of sight — this tick is the suspended timer
				// catching up, which can run before visibilitychange does): its alert was the
				// buzz, and a second one on the way back in is noise.
				if (this.restAlertAtMs > 0) this.restHapticFired = true;
				else if (settings.current.hapticAtRestEnd) {
					this.restHapticFired = true;
					haptic('double'); // rest hit zero: two buzzes, unlike a logged set's one
				}
			}
			this.holdTick();
		}, 1000);
	}
	private stopInterval() {
		if (this.interval) clearInterval(this.interval);
		this.interval = null;
	}

	async startFromTemplate(templateId: string, applySuggestions = false): Promise<StartResult> {
		// Never overwrite a live workout — same guard restore() has always had. The
		// caller decides what to offer instead (resume, or cancel() then start).
		this.restoreFirst();
		if (this.session) return { ok: false, reason: 'in-progress' };
		const repo = getRepository();
		await settings.load();
		const [tpl, exAll] = await Promise.all([repo.getTemplate(templateId), repo.listExercises()]);
		if (!tpl) return { ok: false, reason: 'missing-template' };
		const byId = new Map(exAll.map((e) => [e.id, e]));

		const meta: Exercise[] = [];
		const plannedRest: number[][] = [];
		const exercises: LoggedExercise[] = [];
		const plans: PlannedSet[][] = [];
		const planEdits: (string | undefined)[] = [];
		const planIndex: number[] = []; // the template's own position: an orphan below is skipped
		// A template can outlive an exercise it references (an interrupted sync pushes
		// templates and exercises independently). Skip the orphan rather than asserting
		// on it — every other consumer optional-chains, and a throw here reached the
		// user as a Start button that silently did nothing.
		const skippedExerciseIds: string[] = [];
		for (const [planEx, tex] of tpl.exercises.entries()) {
			const ex = byId.get(tex.exerciseId);
			if (!ex) {
				skippedExerciseIds.push(tex.exerciseId);
				continue;
			}
			meta.push(ex);
			plans.push(tex.plannedSets);
			planEdits.push(tex.targetsEditedAt);
			planIndex.push(planEx);
			plannedRest.push(
				tex.plannedSets.map((ps) => ps.targetRestSec ?? ex.defaultRestSec ?? settings.current.defaultRestSec)
			);
			exercises.push({
				exerciseId: tex.exerciseId,
				groupId: tex.groupId ?? null,
				setupNote: tex.setupNote ?? ex.setupNote,
				sets: tex.plannedSets.map((ps, i) => ({
					index: i,
					completed: false,
					reps: ps.targetReps,
					weight: ps.targetWeight,
					durationSec: ps.targetDurationSec,
					timeSec: ps.targetTimeSec,
					incline: ps.targetIncline,
					speed: ps.targetSpeed,
					distanceMeters: ps.targetDistanceMeters,
					perSide: ex.loadType === 'per_side' ? true : undefined,
					...(isWarmup(ps) ? { kind: 'warmup' as const } : {})
				}))
			});
		}

		// "Last time" history and the suggested next step come from the same object,
		// but only the STEP is the auto-progression feature — read history either way
		// so turning the setting off doesn't also blank the last-session readout.
		const sugg: (Suggestion | null)[] = [];
		const occurrences = new Map<string, number>();
		// A workout starts at its template's gym; the gym row on the workout screen moves it.
		const gym = normalizeGym(tpl.gym);
		if (settings.current.autoProgression) await recovery.inTime(); // suggestions must see today's band; never waits long for it
		for (const [i, ex] of meta.entries()) {
			const occurrence = occurrences.get(ex.id) ?? 0;
			occurrences.set(ex.id, occurrence + 1);
			const { suggestion: sg } = await suggestAtGym(ex, gym, { plannedSets: plans[i], planEditedAt: planEdits[i], templateGym: gym, occurrence });
			sugg.push(sg);
			if (sg && applySuggestions && settings.current.autoProgression) applySuggestion(exercises[i].sets, sg);
		}
		// Checked again after the reads: a start that waited on storage (or on Whoop) must
		// not land on top of a workout begun meanwhile — a quick log started while this
		// one loaded, with sets already in it, was replaced and its snapshot overwritten.
		if (this.session) return { ok: false, reason: 'in-progress' };
		this.acceptedSuggestions = applySuggestions && settings.current.autoProgression;

		this.meta = meta;
		this.plannedRest = plannedRest;
		this.suggestions = sugg;
		this.lastSetAtMs = 0;
		this.idleFromMs = 0;
		this.resumedAtMs = 0;
		this.lastSetUnknown = false;
		this.session = {
			id: newId(),
			startedAt: new Date().toISOString(),
			sourceTemplateId: templateId,
			title: tpl.name,
			exercises
		};
		if (gym) this.session.gym = gym;
		// read back through the $state proxies: those are the objects the rows are from now on
		this.session.exercises.forEach((le, e) =>
			le.sets.forEach((set, i) => {
				this.autoWeight.set(set, set.weight);
				const nth = le.sets.slice(0, i).filter((x) => isWarmup(x) === isWarmup(set)).length;
				this.planRow.set(set, { ex: planIndex[e], warmup: isWarmup(set), nth });
			})
		);
		this.session.exercises.forEach((le) => this.keepPlanReps(le));
		this.resetTimerState();
		this.pointToNext();
		this.nowMs = Date.now();
		this.ensureInterval();
		keepAwake();
		this.restLiveSync();
		return { ok: true, skippedExerciseIds };
	}

	/**
	 * A start must see the saved workout before it decides there is none. A route's own
	 * onMount runs BEFORE the layout's, which is where restore() normally happens: a cold
	 * load of /quick started a fresh quick log, restore() then found a session and
	 * stepped aside, and the next save wrote over the workout in progress.
	 */
	private restoreFirst() {
		if (!this.restored) this.restore();
	}

	async startAdhoc(): Promise<StartResult> {
		this.restoreFirst();
		if (this.session) return { ok: false, reason: 'in-progress' };
		this.meta = [];
		this.plannedRest = [];
		this.suggestions = [];
		this.acceptedSuggestions = false;
		this.lastSetAtMs = 0;
		this.idleFromMs = 0;
		this.resumedAtMs = 0;
		this.lastSetUnknown = false;
		this.session = {
			id: newId(),
			startedAt: new Date().toISOString(),
			sourceTemplateId: null,
			title: 'Quick log',
			exercises: []
		};
		this.resetTimerState();
		this.nowMs = Date.now();
		this.ensureInterval();
		keepAwake();
		this.restLiveSync();
		// A quick log has no template read to hide a settings load behind, so it happens
		// here — otherwise the workout screen paints against DEFAULT_SETTINGS (no RPE
		// column, stock default rest) until something else loads them. Deliberately
		// AFTER the session exists, so the workout is live the moment this is called
		// and only the navigation waits on the read — and a failed read must not strand
		// the caller on its loading screen, since the defaults are perfectly usable.
		try {
			await settings.load();
		} catch {
			/* keep DEFAULT_SETTINGS — the workout is already live */
		}
		// A quick log names no gym until the gym row sets one. It used to inherit the last
		// gym trained at — but a hotel session silently filed under "Home" would become
		// Home's "last time" for every machine in it, which is worse than not knowing.
		// An untagged session still counts wherever the next workout is (gyms.ts).
		return { ok: true, skippedExerciseIds: [] };
	}

	/** Resume an in-progress workout after an app restart / WebView purge. */
	restore() {
		if (this.session) return;
		this.restored = true;
		let snap: ResumeSnapshot | null = null;
		let readable = true;
		try {
			const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(RESUME_KEY) : null;
			snap = raw ? (JSON.parse(raw) as ResumeSnapshot) : null;
		} catch {
			snap = null;
			readable = false;
		}
		if (!snap?.session?.exercises?.length) {
			// No workout to come back to. If one was abandoned by killing the app, its Lock
			// Screen activity and its taps are still out there — clear both. But only on a
			// read that WORKED: storage that could not be read says nothing about whether a
			// workout is running, and clearing would throw away the user's taps.
			if (readable) endWorkoutLiveActivity();
			return;
		}

		this.plannedRest = snap.plannedRest ?? [];
		this.meta = snap.meta ?? []; // pre-meta snapshots restore empty; hydrateMeta fills them in
		// Only ever an array parallel to the exercises; anything else is recomputed.
		this.suggestions = Array.isArray(snap.suggestions) ? snap.suggestions : [];
		this.activeEx = snap.activeEx ?? 0;
		this.activeSet = snap.activeSet ?? 0;
		this.restSeedSec = snap.restSeedSec ?? 0;
		this.restForSet = snap.restForSet ?? null;
		this.restStartedAtMs = snap.restStartedAtMs ?? 0;
		this.restAccumSec = snap.restAccumSec ?? 0;
		// A snapshot from before the field existed: when its last rest began is when its
		// last set was logged (0 if no rest was running)
		this.lastSetAtMs = snap.lastSetAtMs ?? (snap.restForSet ? snap.restStartedAtMs ?? 0 : 0);
		this.idleFromMs = snap.idleFromMs ?? 0;
		this.resumedAtMs = snap.resumedAtMs ?? 0;
		this.lastSetUnknown =
			snap.lastSetUnknown ??
			(snap.lastSetAtMs === undefined && !snap.restForSet && snap.session.exercises.some((le) => le.sets.some((x) => x.completed)));
		this.restRunning = snap.restRunning ?? false;
		this.session = snap.session;
		// read back through the $state proxies: those are the objects the rows are from now on
		this.session.exercises.forEach((le, e) =>
			le.sets.forEach((set, i) => {
				if (snap.typedRest?.[e]?.[i]) this.typedRest.add(set);
				const from = snap.planRow?.[e]?.[i];
				if (from) this.planRow.set(set, from);
				const reps = snap.planReps?.[e]?.[i];
				if (reps != null) this.planReps.set(set, reps);
			})
		);
		// a snapshot from before the field: the set being rested on says which exercise it is
		this.onRow = this.session.exercises[snap.onEx ?? snap.restForSet?.ex ?? -1] ?? null;
		this.pointToNext(); // …and such a snapshot's pointer is still on the exercise skipped
		this.nowMs = Date.now();

		this.dropStaleRest();
		this.restHapticFired = this.restElapsedSec >= this.restSeedSec;

		this.ensureInterval();
		keepAwake();
		// A cold relaunch never fires visibilitychange either (nothing transitioned FROM
		// hidden in this process), so the two things that handler does on the way back in
		// have to happen here too: drop the OS "rest complete" notification, because the
		// in-app banner + haptic own the cue while we're in the foreground…
		// (Only in the foreground. A Done tap on the Lock Screen relaunches a killed app
		// IN THE BACKGROUND to run the intent, and this code runs there too: cancelling
		// then would drop the alert that tap just scheduled.)
		if (!this.outOfSight) {
			this.dropRestAlert();
			// a hold is never restored (ActiveHold): its alert, if the app was killed mid-hold, is stale
			void cancelHoldTargetAlert();
		}
		// …and replay what was done from the Lock Screen BEFORE the Activity is re-synced
		// to our state (reconcileLiveEvents ends with that sync).
		void this.reconcileLiveEvents();
		void this.hydrateMeta();
	}

	/** Re-fetch exercise metadata + suggestions for a restored session (async). */
	private async hydrateMeta() {
		const s = this.session;
		if (!s) return;
		const rows = [...s.exercises];
		const saved = new Map(rows.map((le, i) => [le, this.suggestions[i]]));
		const gymAtEntry = s.gym;
		const repo = getRepository();
		await settings.load();
		const exAll = await repo.listExercises();
		const byId = new Map(exAll.map((e) => [e.id, e]));
		const sugg = new Map<LoggedExercise, Suggestion | null>();
		const tpl = s.sourceTemplateId ? await repo.getTemplate(s.sourceTemplateId) : undefined;
		const occurrences = new Map<string, number>();
		if (settings.current.autoProgression) await recovery.inTime(); // suggestions must see today's band; never waits long for it
		for (const le of rows) {
			const preserved = saved.get(le);
			if (preserved !== undefined) {
				sugg.set(le, preserved);
				continue;
			}
			const ex = byId.get(le.exerciseId);
			if (!ex) {
				sugg.set(le, null);
				continue;
			}
			const plans = tpl?.exercises.filter((te) => te.exerciseId === ex.id) ?? [];
			// Old resume snapshots have no row association. Repeated exercises may
			// have moved or been removed, so do not attach a guessed plan to them.
			if (plans.length > 1 || rows.filter((row) => row.exerciseId === ex.id).length > 1) {
				sugg.set(le, null);
				continue;
			}
			const occurrence = occurrences.get(ex.id) ?? 0;
			occurrences.set(ex.id, occurrence + 1);
			const te = plans[occurrence];
			const { suggestion } = await suggestAtGym(ex, s.gym, { plannedSets: te?.plannedSets, planEditedAt: te?.targetsEditedAt, templateGym: tpl?.gym, occurrence });
			sugg.set(le, suggestion);
		}
		if (this.session !== s) return;
		// The user can reorder, swap or remove rows while repository reads await.
		// Commit by identity against CURRENT rows, preserving any newly added row's result.
		// ...or move the workout to another gym: setGym has since re-read the rows that are
		// tied to a gym, and what was gathered here for them is the OLD gym's.
		const moved = !sameGym(s.gym, gymAtEntry);
		this.suggestions = s.exercises.map((le, i) => {
			if (!sugg.has(le)) return this.suggestions[i] ?? null;
			if (moved && isGymScoped(byId.get(le.exerciseId))) return this.suggestions[i] ?? null;
			return sugg.get(le)!;
		});
		this.meta = s.exercises.map((le, i) => byId.get(le.exerciseId) ?? this.meta[i]);
		// meta may have arrived after restore()'s restLiveSync ran against an empty
		// array — re-sync so the Lock Screen / Island shows the exercise name, not "Rest".
		this.restLiveSync();
	}

	addExercise(ex: Exercise, sets = defaultSetCount(ex)) {
		if (!this.session) return;
		this.meta.push(ex);
		this.suggestions.push(null);
		this.plannedRest.push(Array.from({ length: sets }, () => ex.defaultRestSec ?? settings.current.defaultRestSec));
		this.session.exercises.push({
			exerciseId: ex.id,
			groupId: null,
			setupNote: ex.setupNote,
			sets: Array.from({ length: sets }, (_, i) => ({
				index: i,
				completed: false,
				reps: ex.defaultTargetReps,
				perSide: ex.loadType === 'per_side' ? true : undefined
			}))
		});
		const added = this.session.exercises[this.session.exercises.length - 1];
		this.keepPlanReps(added);
		this.restAfterAll();
		// with everything else done, this is what comes next: here and on the Lock Screen
		this.pointToNext();
		this.restLiveSync();
		// Same call swapExercise ends with: an exercise added mid-session has a history
		// too — it feeds the "last time" readout AND primes the blank cells from it.
		void this.hydrateSuggestionFor(ex, added);
	}

	/** Remove an exercise entirely from the in-progress workout (any logged sets on it are lost). */
	removeExercise(exIndex: number) {
		const s = this.session;
		if (!s || !s.exercises[exIndex]) return;
		this.dropSkipUndo();
		// taken out of a superset: its partners are what the user is still on
		if (this.onIndex === exIndex) {
			const { start, end } = this.groupBounds(exIndex);
			this.onRow = start === end ? null : s.exercises[exIndex > start ? exIndex - 1 : exIndex + 1];
		}
		s.exercises.splice(exIndex, 1);
		this.meta.splice(exIndex, 1);
		this.plannedRest.splice(exIndex, 1);
		this.suggestions.splice(exIndex, 1);

		if (this.restForSet?.ex === exIndex) {
			// the exercise we were resting for is gone — nothing left to record it against
			this.clearRest();
		} else if (this.restForSet && this.restForSet.ex > exIndex) {
			this.restForSet = { ...this.restForSet, ex: this.restForSet.ex - 1 };
		}
		this.noRestIfOver();
		this.pointToNext();
		// all sets complete: pointToNext leaves activeEx untouched,
		// which can now point past the shortened list (UI would read "2/1")
		if (this.activeEx >= s.exercises.length) {
			this.activeEx = Math.max(0, s.exercises.length - 1);
			this.activeSet = 0;
		}
		this.checkHold();
		this.restLiveSync();
	}

	/** Swap the exercise at a slot for a different one — a fresh set list at the new
	 *  exercise's defaults (same set count), since logged weight/reps only make sense
	 *  for the exercise they were logged against. */
	swapExercise(exIndex: number, newEx: Exercise) {
		const s = this.session;
		const le = s?.exercises[exIndex];
		if (!s || !le) return;
		this.dropSkipUndo();
		// the same number of sets, except to or from cardio: four rows of treadmill are not
		// four sets of bench, and one treadmill row is not one set of it
		const cardioChanged = (this.meta[exIndex]?.trackingType === 'cardio') !== (newEx.trackingType === 'cardio');
		const setCount = cardioChanged ? defaultSetCount(newEx) : le.sets.length || defaultSetCount(newEx);
		const wasOn = this.onIndex === exIndex;

		this.meta[exIndex] = newEx;
		this.suggestions[exIndex] = null;
		this.plannedRest[exIndex] = Array.from({ length: setCount }, () => newEx.defaultRestSec ?? settings.current.defaultRestSec);
		s.exercises[exIndex] = {
			exerciseId: newEx.id,
			groupId: le.groupId ?? null,
			setupNote: newEx.setupNote,
			sets: Array.from({ length: setCount }, (_, i) => ({
				index: i,
				completed: false,
				reps: newEx.defaultTargetReps,
				perSide: newEx.loadType === 'per_side' ? true : undefined
			}))
		};
		this.keepPlanReps(s.exercises[exIndex]);
		if (wasOn) this.onRow = s.exercises[exIndex]; // the same place in the workout

		if (this.restForSet?.ex === exIndex) {
			// the exercise identity changed mid-rest — nothing left to record the old rest against
			this.dropRestAlert();
			this.restRunning = false;
			this.restAccumSec = 0;
			this.restStartedAtMs = 0;
			this.restSeedSec = 0;
			this.restForSet = null;
			this.restHapticFired = false;
		}
		this.pointToNext();
		this.checkHold();
		this.restLiveSync();
		void this.hydrateSuggestionFor(newEx, s.exercises[exIndex]);
	}

	/** Fetch the last-time readout + suggestion for one exercise — used after a swap
	 *  or an add. Not gated on autoProgression: the setting governs the suggested
	 *  STEP, which the screen hides on its own; the history readout is always wanted.
	 *  With `prime` (the LoggedExercise the add/swap just created), its blank cells
	 *  are filled from that same last session. */
	private async hydrateSuggestionFor(ex: Exercise, prime?: LoggedExercise) {
		const gym = this.session?.gym;
		const before = this.session?.exercises.indexOf(prime as LoggedExercise) ?? -1;
		const occurrenceBefore = before < 0 ? 0 : this.session!.exercises.slice(0, before).filter((le) => le.exerciseId === ex.id).length;
		const { last, suggestion } = await suggestAtGym(ex, gym, { occurrence: occurrenceBefore });
		// Removed or swapped away while the lookup was in flight: leave no trace.
		// removeExercise/swapExercise deleted this entry on purpose; re-creating it
		// here would resurrect a readout for an exercise no longer on screen.
		if (!prime) return;
		const index = this.session?.exercises.indexOf(prime) ?? -1;
		if (index < 0) return;
		// The gym was changed while the lookup was in flight. For a row tied to its gym this
		// result is the old gym's — setGym's pass re-reads it. Free weights do not depend
		// on the gym, and setGym skips them, so their result still stands.
		if (isGymScoped(ex)) {
			if (!sameGym(this.session?.gym, gym)) return;
		}
		this.suggestions[index] = suggestion;
		if (prime && last) this.primeFromLast(ex, prime, last);
	}

	/**
	 * Start a just-added exercise where you left it: fill the weight (or hold time)
	 * column from the last session that logged it, the way a template-started
	 * exercise already arrives with its targets. The anchor is progression.ts's
	 * topCompletedLoad — the one definition the template editor and the "Last …"
	 * suggestion share.
	 *
	 * Only BLANK cells on UNLOGGED sets are touched. The fetch is async and the
	 * picker lands the user on the table instantly, so a number typed while it was
	 * in flight, or a set already ticked, is never overwritten. And `le` must still
	 * be in the current session — swapped, removed or finished meanwhile means the
	 * result has nowhere to go.
	 */
	private primeFromLast(ex: Exercise, le: LoggedExercise, last: WorkoutSession) {
		if (!this.session?.exercises.includes(le)) return;
		const top = topCompletedLoad(ex, last);
		if (!top) return;
		for (const s of le.sets) {
			if (s.completed) continue;
			if (isWarmup(s)) continue; // the top working load is not a warm-up weight
			if (top.weight != null && s.weight == null) {
				s.weight = top.weight;
				this.autoWeight.set(s, top.weight);
			}
			if (top.durationSec != null && s.durationSec == null) s.durationSec = top.durationSec;
		}
	}

	/**
	 * Say where this workout is happening. Exercises tied to a gym's equipment (a loaded
	 * machine or cable exercise — gyms.ts) then take their "last time" and next target
	 * from THAT gym, and the weights waiting in their rows are re-filled to match:
	 *  - the rows start where the readout says to start — what was lifted here last
	 *    time, or the template's weight when this is the template's own gym, or (never
	 *    trained here) the latest numbers from another gym;
	 *  - with the step added only if this workout was started by accepting the
	 *    suggestions; a plain Start shows the step and leaves the rows at the plan, and
	 *    a move does the same, so moving away and back changes nothing.
	 * What is never touched: a logged set; any set of an exercise that already has a
	 * logged set (those numbers are today's); a cell the user typed in; free weights;
	 * and a row whose plan cannot be told apart from another's (the same exercise twice).
	 */
	async setGym(name: string | undefined) {
		const s = this.session;
		if (!s) return;
		const next = normalizeGym(name);
		if (s.gym === next) return;
		const moved = !sameGym(s.gym, next);
		if (next) s.gym = next;
		else delete s.gym;
		if (!moved) return; // a re-spelling of the same gym: nothing to recompute
		const rows = [...s.exercises];
		const metaOf = new Map(rows.map((le, i) => [le, this.meta[i]]));
		const repo = getRepository();
		let tpl: Awaited<ReturnType<typeof repo.getTemplate>>;
		try {
			await settings.load();
			tpl = s.sourceTemplateId ? await repo.getTemplate(s.sourceTemplateId) : undefined;
		} catch {
			return; // the gym is set; the readouts catch up on the next hydrate
		}
		for (const le of rows) {
			const ex = metaOf.get(le);
			if (!ex || !isGymScoped(ex)) continue;
			const plans = tpl?.exercises.filter((te) => te.exerciseId === ex.id) ?? [];
			// The same exercise twice — in the template or on screen — cannot be paired with
			// its plan for certain once rows have moved (hydrateMeta refuses for the same
			// reason). Re-read nothing and fill nothing: a guess would put the heavy block's
			// numbers on the light one, or one flat weight across a pyramid.
			const repeated = plans.length > 1 || rows.filter((row) => row.exerciseId === ex.id).length > 1;
			const te = repeated ? undefined : plans[0];
			let read: Awaited<ReturnType<typeof suggestAtGym>> | null = null;
			if (!repeated) {
				try {
					read = await suggestAtGym(ex, next, { plannedSets: te?.plannedSets, planEditedAt: te?.targetsEditedAt, templateGym: tpl?.gym, occurrence: 0 });
				} catch {
					continue;
				}
			}
			// Finished, cancelled, or moved to yet another gym while reading: that pass owns it.
			if (this.session !== s) return;
			if (!sameGym(s.gym, next)) return;
			const index = s.exercises.indexOf(le);
			if (index < 0) continue; // removed or swapped away meanwhile
			this.suggestions[index] = read ? read.suggestion : null;
			if (!read) continue;
			if (le.sets.some((set) => set.completed)) continue; // already under way today
			const fill = this.acceptedSuggestions ? read.suggestion : read.start;
			const targets = fill ? this.gymFillTargets(le, fill) : this.planWeights(le, te, planWeightsApply(ex, tpl?.gym, next));
			le.sets.forEach((set, i) => {
				const weight = targets[i];
				if (weight == null) return;
				// only a cell still holding what this store put there; a typed number is the user's
				if (!this.autoWeight.has(set)) return;
				if (this.autoWeight.get(set) !== set.weight) return;
				set.weight = weight;
				this.autoWeight.set(set, weight);
			});
		}
	}

	/** The weight a suggestion gives each row, in row order (undefined = leave it). */
	private gymFillTargets(le: LoggedExercise, fill: Suggestion): (number | undefined)[] {
		return le.sets.map((set, i) => (fill.nextSets ? fill.nextSets[i]?.weight : isWarmup(set) ? undefined : fill.nextWeight));
	}

	/** No history anywhere: the template's own weights, where they are this gym's. */
	private planWeights(le: LoggedExercise, te: { plannedSets: PlannedSet[] } | undefined, apply: boolean): (number | undefined)[] {
		return le.sets.map((set) => (te && apply ? te.plannedSets[set.index]?.targetWeight : undefined));
	}

	/**
	 * Mark a set as a warm-up, or back as a working set (setKind.ts). Allowed on a logged
	 * set too — tagging the ramp-up after doing it is the usual order. Nothing else about
	 * the set changes: its numbers, its rest, its place in the list.
	 */
	markWarmup(exIndex: number, setIndex: number, on: boolean) {
		const set = this.session?.exercises[exIndex]?.sets[setIndex];
		if (!set) return;
		this.dropSkipUndo();
		setWarmup(set, on);
		// a warm-up with a working set done after it is skipped (setKind isSkippedWarmup):
		// the pointer moves off it, as it does off a ticked set
		this.pointToNext();
		this.restLiveSync(); // its name on the Lock Screen changed ("warm-up 1" / "set 1/3")
	}

	/**
	 * A gym was renamed, merged or removed in Settings while this workout is open: carry
	 * the new name so Finish does not save the old one back. The gym itself has not
	 * changed, so nothing is re-read or re-filled.
	 */
	relabelGym(from: string, to: string | undefined) {
		const s = this.session;
		if (!s || !s.gym || !sameGym(s.gym, from)) return;
		const next = normalizeGym(to);
		if (next) s.gym = next;
		else delete s.gym;
	}

	/** Move an exercise one slot up/down. Superset blocks travel as UNITS — the
	 *  group chip and round-cycling both assume members stay adjacent, so a
	 *  grouped exercise drags its partners along and a neighbor group is jumped
	 *  over whole. */
	moveExercise(exIndex: number, dir: -1 | 1) {
		const s = this.session;
		if (!s || !s.exercises[exIndex]) return;
		const own = this.groupBounds(exIndex);
		const neighborIndex = dir === -1 ? own.start - 1 : own.end + 1;
		if (neighborIndex < 0 || neighborIndex >= s.exercises.length) return;
		const other = this.groupBounds(neighborIndex);
		const [top, bottom] = dir === -1 ? [other, own] : [own, other];
		this.dropSkipUndo();
		// remap the rest pointer by object identity — index math across two moving
		// blocks is exactly the kind of arithmetic that grows off-by-ones
		const restLe = this.restForSet ? s.exercises[this.restForSet.ex] : null;
		const swapBlocks = <T,>(arr: T[]) => {
			const block = arr.splice(bottom.start, bottom.end - bottom.start + 1);
			arr.splice(top.start, 0, ...block);
		};
		swapBlocks(s.exercises);
		swapBlocks(this.meta);
		swapBlocks(this.plannedRest);
		swapBlocks(this.suggestions);
		if (restLe && this.restForSet) {
			this.restForSet = { ...this.restForSet, ex: s.exercises.indexOf(restLe) };
		}
		this.pointToNext();
		this.checkHold(); // a hold remembers its set's position too
		this.restLiveSync();
	}

	addSet(exIndex: number) {
		const le = this.session?.exercises[exIndex];
		if (!le) return;
		this.dropSkipUndo();
		// Copy the numbers of the last WORKING set: "one more set" after a warm-up ladder
		// means one more at the working weight, and the new set is a working set (no kind).
		const last = lastWorkOrAny(le.sets);
		le.sets.push({
			index: le.sets.length,
			completed: false,
			reps: last?.reps,
			weight: last?.weight,
			durationSec: last?.durationSec,
			// a treadmill or a rower: the same time, incline, speed and distance again
			timeSec: last?.timeSec,
			incline: last?.incline,
			speed: last?.speed,
			distanceMeters: last?.distanceMeters,
			perSide: last?.perSide
		});
		const planned = last ? this.planReps.get(last) : undefined;
		if (planned != null) this.planReps.set(le.sets[le.sets.length - 1], planned);
		// ...and its rest from that same row, not from whatever happens to be last
		const from = last ? le.sets.indexOf(last) : -1;
		const rests = this.plannedRest[exIndex];
		rests?.push((from >= 0 ? rests[from] : undefined) ?? rests[rests.length - 1] ?? settings.current.defaultRestSec);
		this.restAfterAll();
		// if everything was complete, the new set is now the workout's next target
		this.pointToNext();
		this.restLiveSync();
	}

	removeSet(exIndex: number) {
		const le = this.session?.exercises[exIndex];
		if (le) this.removeSetAt(exIndex, le.sets.length - 1);
	}

	/** Delete one set mid-workout (swipe-to-delete on a set row). The last
	 *  remaining set can't be removed — deleting the whole exercise is the
	 *  existing swipe on its header. */
	removeSetAt(exIndex: number, setIndex: number) {
		const le = this.session?.exercises[exIndex];
		if (!le || le.sets.length <= 1 || !le.sets[setIndex]) return;
		this.dropSkipUndo();
		le.sets.splice(setIndex, 1);
		le.sets.forEach((set, i) => (set.index = i));
		this.plannedRest[exIndex]?.splice(setIndex, 1);

		if (this.restForSet?.ex === exIndex) {
			if (this.restForSet.set === setIndex) {
				// the set we were resting after is gone — nothing to record the rest against
				this.clearRest();
			} else if (this.restForSet.set > setIndex) {
				this.restForSet = { ...this.restForSet, set: this.restForSet.set - 1 };
			}
		}
		this.noRestIfOver();
		this.pointToNext();
		// mirror removeExercise's clamp: with everything complete the active pointer
		// can be left past the shortened set list
		if (this.activeEx === exIndex && this.activeSet >= le.sets.length) {
			this.activeSet = Math.max(0, le.sets.length - 1);
		}
		this.checkHold();
		this.restLiveSync();
	}

	toggleSet(exIndex: number, setIndex: number) {
		const set = this.session?.exercises[exIndex]?.sets[setIndex];
		if (!set) return;
		this.dropSkipUndo(); // a tick or an untick: Skip's Undo is over
		if (set.completed) {
			set.completed = false;
			// If we were resting "for" this set, stop the timer — otherwise the active
			// pointer goes stale and the next completed set's rest gets attributed to
			// this now-incomplete set and then dropped at finish().
			if (this.restForSet && this.restForSet.ex === exIndex && this.restForSet.set === setIndex) {
				this.dropRestAlert();
				this.restRunning = false;
				this.restAccumSec = 0;
				this.restStartedAtMs = 0;
				this.restSeedSec = 0;
				this.restForSet = null;
				this.restHapticFired = false;
			}
			if (this.tickUndo?.set === set) this.takeBackTick(this.tickUndo);
			this.pointToNext();
			this.checkHold();
			this.restLiveSync();
			return;
		}
		haptic('medium'); // tactile confirm of a logged set
		this.dropRestAlert(); // clear any pending alert from the rest we just ended
		this.completeSetAt(exIndex, setIndex, Date.now());
		this.checkHold(); // ticking the held set by hand ends its hold, unlogged
		this.restLiveSync();
	}

	/**
	 * The set ticked last was unticked: put back everything else that tick changed — the
	 * rest it ended (with the time since: that was rest too), what it stamped on the set
	 * before, the exercise being trained, and when the last set was logged.
	 */
	private takeBackTick(u: TickUndo) {
		this.tickUndo = null;
		const s = this.session;
		if (!s) return;
		this.onRow = u.on;
		this.lastSetAtMs = u.lastSetAtMs;
		this.idleFromMs = u.idleFromMs;
		this.resumedAtMs = u.resumedAtMs;
		if (!u.rest || this.restForSet) return;
		// its exercise or its set may have been removed, or unticked, since
		const ex = s.exercises.indexOf(u.rest.le);
		const set = ex < 0 ? -1 : s.exercises[ex].sets.indexOf(u.rest.set);
		if (set < 0 || !u.rest.set.completed) return;
		if (u.rest.hadTaken) u.rest.set.restTakenSec = u.rest.taken;
		else delete u.rest.set.restTakenSec;
		this.restForSet = { ex, set };
		this.restSeedSec = u.rest.restSeedSec;
		this.restRunning = u.rest.restRunning;
		this.restStartedAtMs = u.rest.restStartedAtMs;
		this.restAccumSec = u.rest.restAccumSec;
		this.nowMs = Date.now();
		// it may have run out meanwhile: that is on screen, and a buzz now would be for nothing
		this.restHapticFired = u.rest.restHapticFired || this.restElapsedSec >= this.restSeedSec;
		this.dropStaleRest();
		this.syncRestEndAlert();
	}

	/**
	 * Log one set as done AT `atMs` and start the rest that follows it. Shared by the tap
	 * in the app (atMs = now) and by the replay of a Lock Screen "Done" (atMs = when it
	 * was tapped, possibly minutes ago) — which is why every time here is `atMs` and none
	 * is Date.now(): the rest the previous set got, and the moment the new rest began,
	 * are facts about the tap, not about when the app next woke up.
	 */
	private completeSetAt(exIndex: number, setIndex: number, atMs: number) {
		const le = this.session?.exercises[exIndex];
		const set = le?.sets[setIndex];
		if (!le || !set) return;
		this.tickUndo = this.beforeTick(set);
		set.completed = true;
		this.onRow = le;
		// A set ticked long after the one before is usually the forgotten last set, ticked
		// on coming back to Finish. Remember where that gap began: lastSetAtMs moving to
		// now would otherwise hide the hours left running, and Finish would save them all
		// (to Apple Health too) without asking.
		if (this.lastSetAtMs > 0 && atMs - this.lastSetAtMs > IDLE_AFTER_LAST_SET_MS) {
			this.idleFromMs = this.lastSetAtMs;
			this.resumedAtMs = atMs;
		}
		this.lastSetAtMs = Math.max(this.lastSetAtMs, atMs);
		// assign elapsed rest to whichever set we were resting on (read before reset)
		if (this.restForSet) {
			const prev = this.session!.exercises[this.restForSet.ex]?.sets[this.restForSet.set];
			const taken = this.restTakenAt(atMs);
			if (prev && taken != null) prev.restTakenSec = taken;
		}
		// The timer starts after every logged set, except inside a superset round: there
		// the workout goes straight on to the partner and the round's rest — planned on
		// its last exercise — comes after the round (see $lib/workoutOrder). Out of round
		// order (straight sets on one member) every set past the first still rests.
		const exercises = this.session!.exercises;
		const from = restSource(exercises, exIndex, setIndex, (i) => holdsRest(this.meta[i]));
		let seed = this.plannedRest[from.ex]?.[from.set] ?? settings.current.defaultRestSec;
		if (continuesRound(exercises, exIndex, setIndex)) seed = 0;
		// Nor after the very last set of a template's workout: there is nothing to rest for,
		// and a countdown (and its buzz) ran on while you were packing up.
		if (!this.restAfterLast && !nextUp(exercises, exIndex)) seed = 0;
		if (seed <= 0) {
			// A seed of 0 means "no rest for this set" — mid-round in a superset, the seeded
			// cardio machines, a blanked Rest cell. Arming the timer anyway
			// put a red "rest overage" banner and a heavy haptic on screen one second
			// after every treadmill set, so treat it as no rest at all.
			this.restRunning = false;
			this.restAccumSec = 0;
			this.restStartedAtMs = 0;
			this.restSeedSec = 0;
			this.restForSet = null;
			this.restHapticFired = false;
			this.nowMs = Date.now();
			this.pointToNext();
			return;
		}
		this.restSeedSec = seed;
		this.restForSet = { ex: exIndex, set: setIndex };
		this.restStartedAtMs = atMs;
		this.restAccumSec = 0;
		this.restRunning = true;
		this.restHapticFired = false;
		this.nowMs = Date.now();
		this.pointToNext();
	}

	/**
	 * A set or an exercise was added: if the set ticked last got no rest because it was the
	 * last of a template's workout (restAfterLast), it gets it now, counted from when it was
	 * logged. After a skipped rest or a relaunch no tick is remembered, and none starts.
	 */
	private restAfterAll() {
		const last = this.tickUndo?.set;
		if (!this.session || !last?.completed || this.restForSet) return;
		const exercises = this.session.exercises;
		const ex = exercises.findIndex((le) => le.sets.includes(last));
		if (ex < 0) return;
		const set = exercises[ex].sets.indexOf(last);
		if (continuesRound(exercises, ex, set)) return; // the added set is its partner's
		const from = restSource(exercises, ex, set, (i) => holdsRest(this.meta[i]));
		const seed = this.plannedRest[from.ex]?.[from.set] ?? settings.current.defaultRestSec;
		if (seed <= 0) return;
		this.restForSet = { ex, set };
		this.restSeedSec = seed;
		this.restStartedAtMs = this.lastSetAtMs;
		this.restAccumSec = 0;
		this.restRunning = true;
		this.nowMs = Date.now();
		this.restHapticFired = this.restElapsedSec >= seed; // no buzz for one already over
		this.dropStaleRest();
	}

	/** The other way round: a set or an exercise was removed and nothing is left to do (one
	 *  added by mistake, or the last one given up). A template's workout is over then, and
	 *  its countdown and buzz with it. tickUndo stays: adding again gives the rest back. */
	private noRestIfOver() {
		if (this.restAfterLast || !this.restForSet) return;
		if (nextUp(this.session?.exercises ?? [], null)) return;
		this.clearRest();
	}

	/** The rest is gone, with nothing recorded for it. */
	private clearRest() {
		this.dropRestAlert();
		this.restRunning = false;
		this.restAccumSec = 0;
		this.restStartedAtMs = 0;
		this.restSeedSec = 0;
		this.restForSet = null;
		this.restHapticFired = false;
	}

	/** What a tick on `set` is about to change (TickUndo). */
	private beforeTick(set: LoggedSet): TickUndo {
		const rf = this.restForSet;
		const le = rf ? this.session?.exercises[rf.ex] : undefined;
		const rested = rf ? le?.sets[rf.set] : undefined;
		return {
			set,
			on: this.onRow,
			lastSetAtMs: this.lastSetAtMs,
			idleFromMs: this.idleFromMs,
			resumedAtMs: this.resumedAtMs,
			rest:
				le && rested
					? { le, set: rested, hadTaken: 'restTakenSec' in rested, taken: rested.restTakenSec, ...this.restState() }
					: null
		};
	}

	private restState(): RestState {
		return {
			restSeedSec: this.restSeedSec,
			restRunning: this.restRunning,
			restStartedAtMs: this.restStartedAtMs,
			restAccumSec: this.restAccumSec,
			restHapticFired: this.restHapticFired
		};
	}

	/** A quick log goes on until Finish; a template's workout is over with its last set. */
	private get restAfterLast(): boolean {
		return this.session?.sourceTemplateId == null;
	}

	/** Remember the reps a fresh exercise's sets were planned with (planReps). */
	private keepPlanReps(le: LoggedExercise) {
		for (const set of le.sets) if (set.reps != null) this.planReps.set(set, set.reps);
	}

	/** The reps an exercise's working sets were planned with: "8", "8–12", or '' when none
	 *  were. Not the exercise's own default, which a template need not use. */
	plannedReps(le: LoggedExercise): string {
		return repsLabel(le.sets.filter((set) => !isWarmup(set)).map((set) => this.planReps.get(set)));
	}

	/**
	 * Left mid-rest for hours? Drop the stale rest, so the banner doesn't show a nonsense
	 * overage and finish() doesn't record a three-hour rest on the last set. Run on resume
	 * and again after a Lock Screen replay, which can start a rest that began long ago.
	 */
	private dropStaleRest() {
		if (this.restForSet && this.restElapsedAt(Date.now()) > this.restSeedSec + 3600) {
			this.restRunning = false;
			this.restForSet = null;
			this.restSeedSec = 0;
			this.restAccumSec = 0;
			this.restStartedAtMs = 0;
		}
	}

	/**
	 * The rest to record for the set being rested on, as of `atMs` — or none: not a rest
	 * gone stale (dropStaleRest's rule: over an hour past its plan — the app was left, and
	 * the gap is not a rest), and not one that began after `atMs` (Finish ending at an
	 * earlier last set).
	 */
	private restTakenAt(atMs: number): number | undefined {
		if (this.restForSet == null) return undefined;
		if (this.restRunning && atMs < this.restStartedAtMs) return undefined;
		const elapsed = this.restElapsedAt(atMs);
		if (elapsed > this.restSeedSec + 3600) return undefined;
		return Math.max(0, Math.round(elapsed));
	}

	/** Rest elapsed as of `atMs` — the wall-clock getter, at a moment that may be past. */
	private restElapsedAt(atMs: number): number {
		if (this.restForSet == null) return 0;
		const running = this.restRunning ? (atMs - this.restStartedAtMs) / 1000 : 0;
		return Math.max(0, this.restAccumSec + running);
	}

	/** Carry an edited weight down to the LATER planned sets of the same exercise that
	 *  still hold the value it replaced. `previous` is what the cell held before the
	 *  edit (captured on focus), which is what keeps a deliberate pyramid or drop set
	 *  intact — only sets that agreed with the old number follow the new one. */
	propagateWeight(exIndex: number, setIndex: number, previous: number | undefined) {
		const le = this.session?.exercises[exIndex];
		const edited = le?.sets[setIndex];
		if (!le || !edited || edited.weight == null || edited.weight === previous) return;
		for (let i = setIndex + 1; i < le.sets.length; i++) {
			const s = le.sets[i];
			if (s.completed) continue; // already logged — its number is a record, not a plan
			// a warm-up's weight is its own: it neither takes nor gives the working weight
			if (isWarmup(s) !== isWarmup(edited)) continue;
			if (s.weight === previous) s.weight = edited.weight;
		}
	}

	/** Sets of the same exercise that "apply to the rest" would actually change:
	 *  not the source, not completed, and not already holding the value. Zero means
	 *  the affordance has nothing to do and must not be offered — which is the
	 *  common case, because propagateWeight above has usually already carried it. */
	private spreadTargets(exIndex: number, setIndex: number, field: SpreadField): LoggedSet[] {
		const le = this.session?.exercises[exIndex];
		const src = le?.sets[setIndex];
		if (!le || !src) return [];
		const value = src[field];
		if (value == null) return [];
		// Same kind only: "one number everywhere" means every WORKING set (or every warm-up).
		// With a ladder above the working sets, an unfiltered spread offered the working
		// weight to exactly the warm-ups, and a warm-up weight to every working set.
		return le.sets.filter((s, i) => i !== setIndex && !s.completed && isWarmup(s) === isWarmup(src) && s[field] !== value);
	}

	/** How many sets the value would reach — drives the label, so the user sees the
	 *  blast radius before tapping. */
	spreadCount(exIndex: number, setIndex: number, field: SpreadField): number {
		return this.spreadTargets(exIndex, setIndex, field).length;
	}

	/** Copy one set's weight/hold/time onto every UNLOGGED set of the same exercise.
	 *  Deliberately different from propagateWeight: that one only follows sets that
	 *  still agreed with the old value (so a pyramid survives an edit) and runs
	 *  automatically. This is the user explicitly asking for one number everywhere,
	 *  so it overwrites whatever the other sets hold.
	 *
	 *  A COMPLETED set is never touched. Its numbers are a record of what was
	 *  actually lifted, not a plan — rewriting them would falsify history, and the
	 *  volume/PR math downstream reads exactly these values. Returns how many sets
	 *  changed. */
	applyToUnlogged(exIndex: number, setIndex: number, field: SpreadField): number {
		const targets = this.spreadTargets(exIndex, setIndex, field);
		const value = this.session?.exercises[exIndex]?.sets[setIndex]?.[field];
		if (value == null) return 0;
		for (const s of targets) s[field] = value;
		return targets.length;
	}

	/** −15 / +15. Once the rest has run out, +15 is fifteen seconds from NOW: added to its
	 *  old length, with 40 s gone past, it only made the overage smaller. */
	adjustRest(delta: number) {
		this.nowMs = Date.now();
		this.restSeedSec = restSeedAfter(this.restSeedSec, this.restElapsedSec, delta);
		if (this.restElapsedSec < this.restSeedSec) this.restHapticFired = false; // re-arm if we pushed past the buzz
		this.restLiveSync();
	}
	/** Set the running rest timer to an absolute duration (tap-to-edit on the banner). */
	setRestSeed(sec: number) {
		this.restSeedSec = Math.max(5, Math.round(sec || 0));
		if (this.restElapsedSec < this.restSeedSec) this.restHapticFired = false;
		this.restLiveSync();
	}
	/** Change the planned rest (timer seed) for an upcoming set. 0 is kept as an
	 *  explicit "no rest" (blank the cell to get it; toggleSet then starts no timer);
	 *  anything else floors at 5s like adjustRest, so a 1-second countdown can't be
	 *  typed in by accident. */
	setPlannedRest(exIndex: number, setIndex: number, sec: number) {
		const row = this.plannedRest[exIndex];
		if (!row || setIndex >= row.length) return;
		const v = Math.round(sec || 0);
		// marked first: the write below is what the resume snapshot is taken on
		const set = this.session?.exercises[exIndex]?.sets[setIndex];
		if (set) this.typedRest.add(set);
		row[setIndex] = v > 0 ? Math.max(5, v) : 0;
	}
	/** Free-text note for the whole session. */
	setNote(text: string) {
		if (this.session) this.session.note = text;
	}
	togglePause() {
		if (this.restRunning) {
			// bank the running segment, then freeze
			this.restAccumSec = Math.max(0, this.restAccumSec + (Date.now() - this.restStartedAtMs) / 1000);
			this.restRunning = false;
		} else {
			this.restStartedAtMs = Date.now();
			this.nowMs = Date.now();
			this.restRunning = true;
		}
		this.restLiveSync();
	}
	skipRest() {
		this.dropSkipUndo();
		// the rest after the last tick was called off on purpose: unticking that set is
		// then only an untick, and must not start the rest before it again
		this.tickUndo = null;
		if (this.restForSet) {
			const prev = this.session?.exercises[this.restForSet.ex]?.sets[this.restForSet.set];
			// not a rest gone stale: Skip is the obvious way to clear the overage left by hours
			// away, and it recorded the whole gap (then templates seeded a 3-hour rest from it)
			const taken = this.restTakenAt(Date.now());
			if (prev && taken != null) prev.restTakenSec = taken;
		}
		this.dropRestAlert();
		this.restRunning = false;
		this.restAccumSec = 0;
		this.restStartedAtMs = 0;
		this.restSeedSec = 0;
		this.restForSet = null;
		this.restHapticFired = false;
		this.restLiveSync();
	}

	/**
	 * Skip the rest, keeping what it changed for an Undo (every Skip on screen sits where a
	 * thumb can catch it by mistake). Returns the token Undo must hand
	 * back, or null when there was no rest. The Undo lapses after UNDO_WINDOW_MS, and at
	 * once on anything else that changes the workout (dropSkipUndo's callers).
	 */
	skipRestUndoable(): number | null {
		const s = this.session;
		const rf = this.restForSet;
		if (!s || !rf) return null;
		const set = s.exercises[rf.ex]?.sets[rf.set] ?? null;
		const undo: SkipUndo = {
			token: ++this.undoSeq,
			atMs: Date.now(),
			session: s,
			set,
			ex: rf.ex,
			setIndex: rf.set,
			// skipRest stamps restTakenSec on that set: put back its value, or its absence
			hadTaken: set ? 'restTakenSec' in set : false,
			taken: set?.restTakenSec,
			rest: { restForSet: { ...rf }, ...this.restState() },
			tick: this.tickUndo
		};
		this.skipRest();
		this.skipUndo = undo;
		this.skipUndoTimer = setTimeout(() => {
			if (this.skipUndo?.token === undo.token) this.dropSkipUndo();
		}, UNDO_WINDOW_MS);
		return undo.token;
	}

	/** The token of the Skip that can still be undone, or null. */
	get skipUndoToken(): number | null {
		return this.skipUndo?.token ?? null;
	}

	/**
	 * Put the skipped rest back exactly as it was — its set, seed, start, banked time,
	 * pause and buzz, and the rest stamped on its set — and tell the Lock Screen and the
	 * rest alert. The rest keeps wall-clock time: restoring its original start is right,
	 * the seconds since the skip were rest too. Refuses (false) once anything else has
	 * changed: a tick, another rest, a Lock Screen replay, the set gone or moved, Finish,
	 * another workout, or the window over.
	 */
	undoSkipRest(token: number): boolean {
		const u = this.skipUndo;
		if (!u || u.token !== token) return false;
		this.dropSkipUndo();
		if (Date.now() - u.atMs > UNDO_WINDOW_MS) return false;
		const s = this.session;
		if (!s || s !== u.session) return false;
		if (this.restForSet != null || this.hold != null) return false;
		const set = s.exercises[u.ex]?.sets[u.setIndex] ?? null;
		if (set !== u.set) return false;
		if (set) {
			if (!set.completed) return false;
			if (u.hadTaken) set.restTakenSec = u.taken;
			else delete set.restTakenSec;
		}
		this.restForSet = { ...u.rest.restForSet };
		this.restSeedSec = u.rest.restSeedSec;
		this.restRunning = u.rest.restRunning;
		this.restStartedAtMs = u.rest.restStartedAtMs;
		this.restAccumSec = u.rest.restAccumSec;
		this.restHapticFired = u.rest.restHapticFired;
		this.tickUndo = u.tick;
		this.nowMs = Date.now();
		this.syncRestEndAlert();
		this.restLiveSync();
		return true;
	}

	private dropSkipUndo() {
		if (this.skipUndoTimer) clearTimeout(this.skipUndoTimer);
		this.skipUndoTimer = null;
		if (this.skipUndo) this.skipUndo = null;
	}

	/**
	 * Start timing a hold on an OPEN set of a time-hold exercise (the status-column
	 * timer's Start). Not while a rest or another hold runs. Changes no data: only Stop
	 * writes, and only through the set's Hold cell and the normal tick.
	 */
	startHold(exIndex: number, setIndex: number): boolean {
		const s = this.session;
		if (!s || this.hold || this.restForSet) return false;
		const le = s.exercises[exIndex];
		const set = le?.sets[setIndex];
		const ex = this.meta[exIndex];
		if (!le || !set || set.completed || !isHoldExercise(ex)) return false;
		this.dropSkipUndo();
		const now = Date.now();
		this.hold = { session: s, le, set, ex: exIndex, setIndex, planned: set.durationSec, targetSec: holdTargetSec(set, ex), startedAtMs: now, reached: false };
		this.nowMs = now;
		this.ensureInterval();
		return true;
	}

	/** Whole seconds held so far (what Stop would log). */
	get holdElapsedSec(): number {
		return this.hold ? heldSeconds(this.hold.startedAtMs, this.nowMs) : 0;
	}

	/**
	 * Stop the hold and log it: the seconds actually held go into the set's Hold cell —
	 * the same field a typed edit writes, so the normal snapshot persists it — and the set
	 * is ticked through toggleSet (its haptic, its rest, the Lock Screen). Nothing is
	 * logged if the set was ticked, removed, moved or edited meanwhile. Returns the
	 * seconds written (null: nothing was), read from ONE clock reading that also moves
	 * nowMs — so what is announced, what the digits last said and what is stored agree.
	 */
	stopHold(): number | null {
		const h = this.hold;
		if (!h) return null;
		if (!this.holdStillValid(h)) {
			this.cancelHold();
			return null;
		}
		const now = Date.now();
		this.nowMs = now;
		const held = heldSeconds(h.startedAtMs, now);
		this.hold = null;
		this.dropHoldAlert();
		h.set.durationSec = held;
		this.toggleSet(h.ex, h.setIndex);
		return held;
	}

	/** Throw the running hold away: nothing is written. */
	cancelHold() {
		if (!this.hold) return;
		this.hold = null;
		this.dropHoldAlert();
	}

	private holdStillValid(h: ActiveHold): boolean {
		const s = this.session;
		if (!s || s !== h.session) return false;
		if (s.exercises[h.ex] !== h.le) return false;
		if (h.le.sets[h.setIndex] !== h.set) return false;
		if (h.set.completed) return false;
		if (h.set.durationSec !== h.planned) return false;
		return isHoldExercise(this.meta[h.ex]);
	}

	/** After anything that can tick, remove, move or edit sets: a hold whose set is no
	 *  longer what it was ends, unlogged. */
	private checkHold() {
		if (this.hold && !this.holdStillValid(this.hold)) this.cancelHold();
	}

	/** Every second while a hold runs: drop it if its set changed; at the target, ONE
	 *  heavy buzz — the rest-end setting, and not if the OS alert already went off. */
	private holdTick() {
		const h = this.hold;
		if (!h) return;
		if (!this.holdStillValid(h)) {
			this.cancelHold();
			return;
		}
		if (h.reached || h.targetSec <= 0) return;
		if ((this.nowMs - h.startedAtMs) / 1000 < h.targetSec) return;
		this.hold = { ...h, reached: true };
		if (this.holdAlertAtMs > 0) return; // handed to the OS: its alert was the buzz
		if (settings.current.hapticAtRestEnd) haptic('heavy');
	}

	/** The hold-target alert, like the rest's: scheduled while out of sight, else dropped
	 *  — and coming back after it went off counts as reached (no second buzz). */
	private syncHoldAlert() {
		const h = this.hold;
		if (this.outOfSight && h && h.targetSec > 0 && !h.reached) {
			const at = h.startedAtMs + h.targetSec * 1000;
			if (at > Date.now()) {
				void scheduleHoldTargetAlert(at, this.meta[h.ex]?.name);
				this.holdAlertAtMs = at;
				return;
			}
		}
		if (h && this.holdAlertAtMs > 0 && this.holdAlertAtMs <= Date.now()) this.hold = { ...h, reached: true };
		this.dropHoldAlert();
	}
	private dropHoldAlert() {
		if (this.holdAlertAtMs === 0) return;
		this.holdAlertAtMs = 0;
		void cancelHoldTargetAlert();
	}

	private resetTimerState() {
		this.restRunning = false;
		this.restAccumSec = 0;
		this.restStartedAtMs = 0;
		this.restSeedSec = 0;
		this.restForSet = null;
		this.restHapticFired = false;
		this.activeEx = 0;
		this.activeSet = 0;
		this.onRow = null;
		this.tickUndo = null;
	}

	/**
	 * Keep the Lock Screen / Dynamic Island activity in step with the workout. It lasts
	 * the whole workout: the rest countdown while one is running, and always the next
	 * set with a Done button. Native gets the REST OF THE WORKOUT in order, because Done
	 * is handled while this code is suspended (see native.ts and $lib/workoutOrder).
	 */
	private restLiveSync() {
		const s = this.session;
		if (!s) {
			// before restore() "no session" only means "not read yet"
			if (this.restored) endWorkoutLiveActivity();
			return;
		}
		const now = Date.now();
		const remaining = this.restSeedSec - this.restElapsedAt(now);
		let resting = false;
		if (this.restRunning && this.restForSet) resting = remaining > 0.5;
		syncWorkoutLiveActivity({
			sessionId: s.id,
			resting,
			startTime: now,
			endTime: resting ? now + remaining * 1000 : now,
			label: resting ? (this.meta[this.restForSet!.ex]?.name ?? 'Rest') : '',
			queue: upcomingSets(
				$state.snapshot(s.exercises) as LoggedExercise[],
				$state.snapshot(this.meta) as Exercise[],
				$state.snapshot(this.plannedRest) as number[][],
				settings.current.defaultRestSec,
				this.activeEx,
				this.activeSet,
				undefined,
				this.restAfterLast
			)
		});
	}

	/**
	 * Replay what was done from the Lock Screen while the app was not in front, in the
	 * order it happened: sets logged with Done, +30 s, Skip. Each event carries the time
	 * of its tap and is applied AS OF that time, so a set logged ten minutes ago gets the
	 * rest it really had and starts a rest that really began then.
	 *
	 * Anything that no longer fits is dropped rather than guessed at: another workout's
	 * events, a set that does not exist or is already logged.
	 */
	applyLiveEvents(events: readonly WorkoutLiveEvent[]) {
		const s = this.session;
		if (!s) return;
		if (events.length) this.dropSkipUndo(); // a replay changes the rest under an Undo
		// Whether the rest a +30 s or Skip refers to is the one running here. A Done that
		// is dropped started a rest only on the Lock Screen; what follows it belongs to
		// that rest, and stretching or ending this one with it would be wrong.
		let sameRest = true;
		for (const event of events) {
			if (event.sessionId !== s.id) continue;
			// Something already happened in the app AFTER this tap (a set ticked, so a rest
			// started later): replaying the tap as of its time would rewind that.
			const late = this.restForSet != null && event.atMs < this.restStartedAtMs;
			if (event.type === 'done') {
				const ex = s.exercises[event.ex];
				const set = ex?.sets[event.set];
				// the exercises moved since the tap: that position is another exercise now
				const moved = event.exerciseId != null && ex?.exerciseId !== event.exerciseId;
				if (!set || moved || set.completed) {
					sameRest = false;
					continue;
				}
				if (late) {
					// log it, but leave the rest the app has since started alone
					set.completed = true;
					this.pointToNext();
					continue;
				}
				this.completeSetAt(event.ex, event.set, event.atMs);
				sameRest = true;
			} else if (event.type === 'addRest') {
				if (!sameRest || late || !this.restForSet || !this.restRunning) continue;
				// the rest now ends at endTimeMs: the seed that makes that true
				const seed = this.restAccumSec + (event.endTimeMs - this.restStartedAtMs) / 1000;
				this.restSeedSec = Math.max(5, Math.round(seed));
			} else {
				if (!sameRest || late || !this.restForSet) continue;
				// Stamp the rest that had elapsed AT THE TAP, not at replay time — the wall-clock
				// elapsed includes every minute the app stayed away after it and would inflate
				// the previous set's recorded rest.
				const prev = s.exercises[this.restForSet.ex]?.sets[this.restForSet.set];
				const taken = this.restTakenAt(event.atMs);
				if (prev && taken != null) prev.restTakenSec = taken;
				this.tickUndo = null; // as skipRest does
				this.restRunning = false;
				this.restAccumSec = 0;
				this.restStartedAtMs = 0;
				this.restSeedSec = 0;
				this.restForSet = null;
			}
		}
		this.dropStaleRest();
		this.nowMs = Date.now();
		// A rest that ran out while away already had its alert from the OS: no second buzz.
		this.restHapticFired = this.restForSet != null && this.restElapsedSec >= this.restSeedSec;
		this.checkHold(); // a Done on the Lock Screen for the held set ends the hold, unlogged
	}

	/** Take the Lock Screen's events, replay them, and hand it the workout as it now stands. */
	private async reconcileLiveEvents() {
		// No workout in memory: either restore() has not run yet, or there is none. Either
		// way the taps are not ours to take — leave them for the restore, or for end().
		if (!this.session) {
			this.restLiveSync();
			return;
		}
		const events = await consumeWorkoutLiveEvents();
		if (events.length) {
			this.applyLiveEvents(events);
			// The intents aimed the OS alert at the rest THEY started; the replay has just
			// made that our rest, so the alert is ours to place again (or to drop, in front).
			this.syncRestEndAlert();
		} else if (this.restForSet) {
			// Back from hours away with the app still in memory (no restore ran): drop a stale
			// rest here too, or the banner shows a three-hour "overage" (applyLiveEvents ends
			// with the same call when there were taps to replay).
			this.dropStaleRest();
			if (!this.restForSet) this.syncRestEndAlert();
		}
		this.restLiveSync();
	}

	/** The page went out of sight or came back (visibilitychange; public for the tests). */
	visibilityChanged() {
		if (!this.outOfSight) {
			this.nowMs = Date.now();
			this.syncRestEndAlert(); // back in-app — the on-screen + haptic cue takes over
			this.syncHoldAlert();
			reacquireWakeLock();
			// replay whatever was done from the Lock Screen while away (sets logged, +30 s, skip)
			void this.reconcileLiveEvents();
		} else {
			// backgrounded mid-rest: hand the rest-over alert to the OS so it still
			// fires (sound + system buzz) while the app is suspended/locked — and a timed
			// hold's target the same way
			this.syncRestEndAlert();
			this.syncHoldAlert();
			// Going out of sight is when the Lock Screen takes over. Hand it the rest of the
			// workout as it stands NOW: a weight typed a moment ago changed a set's target
			// without going through any method that syncs.
			this.restLiveSync();
		}
	}

	/** True when the page is not on screen: backgrounded, locked, or launched in the
	 *  background by a Lock Screen tap. */
	private get outOfSight(): boolean {
		return typeof document !== 'undefined' && document.visibilityState === 'hidden';
	}

	/**
	 * The OS "rest complete" notification stands in for the in-app banner + haptic while
	 * the app is out of sight, and only then: scheduled for the end of the running rest
	 * when hidden, cancelled otherwise. Same notification id as the one the Lock Screen
	 * intents schedule natively (RestEndAlert), so each side replaces the other's.
	 */
	private syncRestEndAlert() {
		const rest = this.restForSet;
		const remaining = this.restSeedSec - this.restElapsedAt(Date.now());
		if (this.outOfSight && this.restRunning && rest != null && remaining > 0) {
			const endMs = this.restStartedAtMs + (this.restSeedSec - this.restAccumSec) * 1000;
			scheduleRestEndAlert(endMs, this.meta[rest.ex]?.name);
			this.restAlertAtMs = endMs;
		} else {
			// Back after the handed-off alert went off: it buzzed for this rest, so the
			// in-app buzz must not come a second time.
			if (this.restAlertAtMs > 0 && this.restAlertAtMs <= Date.now()) this.restHapticFired = true;
			this.dropRestAlert();
		}
	}
	private dropRestAlert() {
		this.restAlertAtMs = 0;
		cancelRestEndAlert();
	}

	private groupBounds(exIndex: number): { start: number; end: number } {
		const s = this.session;
		if (!s) return { start: exIndex, end: exIndex };
		return groupBounds(s.exercises, exIndex);
	}

	/** Where the exercise being trained (onRow) sits now, or null: none yet, or gone. */
	private get onIndex(): number | null {
		const at = this.onRow ? (this.session?.exercises.indexOf(this.onRow) ?? -1) : -1;
		return at < 0 ? null : at;
	}

	/** Move the active pointer to what comes next: the rest of the exercise (or superset,
	 *  round by round) being trained, then the first set still open anywhere. */
	private pointToNext() {
		const s = this.session;
		if (!s) return;
		// the order lives in $lib/workoutOrder: the Lock Screen queue is built from the
		// same function, so a "Done" there logs exactly the set this would point at
		const at = nextUp(s.exercises, this.onIndex);
		if (!at) return;
		this.activeEx = at.ex;
		this.activeSet = at.set;
	}

	/**
	 * Save the workout. `endedAtMs` ends it earlier than now — the page offers the time
	 * of the last set when the workout was left running for hours after it, so a
	 * forgotten Finish does not save (and write to Apple Health) a 20-hour workout.
	 */
	async finish(endedAtMs?: number): Promise<FinishResult> {
		const s = this.session;
		if (!s) return { status: 'empty' };
		this.dropSkipUndo();
		this.cancelHold();
		const startMs = Date.parse(s.startedAt);
		const endMs = endedAtMs != null && Number.isFinite(endedAtMs) ? Math.max(endedAtMs, startMs) : Date.now();
		// Build the finished record on a SNAPSHOT — never mutate the live $state session
		// before the await. If upsert throws (storage full / WebKit eviction), the
		// in-progress workout and its localStorage resume snapshot must stay intact and
		// resumable rather than being left pruned and misaligned with meta/plannedRest.
		const out = $state.snapshot(s) as WorkoutSession;
		// read before the prune below: what we need to know is whether there was ever
		// anything in this workout, not what survived the completed-only filter
		const hadExercises = s.exercises.length > 0;
		// fold the final running rest into its set
		if (this.restForSet) {
			const prev = out.exercises[this.restForSet.ex]?.sets[this.restForSet.set];
			const taken = this.restTakenAt(endMs);
			if (prev && taken != null) prev.restTakenSec = taken;
		}
		out.endedAt = new Date(endMs).toISOString();
		// keep only completed sets (drop prefilled-but-unchecked ones), then drop empty
		// exercises — and keep each surviving set's planned rest beside it, for the template
		const kept = out.exercises
			.map((e, ex) => ({
				le: { ...e, sets: e.sets.filter((x) => x.completed) },
				rests: s.exercises[ex].sets.flatMap((set, i): SetRest[] =>
					set.completed ? [{ sec: this.plannedRest[ex]?.[i], typed: this.typedRest.has(set), from: this.planRow.get(set) }] : []
				)
			}))
			.filter((k) => k.le.sets.length > 0);
		out.exercises = kept.map((k) => k.le);
		if (out.exercises.length === 0) {
			// Nothing logged — don't save an empty session. But don't discard one either:
			// cancel() also wipes the session note and the resume snapshot, and Finish
			// used to do that silently. An empty shell (a quick log nothing was ever
			// added to) has nothing to lose, so it still goes quietly; anything with
			// exercises in it comes back for the caller to confirm.
			if (!hadExercises) {
				this.cancel();
				return { status: 'empty' };
			}
			return { status: 'nothing-logged' };
		}
		await getRepository().upsertSession(out);
		this.cancel();
		return { status: 'saved', id: out.id, session: out, rests: kept.map((k) => k.rests) };
	}

	cancel() {
		this.stopInterval();
		allowSleep();
		this.dropSkipUndo();
		this.cancelHold();
		this.dropRestAlert();
		endWorkoutLiveActivity();
		this.session = null;
		this.meta = [];
		this.plannedRest = [];
		this.suggestions = [];
		this.acceptedSuggestions = false;
		this.lastSetAtMs = 0;
		this.idleFromMs = 0;
		this.resumedAtMs = 0;
		this.lastSetUnknown = false;
		this.resetTimerState();
		try {
			if (typeof localStorage !== 'undefined') localStorage.removeItem(RESUME_KEY);
		} catch {
			/* ignore */
		}
	}
}

export const workout = new WorkoutStore();
