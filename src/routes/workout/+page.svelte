<script lang="ts">
	import { flushSync, onDestroy, onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { workout } from '$lib/stores/workout.svelte';
	import { suggestionLastLabel, suggestionTargetLabel, suggestionVerdict } from '$lib/progression';
	import { countOf, durationLabel, elapsedClock, mmss, parsePadTime } from '$lib/format';
	import { selectAll } from '$lib/selectAll';
	import { cardioSplit500Sec } from '$lib/compute';
	import Button from '$lib/components/Button.svelte';
	import { platesPerSide, formatPerSide } from '$lib/plates';
	import { autoBackup } from '$lib/data';
	import { captureSessionIntensity } from '$lib/sessionIntensity';
	import { syncWidget } from '$lib/widgetSync';
	import { getRepository } from '$lib/db';
	import { settings } from '$lib/stores/settings.svelte';
	import { writeHealthWorkout } from '$lib/native';
	import { runCloudSync } from '$lib/cloudSync';
	import {
		applyFullSync,
		applyWeightsOnlySync,
		buildTemplateFromSession,
		forkTemplateFromSession,
		freeTemplateName,
		suggestForkName,
		templateNameTaken,
		templateDiff,
		type SetRest,
		type TemplateDiff
	} from '$lib/templateSync';
	import type { LoggedExercise, LoggedSet, Template, WorkoutSession } from '$lib/types';
	import type { SpreadField } from '$lib/stores/workout.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { haptic } from '$lib/native';
	import Thumb from '$lib/components/Thumb.svelte';
	import RestBanner from '$lib/components/RestBanner.svelte';
	import SwipeActions from '$lib/components/SwipeActions.svelte';
	import ExerciseHistory from '$lib/components/ExerciseHistory.svelte';
	import GymPicker from '$lib/components/GymPicker.svelte';
	import WarmupSheet from '$lib/components/WarmupSheet.svelte';
	import { isSkippedWarmup, setNames } from '$lib/setKind';
	import { nextOpenSet, plannedSetLabel } from '$lib/workoutNow';
	import { holdsRest, restsMidRound } from '$lib/workoutOrder';
	import { clockAt, endQuestion, untickedInStarted, type EndQuestion } from '$lib/finishCheck';
	import { backdropOut, dialogFocus, sheetDrag, sheetOut } from '$lib/sheet';
	import { markNextNavBack } from '$lib/navMotion';
	import { markJustSaved } from '$lib/justSaved';
	import { loadKnownGyms } from '$lib/gymList';
	import { normalizeGym, sameGym, type KnownGym } from '$lib/gyms';
	import WorkoutNow from '$lib/components/WorkoutNow.svelte';
	import { isShown, watchSplit } from '$lib/split';
	import { watchHingeClosed } from '$lib/hinge';
	import WorkoutTimer from '$lib/components/WorkoutTimer.svelte';
	import SessionSummary from '$lib/components/SessionSummary.svelte';
	import TopBar from '$lib/components/TopBar.svelte';
	import { statusRail } from '$lib/statusRail.svelte';
	import { holdPoseLost, pillHasTheRest, timerPillShown } from '$lib/workoutTimer';
	import { nextTargetLabel, type HistoryScope } from '$lib/exerciseHistory';
	import { spotifyLink } from '$lib/spotify';
	import { confirmSheet } from '$lib/stores/confirm.svelte';

	// ── Exercise history: the left half of the unfolded iPhone Duo, a sheet anywhere
	// else (see "DUO SPLIT" in app.css). Finished sessions are read once on mount; the
	// workout in progress is not among them until Finish, and this page leaves then.
	// .raw: a long history is read-only here and not worth deep-proxying.
	let pastSessions = $state.raw<WorkoutSession[]>([]);
	// "This template" / "All workouts", shared by the pane and the sheet; null = automatic
	let historyScope = $state<HistoryScope | null>(null);
	// The pane follows the exercise being logged. Tapping another exercise's history
	// button pins that one — until the active exercise moves on, which unpins it.
	// Both ends are held by OBJECT, never by index: rows move and disappear mid-workout
	// (the store reorders and splices the same objects), and in a superset the active
	// index comes back round every set — an index pin pointed at the wrong exercise
	// after a move and came back to life on every round. .raw: these are the store's
	// own row objects and must compare as themselves.
	let historyPick = $state.raw<{ le: LoggedExercise; activeLe: LoggedExercise | undefined } | null>(null);
	let historySheet = $state(false);
	$effect(() => {
		const active = workout.session?.exercises[workout.activeEx];
		if (historyPick && historyPick.activeLe !== active) historyPick = null;
	});
	const historyIndex = $derived.by(() => {
		const i = historyPick ? (workout.session?.exercises.indexOf(historyPick.le) ?? -1) : -1;
		return i >= 0 ? i : workout.activeEx;
	});
	const historyExercise = $derived(workout.meta[historyIndex]);
	const historyNext = $derived.by(() => {
		if (!settings.current.autoProgression) return '';
		// suggestions run parallel to session.exercises (one per block, not per exercise id)
		return nextTargetLabel(workout.suggestions[historyIndex]);
	});
	// Whatever opened the sheet gets focus back when it closes: mid-workout, in a long
	// list, VoiceOver and a keyboard otherwise restart from the top of the screen.
	let historyOpener: HTMLElement | null = null;
	// The pane itself, asked at tap time whether it is on screen: side by side on the
	// unfolded Duo, or the raised half in the tabletop pose. Reading the element's own
	// display is the one answer that cannot disagree with the CSS that decides it.
	let paneEl = $state<HTMLElement>();
	function showHistory(exIndex: number) {
		const list = workout.session?.exercises;
		const le = list?.[exIndex];
		if (!le) return;
		historyPick = { le, activeLe: list?.[workout.activeEx] };
		// in the split layout the pane is already on screen and has just switched
		if (isShown(paneEl)) return;
		historyOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		historySheet = true;
	}
	function closeHistory() {
		historySheet = false;
		const opener = historyOpener;
		historyOpener = null;
		void tick().then(() => opener?.focus());
	}

	// ── Warm-up sets: which sets of one exercise are ramp-ups (see $lib/setKind). Held by
	// OBJECT, like the history pane: rows move and disappear mid-workout.
	let warmupFor = $state<LoggedExercise | null>(null);
	let warmupOpener: HTMLElement | null = null;
	const warmupIndex = $derived(warmupFor ? (workout.session?.exercises.indexOf(warmupFor) ?? -1) : -1);
	const warmupRows = $derived.by(() => {
		const le = warmupIndex >= 0 ? workout.session?.exercises[warmupIndex] : undefined;
		const ex = warmupIndex >= 0 ? workout.meta[warmupIndex] : undefined;
		if (!le) return [];
		const names = setNames(le.sets);
		return le.sets.map((set, i) => ({ name: names[i].name, detail: ex ? plannedSetLabel(set, ex) : '', warmup: set.kind === 'warmup' }));
	});
	function openWarmups(le: LoggedExercise, e: MouseEvent) {
		warmupOpener = e.currentTarget as HTMLElement;
		warmupFor = le;
	}
	function closeWarmups() {
		warmupFor = null;
		const opener = warmupOpener;
		warmupOpener = null;
		void tick().then(() => { if (opener?.isConnected) opener.focus(); });
	}

	// ── Gym: where this workout is happening (see $lib/gyms). The row appears once the
	// workout names a gym or the user has ever used one — someone who never sets a gym
	// sees nothing new. Changing it re-reads "last time" for machine and cable exercises.
	let gyms = $state<KnownGym[]>([]);
	let gymSheet = $state(false);
	let gymDraft = $state('');
	let gymBusy = $state(false);
	let gymOpener: HTMLElement | null = null;
	const showGymRow = $derived(workout.session?.gym ? true : gyms.length > 0);

	// ── Music: the Spotify link from Settings → Music, opened in the Spotify app. Read
	// back through spotifyLink so only a Spotify link can ever be opened from here (the
	// setting also arrives from backup files). Not set → no row.
	const musicUrl = $derived(spotifyLink(settings.current.spotifyUrl));
	function openGymSheet(e: MouseEvent) {
		gymOpener = e.currentTarget as HTMLElement;
		gymDraft = workout.session?.gym ?? '';
		gymSheet = true;
	}
	function closeGymSheet() {
		gymSheet = false;
		const opener = gymOpener;
		gymOpener = null;
		void tick().then(() => opener?.focus());
	}
	async function applyGym() {
		if (gymBusy) return;
		gymBusy = true;
		try {
			await workout.setGym(gymDraft);
		} finally {
			gymBusy = false;
			closeGymSheet();
		}
	}

	onMount(() => {
		loadKnownGyms()
			.then((g) => (gyms = g))
			.catch(() => {
				/* no list: a gym can still be typed once the workout names one */
			});
		getRepository()
			.listSessions()
			.then((all) => (pastSessions = all))
			.catch(() => {
				/* history is reference content: the pane says "nothing logged yet" */
			});
	});

	onMount(() => {
		// A child's onMount runs BEFORE its layout's, and restore() lives in the
		// layout — so on a COLD load straight into /workout (iOS relaunching after a
		// WebView purge, which is the case the whole resume snapshot exists for)
		// workout.active is still false at this point and the guard below would
		// bounce a live workout to home. restore() no-ops when a session is already
		// in memory, so calling it here makes this page self-sufficient regardless
		// of mount order.
		workout.restore();
		if (!workout.active) goto('/');
	});

	function numOrUndef(v: string): number | undefined {
		const n = parseFloat(v);
		return Number.isFinite(n) ? n : undefined;
	}

	// After finishing, offer to sync the result back into its source template (or,
	// for a quick-log session, offer to save it as a brand-new one) before leaving.
	let syncPrompt = $state<{
		savedId: string;
		session: WorkoutSession;
		template: Template | null;
		diff: TemplateDiff | null;
		/** the rests its sets were planned: a template made from it keeps those */
		rests: SetRest[][];
	} | null>(null);
	let newTemplateName = $state('');
	/** the templates there already are, for a quick log saved as one more */
	let templateNames = $state.raw<string[]>([]);
	const newNameTaken = $derived(templateNameTaken(newTemplateName, templateNames));
	// The workout was done at another gym than its template's: its machine and cable
	// weights are that gym's and no sync writes them (templateSync.ts). Named here so
	// the sheet can say so instead of leaving "Update weights only" to quietly skip them.
	const syncOtherGym = $derived.by(() => {
		const template = syncPrompt?.template;
		if (!template) return '';
		const here = normalizeGym(syncPrompt?.session.gym);
		const home = normalizeGym(template.gym);
		if (!here) return '';
		if (!home) return '';
		return sameGym(here, home) ? '' : here;
	});
	// "Save as a new template" is a second step of the same sheet: non-null while the
	// user is naming the fork. `taken` is the live template names at the moment the
	// step opened — two templates that read the same on the home screen would defeat
	// the point of keeping one per gym, so a clashing name cannot be saved.
	let fork = $state<{ name: string; taken: string[] } | null>(null);
	let syncBusy = $state(false);
	let syncError = $state('');
	let finishError = $state('');
	let finishing = $state(false);
	// The workout just written: what the screen shows from the moment it is saved until its
	// own page takes over, under the "Update template?" sheet if there is one. The live
	// session is gone by then, and with nothing here the sheet slid up over a blank screen.
	let savedSession = $state.raw<WorkoutSession | null>(null);
	/** To the finished workout's page, which says "Workout saved". The spent /workout entry
	 *  is replaced: Back from the summary used to land on a blank workout screen easing in,
	 *  which then bounced to Home. */
	function openSaved(id: string) {
		markJustSaved(id);
		goto(`/history/${id}`, { replaceState: true });
	}

	const fullSyncCost = $derived.by(() => {
		const d = syncPrompt?.diff;
		if (!d) return '';
		if (!d.droppedExercises) {
			if (!d.droppedSets) return '';
		}
		const ex = d.droppedExercises === 1 ? '1 exercise' : `${d.droppedExercises} exercises`;
		const sets = d.droppedSets === 1 ? '1 set' : `${d.droppedSets} sets`;
		return d.droppedExercises
			? `Removes ${ex} (${sets}) you skipped today.`
			: `Removes ${sets} you skipped today.`;
	});

	const forkNameTaken = $derived(fork ? templateNameTaken(fork.name, fork.taken) : false);
	// The fork is the workout as logged, so anything skipped today is simply not in
	// it. Nothing is lost — the source template keeps it — but say so before saving.
	const forkCost = $derived.by(() => {
		const d = syncPrompt?.diff;
		if (!d) return '';
		if (d.droppedExercises) {
			const ex = d.droppedExercises === 1 ? '1 exercise' : `${d.droppedExercises} exercises`;
			return `Leaves out ${ex} you skipped today.`;
		}
		if (d.droppedSets) {
			const sets = d.droppedSets === 1 ? '1 set' : `${d.droppedSets} sets`;
			return `Leaves out ${sets} you skipped today.`;
		}
		return '';
	});

	// "When did you finish?" — asked when the workout was left running for hours after
	// its last set ($lib/finishCheck endQuestion). Resolves to the time to end at,
	// undefined for now, null to cancel. `at` null: the last set's time is unknown (a
	// workout from an older build) — then it can only warn that ending now saves every
	// hour it has been open. `afterBreak`: a set was just ticked after the gap, so `at`
	// is the last set BEFORE it.
	let endAsk = $state<{ at: number | null; afterBreak: boolean; hours: number; open: string } | null>(null);
	let endResolve: ((v: number | undefined | null) => void) | null = null;
	function askEndTime(q: NonNullable<EndQuestion>, startedAtMs: number): Promise<number | undefined | null> {
		endAsk = {
			at: q.kind === 'lastSet' ? q.at : null,
			afterBreak: q.kind === 'lastSet' ? q.afterBreak : false,
			hours: Math.round((Date.now() - startedAtMs) / 3_600_000),
			open: durationLabel((Date.now() - startedAtMs) / 1000) // "3 hr 31 min", as History says it
		};
		return new Promise((resolve) => (endResolve = resolve));
	}
	function answerEnd(v: number | undefined | null) {
		endAsk = null;
		endResolve?.(v);
		endResolve = null;
	}

	async function finish() {
		if (finishing) return; // double-tap would double-write Health + race two syncs
		if (endAsk) return; // already asking when the workout ended
		// Two questions can follow each other (unticked sets, then the end time): each
		// sheet hands focus back to what opened IT, and the second was opened by the first,
		// gone by then. On "keep going", focus goes back to Finish itself.
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const backToOpener = () => void tick().then(() => opener?.isConnected && opener.focus({ preventScroll: true }));
		const live = workout.session;
		// A set done but not ticked — the last one, typically — is not saved. Ask, rather
		// than drop it silently; exercises never started and skipped warm-ups don't count.
		const unticked = live ? untickedInStarted(live.exercises) : 0;
		if (unticked > 0) {
			const sets = unticked === 1 ? '1 set isn’t ticked' : `${unticked} sets aren’t ticked`;
			const ok = await confirmSheet.ask({
				title: 'Finish with sets unticked?',
				message: `${sets} in exercises you started. Unticked sets aren’t saved.`,
				confirm: 'Finish anyway',
				cancel: 'Keep going'
			});
			if (!ok) return;
		}
		let endedAtMs: number | undefined;
		if (live) {
			const startedAtMs = Date.parse(live.startedAt);
			const anySetLogged = live.exercises.some((le) => le.sets.some((set) => set.completed));
			const question = endQuestion(
				{
					lastSetAtMs: workout.lastSetAtMs,
					idleFromMs: workout.idleFromMs,
					resumedAtMs: workout.resumedAtMs,
					lastSetUnknown: workout.lastSetUnknown,
					startedAtMs,
					anySetLogged
				},
				Date.now()
			);
			if (question) {
				const choice = await askEndTime(question, startedAtMs);
				if (choice === null) {
					backToOpener();
					return;
				}
				endedAtMs = choice;
			}
		}
		finishing = true;
		finishError = '';
		// Once the workout is saved, any later failure must not strand the user on an
		// empty /workout with "couldn't save" (the session is already gone): go to it.
		let savedId: string | null = null;
		try {
			const wasTemplateSourced = workout.session?.sourceTemplateId ?? null;
			const res = await workout.finish(endedAtMs);
			if (res.status === 'empty') {
				goto('/', { replaceState: true });
				return;
			}
			if (res.status === 'nothing-logged') {
				// The store deliberately kept the workout alive here: discarding it also
				// takes the session note and the resume snapshot, and Finish used to do
				// that with no message at all.
				const discard = await confirmSheet.ask({
					title: 'Discard this workout?',
					message: 'No sets are marked complete, so nothing will be saved.',
					confirm: 'Discard workout',
					cancel: 'Keep going',
					destructive: true
				});
				if (discard && workout.session === live) {
					workout.cancel();
					goto('/', { replaceState: true });
				}
				return;
			}
			const { id, rests } = res;
			savedId = id;
			savedSession = res.session;
			void autoBackup(); // native: snapshot all data to Documents after a logged workout
			void refreshWidget();
			if (!settings.loaded) await settings.load(); // e.g. quick-log never loads settings itself
			const repo = getRepository();
			const saved = await repo.getSession(id);
			// Best-effort HR-intensity + calorie capture; often partial right at finish
			// because the wearable hasn't synced to Health yet — history backfills later.
			// The Health write follows the capture so the calorie estimate (when it
			// already exists) rides on the workout record and closes the Move ring.
			if (saved) {
				// give the capture a short window to produce a calorie estimate for the
				// Health record, but never let a slow network (Whoop fetch) delay or —
				// if the app is backgrounded meanwhile — lose the Health write entirely
				const capture = captureSessionIntensity(saved);
				if (settings.current.writeToHealth) {
					void Promise.race([capture, new Promise<null>((r) => setTimeout(() => r(null), 8000))]).then((updated) =>
						writeHealthAfterFinish(id, (updated ?? saved).calories?.kcal)
					);
				}
			} else if (settings.current.writeToHealth) {
				void writeHealthAfterFinish(id);
			}
			if (!saved) {
				triggerCloudSync();
				openSaved(id);
				return;
			}
			if (wasTemplateSourced) {
				const tpl = await repo.getTemplate(wasTemplateSourced);
				if (!tpl) {
					triggerCloudSync();
					openSaved(id); // source template was deleted mid-workout — nothing to sync
					return;
				}
				const exById = new Map((await repo.listExercises()).map((e) => [e.id, e]));
				const diff = templateDiff(tpl, saved, exById);
				if (!diff.changed) {
					// You did exactly what the template says — there is nothing to offer,
					// and asking anyway is what turned this sheet into a nag.
					triggerCloudSync();
					openSaved(id);
					return;
				}
				syncPrompt = { savedId: id, session: saved, template: tpl, diff, rests };
			} else {
				const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
				// only the names: without them the date is still a fair name to offer
				templateNames = await repo.listTemplates().then(
					(list) => list.map((t) => t.name),
					() => []
				);
				newTemplateName = freeTemplateName(today, templateNames);
				syncPrompt = { savedId: id, session: saved, template: null, diff: null, rests };
			}
		} catch (e) {
			if (savedId) {
				// saved; something after it (a read for the template offer) failed
				triggerCloudSync();
				openSaved(savedId);
				return;
			}
			// The store builds the finished record on a snapshot and only clears the live
			// session AFTER the write resolves, so a failure here (storage full / WebKit
			// eviction) has cost the user nothing — say so, because the only other signal
			// is the Finish button quietly re-enabling.
			finishError =
				e instanceof Error && e.message
					? `Couldn't save this workout: ${e.message}. Nothing was lost — try Finish again.`
					: "Couldn't save this workout. Nothing was lost — try Finish again.";
		} finally {
			finishing = false;
		}
	}
	// Deferred until the template-sync choice resolves: one sync pass then carries
	// both the session and the template decision (and an unguarded pull mid-prompt
	// can't clobber the just-made choice).
	function triggerCloudSync() {
		if (settings.current.cloudSyncEnabled) void runCloudSync();
	}
	async function refreshWidget() {
		const repo = getRepository();
		const [sessions, templates] = await Promise.all([repo.listSessions(), repo.listTemplates()]);
		await syncWidget(sessions, templates);
	}
	async function writeHealthAfterFinish(id: string, kcal?: number) {
		const s = await getRepository().getSession(id);
		if (s?.endedAt) await writeHealthWorkout(Date.parse(s.startedAt), Date.parse(s.endedAt), kcal ?? s.calories?.kcal);
	}
	function finalizeSync() {
		if (!syncPrompt) return; // a queued double-fire (button + backdrop) must sync/navigate once
		const id = syncPrompt.savedId;
		syncPrompt = null;
		fork = null;
		triggerCloudSync();
		openSaved(id);
	}
	async function chooseTemplateSync(mode: 'full' | 'weightsOnly' | 'none') {
		if (syncPrompt?.template && mode !== 'none') {
			syncBusy = true;
			syncError = '';
			try {
				const repo = getRepository();
				// snapshot: syncPrompt is $state, so its nested objects are reactive
				// proxies — IndexedDB can't structured-clone those for upsertTemplate.
				const template = $state.snapshot(syncPrompt.template);
				const session = $state.snapshot(syncPrompt.session);
				const exById = new Map((await repo.listExercises()).map((e) => [e.id, e]));
				const rests = $state.snapshot(syncPrompt.rests);
				const updated = mode === 'full' ? applyFullSync(template, session, exById, rests) : applyWeightsOnlySync(template, session, exById);
				await repo.upsertTemplate(updated);
			} catch (e) {
				syncError = e instanceof Error ? e.message : 'Could not update the template.';
				return; // sheet stays up (and dismissable) for retry
			} finally {
				syncBusy = false;
			}
		}
		finalizeSync();
	}
	async function openFork() {
		const source = syncPrompt?.template;
		if (!source) return;
		syncError = '';
		let names: string[] = [];
		try {
			names = (await getRepository().listTemplates()).map((t) => t.name);
		} catch {
			// can't read the list: still let the user name it; the save will report a real failure
		}
		if (!syncPrompt) return; // dismissed while the list was loading
		fork = { name: suggestForkName(source.name, names), taken: names };
	}
	async function saveFork() {
		// Enter in the name field calls this directly, past the disabled button
		if (syncBusy) return;
		const source = syncPrompt?.template;
		const name = fork?.name.trim() ?? '';
		if (!syncPrompt) return;
		if (!source) return;
		if (!fork) return;
		if (!name) return;
		if (templateNameTaken(name, fork.taken)) return;
		// read everything off syncPrompt BEFORE the first await: nothing below may
		// depend on it still being there
		const savedId = syncPrompt.savedId;
		// snapshots for the same reason as chooseTemplateSync: no proxies into IndexedDB
		const sourceSnap = $state.snapshot(source);
		const sessionSnap = $state.snapshot(syncPrompt.session);
		const restsSnap = $state.snapshot(syncPrompt.rests);
		syncBusy = true;
		syncError = '';
		try {
			const repo = getRepository();
			const exById = new Map((await repo.listExercises()).map((e) => [e.id, e]));
			const forked = forkTemplateFromSession(sourceSnap, sessionSnap, exById, name, restsSnap);
			await repo.upsertTemplate(forked);
			// The workout now belongs to the template it became. Left pointing at the
			// source, today's numbers — another gym's — would sit in the SOURCE's
			// "this template" history and trend, and the new template would start with
			// none. Re-read first: the health capture may have patched the stored record
			// since `saved` was read, and that must not be written back stale. Best
			// effort — the template itself is saved either way.
			try {
				const fresh = await repo.getSession(savedId);
				if (fresh) await repo.upsertSession({ ...fresh, sourceTemplateId: forked.id, title: name });
			} catch {
				/* the new template exists; only this workout's attribution was not moved */
			}
		} catch (e) {
			syncError = e instanceof Error ? e.message : 'Could not save the new template.';
			return; // sheet stays up (and dismissable) for retry
		} finally {
			syncBusy = false;
		}
		finalizeSync();
	}
	// Focus follows the sheet's two steps: into the name field (selected, ready to be
	// typed over) going in, back onto the sheet coming out. Without it focus fell to
	// <body> behind a modal dialog each time the step's own button was destroyed.
	let syncSheetEl = $state<HTMLElement>();
	function focusSelectNode(n: HTMLInputElement) {
		n.focus();
		n.select();
	}
	function leaveFork() {
		fork = null;
		syncError = '';
		void tick().then(() => syncSheetEl?.focus());
	}
	async function saveAsNewTemplate(save: boolean) {
		// the keyboard's Done comes here too, past the disabled button
		if (save) {
			if (syncBusy) return;
			if (!newTemplateName.trim()) return;
			if (newNameTaken) return;
		}
		if (save && syncPrompt) {
			syncBusy = true;
			syncError = '';
			try {
				const repo = getRepository();
				const exById = new Map((await repo.listExercises()).map((e) => [e.id, e]));
				const session = $state.snapshot(syncPrompt.session);
				const made = buildTemplateFromSession(session, exById, newTemplateName.trim() || 'New Template', $state.snapshot(syncPrompt.rests));
				await repo.upsertTemplate(made);
				// The workout now belongs to the template it became (as the fork path does):
				// otherwise the new template said "Not trained yet" and its history left out
				// the very workout it was made from. Best effort, re-read first.
				try {
					const fresh = await repo.getSession(syncPrompt.savedId);
					if (fresh) await repo.upsertSession({ ...fresh, sourceTemplateId: made.id, title: made.name });
				} catch {
					/* the template exists; only this workout's attribution was not moved */
				}
			} catch (e) {
				syncError = e instanceof Error ? e.message : 'Could not save the template.';
				return; // sheet stays up (and dismissable) for retry
			} finally {
				syncBusy = false;
			}
		}
		finalizeSync();
	}
	// Escape / a drag on the grabber close a sheet the same way its backdrop does —
	// never while it is busy writing.
	function closeGymIfIdle() {
		if (!gymBusy) closeGymSheet();
	}
	function dismissSyncIfIdle() {
		if (!syncBusy) finalizeSync();
	}
	// The chevron MINIMIZES: the workout keeps running (the store is a singleton and
	// its resume snapshot stays current), and home shows a resume bar to get back in.
	// Discarding is a separate, explicit action at the bottom of the screen — it used
	// to be what this button did, which is why the glyph promised something else.
	function minimize() {
		markNextNavBack(); // down to Home: it slides in from the left, like going back
		goto('/');
	}
	async function discardWorkout() {
		const live = workout.session;
		const ok = await confirmSheet.ask({
			title: 'Discard this workout?',
			message: 'Nothing in it will be saved.',
			confirm: 'Discard workout',
			cancel: 'Keep going',
			destructive: true
		});
		if (ok && workout.session === live) {
			workout.cancel();
			goto('/', { replaceState: true });
		}
	}
	// Removing the last set is normally the intended one-tap "abandon this set", so it
	// stays unconfirmed — but once that set is LOGGED it's real data with no undo, and
	// the exercise-level delete right next to it has confirmed all along.
	// Each question below names what it acts on, and acts on that same thing after the
	// answer — found again by identity: the list may have moved while the sheet was up
	// (a Lock Screen "Done" replayed on return).
	async function removeLastSet(exIndex: number) {
		const le = workout.session?.exercises[exIndex];
		const last = le ? le.sets[le.sets.length - 1] : undefined;
		const name = workout.meta[exIndex]?.name ?? 'this exercise';
		// named as the screen names it: "Set 3", not its row number among the warm-ups
		const names = le ? setNames(le.sets) : [];
		const which = names[names.length - 1]?.name ?? 'Last set';
		if (last?.completed) {
			const ok = await confirmSheet.ask({
				title: `Delete ${which}?`,
				message: `It’s logged for ${name}, and this can’t be undone.`,
				confirm: 'Delete set',
				destructive: true
			});
			if (!ok) return;
		}
		const at = le ? (workout.session?.exercises.indexOf(le) ?? -1) : -1;
		// still the last set of the same exercise, or nothing happens
		if (at >= 0 && le && le.sets[le.sets.length - 1] === last) workout.removeSet(at);
	}
	async function removeExercise(exIndex: number) {
		const le = workout.session?.exercises[exIndex];
		const hasLoggedSets = !!le?.sets.some((s) => s.completed);
		const name = workout.meta[exIndex]?.name ?? 'this exercise';
		const ok = await confirmSheet.ask({
			title: `Remove ${name}?`,
			message: hasLoggedSets ? 'Sets you’ve already logged for it will be lost.' : 'It comes out of this workout.',
			confirm: 'Remove',
			destructive: true
		});
		const at = ok && le ? (workout.session?.exercises.indexOf(le) ?? -1) : -1;
		if (at < 0) return;
		// the "Apply … to N more sets" chip remembers an exercise by its INDEX: once the
		// list shifts it would sit under (and apply to) another exercise
		spread = null;
		workout.removeExercise(at);
	}
	async function swapExercise(exIndex: number) {
		const le = workout.session?.exercises[exIndex];
		const hasLoggedSets = !!le?.sets.some((s) => s.completed);
		const name = workout.meta[exIndex]?.name ?? 'this exercise';
		if (hasLoggedSets) {
			const ok = await confirmSheet.ask({
				title: `Swap ${name}?`,
				message: 'Sets you’ve already logged for it will be lost.',
				confirm: 'Swap',
				destructive: true
			});
			if (!ok) return;
		}
		const at = le ? (workout.session?.exercises.indexOf(le) ?? -1) : -1;
		if (at >= 0) goto(`/picker?to=workout&swap=${at}`);
	}

	// Swipeable exercise-header rows: opening one closes any other that's open.
	function moveExercise(exIndex: number, dir: -1 | 1) {
		workout.moveExercise(exIndex, dir);
		// indices just changed under every open row — snap them all shut, and drop the
		// "Apply … to N more sets" chip, which remembers its exercise by index
		spread = null;
		swipeRefs.forEach((r) => r?.close());
	}

	let swipeRefs: (SwipeActions | undefined)[] = $state([]);
	// mirrors each row's drawer state so the overflow trigger can carry aria-expanded
	let swipeOpen: boolean[] = $state([]);
	function closeOtherSwipes(exIndex: number) {
		swipeRefs.forEach((r, i) => {
			if (i !== exIndex) r?.close();
		});
	}

	/**
	 * Tick a set without the page moving under the thumb. Logging B's first set moves the
	 * rest banner from under A to under B: A's banner unmounting pulled B's table up by
	 * the banner's height (~100pt) mid-tap. Measure the row before, put it back after.
	 */
	// Blank space above the list that holds a tapped row in place when the scroller can't:
	// with the list at its top, the rest banner leaving the space ABOVE the row (the next
	// exercise begins, mid-superset, nothing to rest for) pulled the row ~120pt up under
	// the thumb — seen in the iOS simulator; scrollTop cannot go below 0 to make up for it.
	// Given back two ways: on a touch while scrolled, invisibly (the spacer and scrollTop
	// shrink together); and a moment after the thumb lifts, as a glide — a touch freezes
	// the glide where it is, so nothing moves under a finger.
	let keepPlaceTop = $state(0);
	let bodyEl = $state<HTMLElement>();
	let keepEl = $state<HTMLElement>();
	const KEEP_PLACE_HOLD_MS = 800;
	let keepTimer: ReturnType<typeof setTimeout> | null = null;
	let keepAnim: Animation | null = null;
	// A finger is on the list. Not ended by pointercancel: iOS cancels the pointer the
	// moment it turns the touch into a pan, with the finger still down (and maybe still).
	let keepTouching = false;
	/** touches down on the list right now (the timer pill's read-out never scrolls under one) */
	const listTouches = new Set<number>();
	function scheduleKeepPlaceRelease() {
		if (keepTimer) clearTimeout(keepTimer);
		keepTimer = keepPlaceTop > 0 ? setTimeout(releaseKeepPlace, KEEP_PLACE_HOLD_MS) : null;
	}
	function releaseKeepPlace() {
		keepTimer = null;
		if (keepAnim) return;
		// a finger still down (held still mid-drag sends no scroll events): nothing moves under it
		if (keepTouching) {
			scheduleKeepPlaceRelease();
			return;
		}
		// what a scroll since the tap has put above the screen goes invisibly (the spacer
		// and scrollTop shrink together); only what still shows glides
		absorbKeepPlace();
		const el = keepEl;
		const from = keepPlaceTop;
		if (!(from > 0)) return;
		const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (!el || still || typeof el.animate !== 'function') {
			keepPlaceTop = 0;
			return;
		}
		keepAnim = el.animate([{ height: `${from}px` }, { height: '0px' }], {
			duration: 260,
			easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
			fill: 'forwards'
		});
		keepAnim.onfinish = () => {
			keepAnim = null;
			flushSync(() => (keepPlaceTop = 0));
		};
	}
	function holdKeepPlace() {
		if (keepTimer) clearTimeout(keepTimer);
		keepTimer = null;
		if (keepAnim && keepEl) {
			const h = keepEl.getBoundingClientRect().height;
			keepAnim.cancel();
			keepAnim = null;
			flushSync(() => (keepPlaceTop = h));
		}
	}
	const toggleKeepingPlace = (exIndex: number, set: number, el: HTMLElement) =>
		keepingPlace(el, () => workout.toggleSet(exIndex, set));
	/** Add set can start a rest too (the workout was over): its banner opens under the
	 *  exercise logged last, which may be above this one. The rows here stay put. */
	function addSetKeepingPlace(exIndex: number) {
		const last = (workout.session?.exercises[exIndex]?.sets.length ?? 0) - 1;
		const row = setRow({ ex: exIndex, set: last });
		const add = () => workout.addSet(exIndex);
		if (row) void keepingPlace(row, add);
		else add();
	}
	async function keepingPlace(el: HTMLElement, change: () => void) {
		const scroller = el.closest<HTMLElement>('.screen-body');
		const before = el.getBoundingClientRect().top;
		change();
		await tick();
		if (!scroller) return;
		if (!el.isConnected) return;
		let shift = el.getBoundingClientRect().top - before;
		if (Math.abs(shift) <= 1) return;
		// content above grew: hand back spacer from an earlier tap first
		if (shift > 0 && keepPlaceTop > 0) {
			const take = Math.min(keepPlaceTop, shift);
			const top = scroller.scrollTop;
			flushSync(() => (keepPlaceTop -= take));
			scroller.scrollTop = top; // a shorter list may have clamped it
			shift -= take;
		}
		const from = scroller.scrollTop;
		scroller.scrollTop = from + shift;
		// what the scroller could not take (it is at its top) the spacer holds
		const left = shift - (scroller.scrollTop - from);
		if (left < -1) flushSync(() => (keepPlaceTop += -left));
		scheduleKeepPlaceRelease();
	}
	function absorbKeepPlace() {
		if (!bodyEl) return;
		const top = bodyEl.scrollTop;
		const give = Math.min(keepPlaceTop, top);
		if (!(give > 0)) return;
		flushSync(() => (keepPlaceTop -= give));
		// set, not -=: near the end of the list the shorter content has already clamped it
		bodyEl.scrollTop = top - give;
	}
	// any touch on the list, before it scrolls or taps (passive: never delays the gesture)
	$effect(() => {
		const el = bodyEl;
		if (!el) return;
		const down = () => {
			keepTouching = true;
			holdKeepPlace();
			absorbKeepPlace();
		};
		// the fingers on the LIST itself, by touch identifier (iOS ends a touch that turns
		// into a pan with pointercancel and no pointerup, so pointer ids would never clear;
		// and a tap on the timer pill lifts its own pointer, which clears keepTouching)
		// Tolerates a touch event without its lists, as touchUp always has: a throw here
		// would skip up() and hold the keep-place spacer for good.
		const listDown = (e: TouchEvent) => {
			if (!e.changedTouches) return;
			for (const t of Array.from(e.changedTouches)) listTouches.add(t.identifier);
		};
		const listUp = (e: TouchEvent) => {
			if (!e.changedTouches) return;
			for (const t of Array.from(e.changedTouches)) listTouches.delete(t.identifier);
		};
		// the end of the touch, wherever the finger lifted (on the window: a drag can end off the list)
		const up = () => {
			keepTouching = false;
			scheduleKeepPlaceRelease();
		};
		const touchUp = (e: TouchEvent) => {
			listUp(e);
			if (e.touches && e.touches.length > 0) return;
			// no finger left anywhere: forget them all, so one missed end can never stick
			listTouches.clear();
			up();
		};
		// still moving (a fling after the thumb lifted): give nothing back until it settles
		const scrolled = () => {
			if (keepTimer) scheduleKeepPlaceRelease();
		};
		el.addEventListener('pointerdown', down, { passive: true });
		el.addEventListener('touchstart', listDown, { passive: true });
		el.addEventListener('pointercancel', scheduleKeepPlaceRelease, { passive: true });
		el.addEventListener('scroll', scrolled, { passive: true });
		window.addEventListener('pointerup', up, { passive: true });
		window.addEventListener('touchend', touchUp, { passive: true });
		window.addEventListener('touchcancel', touchUp, { passive: true });
		return () => {
			el.removeEventListener('pointerdown', down);
			el.removeEventListener('touchstart', listDown);
			listTouches.clear();
			el.removeEventListener('pointercancel', scheduleKeepPlaceRelease);
			el.removeEventListener('scroll', scrolled);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('touchend', touchUp);
			window.removeEventListener('touchcancel', touchUp);
			keepTouching = false;
			if (keepTimer) clearTimeout(keepTimer);
			keepAnim?.cancel();
		};
	});

	// ── The timer in the folded Duo's status column (WorkoutTimer, $lib/workoutTimer).
	// Shown while the status column is on the right, the device is folded — not the
	// split, and no reference pane on screen (the tabletop pose's raised half is one) —
	// and the workout is live and not being saved. `split` follows the 860pt floor live
	// (watchSplit); the pane is asked by its own display, as showHistory does, whenever
	// its box changes (a ResizeObserver sees display:none come and go).
	let split = $state(false);
	let paneShown = $state(false);
	onMount(() => watchSplit((v) => {
		split = v;
		paneShown = isShown(paneEl);
	}));
	// folded = the hinge itself reports 'closed' ($lib/hinge watchHingeClosed)
	let hingeClosed = $state(false);
	onMount(() => watchHingeClosed((v) => (hingeClosed = v)));
	$effect(() => {
		const el = paneEl;
		if (!el) return;
		const sizes = new ResizeObserver(() => (paneShown = isShown(el)));
		sizes.observe(el);
		paneShown = isShown(el);
		return () => sizes.disconnect();
	});
	const pillShown = $derived(timerPillShown({ railOn: statusRail.on, hingeClosed, split, paneShown, live: workout.session != null, finishing }));
	// a running hold lives in the store, the pill only shows it: when the folded pose goes
	// (unfolded, a pane, the hinge opened) or the page does, the hold goes too, unlogged —
	// never an invisible hold that buzzes, and later logs minutes for a plank
	$effect(() => {
		if (holdPoseLost({ hingeClosed, split, paneShown })) untrack(() => workout.cancelHold());
	});
	onDestroy(() => workout.cancelHold());
	// any sheet over the screen: the pill goes inert under its scrim
	const sheetUp = $derived([historySheet, warmupFor != null, gymSheet, endAsk != null, syncPrompt != null, confirmSheet.current != null].some(Boolean));
	// <html data-timer-pill>: the top bar's rest digits step back while the pill shows them
	// (app.css) — not while a sheet covers it, nor while it shows a hold instead
	$effect(() => {
		const root = document.documentElement;
		root.toggleAttribute('data-timer-pill', pillHasTheRest({ pillShown, sheetUp, holding: workout.hold != null }));
		return () => root.removeAttribute('data-timer-pill');
	});
	/** the rest banner is one row while the pill counts the same rest: not while it shows a
	 *  timed hold instead (nothing else then has the countdown, +15 and Skip) */
	const bannerCompact = $derived(pillShown && workout.hold == null);
	// Skip in the banner takes the banner away, and Undo with it: so Undo comes up at the
	// bottom of the screen instead, over the list, which it must not push about (it leaves
	// by itself after 5 s, and a row that moved up then would do it under a thumb). With the
	// pill on screen Undo is in Skip's own place there.
	const undoSkip = $derived.by(() => {
		if (pillShown) return null;
		return workout.skipUndoToken;
	});
	let undoEl = $state<HTMLButtonElement>();
	async function skipFromBanner(e: MouseEvent) {
		// only a keyboard, VoiceOver or Switch Control leaves focus on the button
		const hadFocus = document.activeElement === e.currentTarget;
		if (workout.skipRestUndoable() == null) return;
		await tick();
		if (hadFocus) undoEl?.focus({ preventScroll: true });
	}
	async function undoSkipFromToast(token: number, e: MouseEvent) {
		const hadFocus = document.activeElement === e.currentTarget;
		if (!workout.undoSkipRest(token)) return;
		await tick();
		if (hadFocus) bodyEl?.querySelector<HTMLElement>('.rest-banner [aria-label="skip"]')?.focus({ preventScroll: true });
	}

	/** the list's own row for a set */
	function setRow(at: { ex: number; set: number }): HTMLElement | null {
		return bodyEl?.querySelectorAll('.ex-block')[at.ex]?.querySelectorAll<HTMLElement>('tbody tr')[at.set] ?? null;
	}
	/**
	 * The pill's Done: tick that set exactly as its own circle in the list does (the rest,
	 * the haptic, the page held in place), then follow the workout down — if the next set's
	 * row is not wholly on screen, bring it there. Logging from the pill alone, the list
	 * would otherwise be left behind showing sets long done.
	 */
	async function logFromPill(at: { ex: number; set: number }) {
		spread = null;
		const circle = setRow(at)?.querySelector<HTMLElement>('.setcheck');
		if (circle) await toggleKeepingPlace(at.ex, at.set, circle);
		else workout.toggleSet(at.ex, at.set);
		await followNext();
	}
	/** Stop logged a hold in the store: the same two things the list does for a tick —
	 *  drop the "Apply …" chip (its number is the cell's old one) and follow the workout. */
	function heldFromPill() {
		spread = null;
		void followNext();
	}
	async function followNext() {
		await tick();
		const s = workout.session;
		if (!s || !bodyEl) return;
		const then = nextOpenSet(s.exercises, workout.activeEx, workout.activeSet);
		const row = then ? setRow(then) : null;
		if (!row) return;
		const r = row.getBoundingClientRect();
		const view = bodyEl.getBoundingClientRect();
		if (r.top >= view.top && r.bottom <= view.bottom) return;
		showFromPill('set');
	}
	/**
	 * The pill's read-out: bring the current set's row (or the hold's set, or the rest
	 * banner, which keeps −15, pause and the presets) into view. Changes no data. Never
	 * while a finger is down on the list, and the keep-place spacer is settled first, or
	 * the target would move as it gives itself back.
	 */
	function showFromPill(what: 'set' | 'rest') {
		const body = bodyEl;
		const s = workout.session;
		if (!body || !s) return;
		if (listTouches.size > 0) return;
		holdKeepPlace();
		absorbKeepPlace();
		if (keepPlaceTop > 0) flushSync(() => (keepPlaceTop = 0));
		let target: Element | null = null;
		if (what === 'rest') target = body.querySelector('.rest-banner');
		else {
			const h = workout.hold;
			const at = h ? { ex: h.ex, set: h.setIndex } : nextOpenSet(s.exercises, workout.activeEx, workout.activeSet);
			if (at) target = setRow(at);
		}
		if (!target) return;
		const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
		const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		body.scrollTo({ top: Math.max(0, top - body.clientHeight / 3), behavior: still ? 'auto' : 'smooth' });
	}

	// Swipe-left-to-delete on SET rows. Rows are real <tr>s inside the sets
	// table, so the div-based SwipeActions can't wrap them — instead this is the
	// iOS full-swipe pattern: drag past the threshold and release to delete (the
	// row tints warn once armed). One finger ⇒ one shared drag state. Drags never
	// start on inputs/buttons, and vertical intent hands the gesture to scrolling.
	const SET_DELETE_AT = -80;
	let setDrag = $state<{ ex: number; set: number; x: number; armed: boolean } | null>(null);
	let setDragStart: { x: number; y: number; intent: boolean } | null = null;
	function setRowPointerDown(ex: number, set: number, e: PointerEvent) {
		if ((e.target as HTMLElement).closest('input, button')) return;
		// the last set can't be deleted (Remove is disabled then too): don't let it turn red,
		// ask, buzz — and then do nothing
		if ((workout.session?.exercises[ex]?.sets.length ?? 0) <= 1) return;
		setDragStart = { x: e.clientX, y: e.clientY, intent: false };
		setDrag = { ex, set, x: 0, armed: false };
	}
	function setRowPointerMove(e: PointerEvent) {
		if (!setDrag || !setDragStart) return;
		const dx = e.clientX - setDragStart.x;
		const dy = e.clientY - setDragStart.y;
		if (!setDragStart.intent) {
			if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
				// vertical — this is a scroll, not a swipe
				setDrag = null;
				setDragStart = null;
				return;
			}
			if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
			setDragStart.intent = true;
			try {
				(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
			} catch {
				/* capture unsupported */
			}
		}
		const x = Math.max(-120, Math.min(0, dx));
		const armed = x < SET_DELETE_AT;
		// the tick comes the moment the row turns red, as on iOS — not after letting go
		if (armed && !setDrag.armed) void haptic('light');
		setDrag = { ...setDrag, x, armed };
	}
	async function setRowPointerUp(e: PointerEvent) {
		if (!setDrag) return;
		const el = e.currentTarget as HTMLElement;
		if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
		if (setDragStart?.intent && setDrag.x < SET_DELETE_AT) {
			const { ex, x } = setDrag;
			let set = setDrag.set;
			// same rule as the Remove button: a logged set is data, not a plan
			const target = workout.session?.exercises[ex]?.sets[set];
			const sets = workout.session?.exercises[ex]?.sets ?? [];
			const which = setNames(sets)[set]?.name ?? `Set ${set + 1}`;
			let go = true;
			if (target?.completed) {
				// the row waits where it was pushed, red, while the question is up
				setDragStart = null;
				go = await confirmSheet.ask({
					title: `Delete ${which}?`,
					message: `It’s logged for ${workout.meta[ex]?.name ?? 'this exercise'}, and this can’t be undone.`,
					confirm: 'Delete set',
					destructive: true
				});
				set = workout.session?.exercises[ex]?.sets.indexOf(target) ?? -1;
				if (set < 0) go = false;
			}
			if (go) {
				setDragStart = null;
				// the row leaves the way it was pushed, then the set goes (fade only with
				// Reduce Motion — this is a Web Animation, out of reach of the CSS query)
				const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
				const frames = reduce
					? [{ opacity: 1 }, { opacity: 0 }]
					: [{ transform: `translateX(${x}px)`, opacity: 1 }, { transform: 'translateX(-100%)', opacity: 0 }];
				let anim: Animation | null = null;
				const done = async () => {
					setDrag = null;
					workout.removeSetAt(ex, set);
					await tick();
					// still here (the store refused): undo the fade rather than leave it hidden
					if (el.isConnected) anim?.cancel();
				};
				try {
					anim = el.animate(frames, { duration: reduce ? 140 : 180, easing: 'ease-in', fill: 'forwards' });
					anim.finished.then(done, done);
				} catch {
					void done();
				}
				return;
			}
		}
		setDrag = null;
		setDragStart = null;
	}
	function setRowPointerCancel(e: PointerEvent) {
		const el = e.currentTarget as HTMLElement;
		if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
		setDrag = null;
		setDragStart = null;
	}
	// What a weight cell held when it was focused — propagateWeight needs it to tell
	// "this exercise is all at one load" from a deliberate pyramid or drop set.
	let weightBefore: number | undefined;

	// "Apply to the rest" offer. Raised when a weight/hold/time cell is COMMITTED
	// (onchange, not oninput — mid-typing "8" on the way to "82.5" must not prompt),
	// and only while there is a set it would actually change. propagateWeight has
	// usually already carried the value down, so in the common case this stays null
	// and the row shows nothing.
	let spread = $state<{
		ex: number;
		set: number;
		field: SpreadField;
		label: string;
		count: number;
	} | null>(null);

	function offerSpread(ex: number, set: number, field: SpreadField, label: string) {
		const count = workout.spreadCount(ex, set, field);
		spread = count > 0 ? { ex, set, field, label, count } : null;
	}

	function applySpread() {
		if (!spread) return;
		workout.applyToUnlogged(spread.ex, spread.set, spread.field);
		// no toast: the cells visibly change in the table right under the chip, and
		// the chip removing itself is the confirmation. A banner would cover them.
		spread = null;
		void haptic('light');
	}

	/** A superset set whose round goes straight on to a partner: no rest of its own. */
	function midRound(ex: number, set: number): boolean {
		const s = workout.session;
		return s ? restsMidRound(s.exercises, ex, set, (i) => holdsRest(workout.meta[i])) : false;
	}

	function setRowStyle(ex: number, set: number): string {
		const d = setDrag && setDrag.ex === ex && setDrag.set === set ? setDrag : null;
		const x = d?.x ?? 0;
		return (
			`touch-action:pan-y;transform:translateX(${x}px);` +
			`transition:${d && setDragStart?.intent ? 'none' : 'transform 0.18s ease, background-color 0.18s ease'};` +
			(d?.armed ? 'background-color:var(--warn-tint);' : '')
		);
	}
</script>

{#snippet restCell(exIndex: number, s: number, set: LoggedSet, name: string)}
	<td class={set.completed ? '' : 'muted'}>
		<!-- every pending set gets its own seed input, set 1 included: its rest is the
		     one the timer uses most, and toggleSet reads plannedRest[ex][0] for it.
		     Except mid-round in a superset: no rest there, the round's is on its last exercise. -->
		{#if set.completed}{set.restTakenSec != null ? mmss(set.restTakenSec) : '—'}{:else if midRound(exIndex, s)}<span class="rest-none"><span aria-hidden="true">—</span><span class="sr-only">{name}: no rest of its own, the round's rest is on the superset's last exercise</span></span>{:else}<input class="inp rest-inp" type="text" inputmode="numeric" enterkeyhint="done" aria-label="{name} planned rest" onfocus={selectAll} value={mmss(workout.plannedRest[exIndex]?.[s] ?? 0)} onchange={(e) => workout.setPlannedRest(exIndex, s, parsePadTime(e.currentTarget.value))} />{/if}
	</td>
{/snippet}

{#if workout.session}
	<div class="screen screen-split tabletop-ok">
		<div class="topbar" style="padding-bottom:6px">
			<button class="icon-btn" onclick={minimize} aria-label="Minimize workout — it keeps running" title="Minimize — the workout keeps running">
				<Icon name="chevD" size={20} />
			</button>
			<div style="text-align:center">
				<div style="font-size:calc(var(--dt-base)*15/17);font-weight:600;letter-spacing:-0.2px">{workout.session.title}</div>
				<div class="mono txt-sm" style="margin-top:1px">
					{elapsedClock(workout.elapsedSec)} · {workout.exerciseCount
						? `${workout.activeEx + 1}/${workout.exerciseCount}`
						: 'no exercises'}
					<!-- the rest banner lives inside one exercise block and scrolls away with
					     it; the topbar is outside the scroller, so the countdown stays reachable
					     (.topbar-rest steps back while the status-column timer shows it: app.css) -->
					{#if workout.restForSet}<span class="topbar-rest" style="color:{workout.restOver ? 'var(--warn)' : 'var(--accent-ink)'};font-weight:600"> · {mmss(workout.restRemaining)}</span>{/if}
				</div>
			</div>
			<Button size="regular" onclick={finish} disabled={finishing}>Finish</Button>
		</div>
		{#if finishError}
			<div class="txt-sm" style="padding:0 16px 8px;color:var(--warn)">{finishError}</div>
		{/if}

		<div class="screen-body" bind:this={bodyEl}>
			{#if keepPlaceTop > 0}<div aria-hidden="true" class="keep-place" bind:this={keepEl} style="height:{keepPlaceTop}px"></div>{/if}
			<div class="pad" style="padding-bottom:40px">
				{#if showGymRow}
					<button class="gym-row" type="button" onclick={openGymSheet} aria-label={workout.session.gym ? `Gym: ${workout.session.gym}. Change gym` : 'Set the gym for this workout'}>
						<Icon name="pin" size={15} color="var(--ink-3)" />
						<span class="gym-row-name">{workout.session.gym ?? 'No gym set'}</span>
						<span class="gym-row-act">Change</span>
					</button>
				{/if}
				{#if musicUrl}
					<!-- target=_blank: in the app Capacitor hands it to iOS (UIApplication.open), so
					     the Spotify app opens and the workout stays put; on the web, a new tab -->
					<a class="music-row" href={musicUrl} target="_blank" rel="noopener noreferrer">
						<Icon name="music" size={15} color="var(--ink-3)" />
						<span class="music-row-name">Play on Spotify</span>
						<Icon name="external" size={15} color="var(--accent-ink)" />
					</a>
				{/if}
				<!-- keyed by object identity: the store splices on delete, so an index key
				     would hand row N's SwipeActions (open/drag state) to the row shifting
				     into slot N; swapExercise replaces the object → correctly a fresh row -->
				{#each workout.session.exercises as le, exIndex (le)}
					{@const ex = workout.meta[exIndex]}
					{@const bw = ex?.loadType === 'bodyweight'}
					{@const perSide = ex?.loadType === 'per_side'}
					{@const tt = ex?.trackingType ?? 'weight_reps'}
					{@const cardioDist = ex?.cardioMetric === 'distance'}
					<!-- "W" for a warm-up, working sets numbered among themselves (setKind.ts) -->
					{@const names = setNames(le.sets)}
					{@const warmCount = le.sets.filter((x) => x.kind === 'warmup').length}
					{@const workCount = le.sets.length - warmCount}
					{@const sg = workout.suggestions[exIndex]}
					<div class="ex-block">
						<SwipeActions bind:this={swipeRefs[exIndex]} bind:open={swipeOpen[exIndex]} actionsWidth={240} onOpen={() => closeOtherSwipes(exIndex)}>
							{#snippet children()}
								<div class="ex-head">
									<Thumb equip={ex?.equipment ?? 'dumbbell'} />
									<div class="ex-title">
										<div class="ex-name">{ex?.name}</div>
										<div class="ex-meta">
											{countOf(workCount, 'set')}{#if warmCount}{' '}+ {countOf(warmCount, 'warm-up')}{/if}{#if tt === 'weight_reps' && !bw}{@const target = workout.plannedReps(le) || (ex?.defaultTargetReps ?? '')}{#if target}{' '}· target {target} reps{/if}{/if}
											{#if tt === 'time_hold'}<span class="tt-badge" style="margin-left:6px">time-hold</span>{/if}
											{#if tt === 'cardio'}<span class="tt-badge" style="margin-left:6px">cardio · log-only</span>{/if}
											{#if bw}<span class="tt-badge" style="margin-left:6px">bodyweight</span>{/if}
										</div>
										{#if le.setupNote}
											<span class="setup-note"><Icon name="cog" size={12} sw={2} />{le.setupNote}</span>
										{/if}
									</div>
									<!-- Past sessions of this exercise. On the unfolded Duo it points the
									     left-hand pane here; everywhere else it opens the same view as a
									     sheet, so the history is never tied to one pose. No pressed or
									     selected state: on a phone no pane exists for it to describe, so
									     the mark that says "the pane is showing this one" is CSS, and only
									     where there is a pane (.hist-btn.is-shown in app.css). -->
									<button
										class="icon-btn ghost hist-btn"
										class:is-shown={historyIndex === exIndex}
										aria-label="History for {ex?.name}"
										onpointerdown={(e) => e.stopPropagation()}
										onclick={() => showHistory(exIndex)}
									>
										<Icon name="trend" size={18} color="currentColor" />
									</button>
									<!-- The move/swap/delete drawer is otherwise gesture-only, i.e. absent for
									     VoiceOver, Switch Control and keyboard users. stopPropagation keeps this
									     tap out of the drag machinery underneath. -->
									<button
										class="icon-btn ghost"
										aria-label="Actions for {ex?.name}"
										aria-expanded={swipeOpen[exIndex] ?? false}
										onpointerdown={(e) => e.stopPropagation()}
										onclick={() => swipeRefs[exIndex]?.toggle()}
									>
										<Icon name="more" size={18} color="var(--ink-3)" />
									</button>
								</div>
							{/snippet}
							{#snippet actions()}
								<button class="swipe-btn" style="background:var(--ink-3);width:44px;font-size:calc(var(--dt-base)*16/17)" aria-label="Move up" onclick={() => moveExercise(exIndex, -1)}>↑</button>
								<button class="swipe-btn" style="background:var(--ink-3);width:44px;font-size:calc(var(--dt-base)*16/17)" aria-label="Move down" onclick={() => moveExercise(exIndex, 1)}>↓</button>
								<button class="swipe-btn" style="background:var(--accent)" onclick={() => swapExercise(exIndex)}>
									<Icon name="swap" size={18} color="#fff" sw={2.2} />
									<span>Swap</span>
								</button>
								<button class="swipe-btn" style="background:var(--warn)" onclick={() => removeExercise(exIndex)}>
									<Icon name="trash" size={18} color="#fff" sw={2.2} />
									<span>Delete</span>
								</button>
							{/snippet}
						</SwipeActions>

						<table class="settable editable" aria-label="{ex?.name} sets">
							<thead>
								{#if tt === 'cardio'}
									{#if cardioDist}
										<tr><th scope="col" class="c" style="width:34px"></th><th scope="col" class="l" style="width:34px">Set</th><th scope="col">Time</th><th scope="col">Meters</th><th scope="col">/500m</th></tr>
									{:else}
										<tr><th scope="col" class="c" style="width:34px"></th><th scope="col" class="l" style="width:34px">Set</th><th scope="col">Time</th><th scope="col">Incline</th><th scope="col">Speed</th></tr>
									{/if}
								{:else if tt === 'time_hold'}
									<tr><th scope="col" class="c" style="width:34px"></th><th scope="col" class="l" style="width:38px">Set</th><th scope="col">Rest</th><th scope="col">Hold</th></tr>
								{:else}
									<tr><th scope="col" class="c" style="width:34px"></th><th scope="col" class="l" style="width:38px">Set</th><th scope="col">Rest</th><th scope="col">Reps</th>{#if !bw}<th scope="col" style="width:{perSide ? 74 : 58}px">kg{#if perSide}<span class="col-x2">&nbsp;×2</span>{/if}</th>{/if}{#if settings.current.trackRpe}<th scope="col" style="width:44px">RPE</th>{/if}</tr>
								{/if}
							</thead>
							<tbody>
								<!-- keyed by the set itself, like the exercise blocks: keyed by index, a
								     swipe-deleted row slid back into place wearing the NEXT set's numbers
								     while the last row vanished -->
								{#each le.sets as set, s (set)}
									{@const isActive = exIndex === workout.activeEx && s === workout.activeSet && !set.completed && !isSkippedWarmup(le.sets, s)}
									<tr
										class={set.completed ? 'row-done' : isActive ? 'row-active' : ''}
										style={setRowStyle(exIndex, s)}
										onpointerdown={(e) => setRowPointerDown(exIndex, s, e)}
										onpointermove={setRowPointerMove}
										onpointerup={setRowPointerUp}
										onpointercancel={setRowPointerCancel}
									>
										<td class="c">
											<button class="setcheck {set.completed ? 'done' : ''}" onclick={(e) => { spread = null; void toggleKeepingPlace(exIndex, s, e.currentTarget); }} role="checkbox" aria-checked={set.completed} aria-label="{names[s]?.name ?? `Set ${s + 1}`} of {ex?.name} complete">
												<!-- always there, drawn or not by app.css: so it moves when a set is
												     ticked, and not for every set already done when the screen opens -->
												<Icon name="check" size={14} sw={2.6} color="#fff" />
											</button>
										</td>
										<td class="l muted {set.kind === 'warmup' ? 'set-warm' : ''}" style="font-weight:600;{isActive ? 'color:var(--accent-ink)' : ''}" aria-label={names[s]?.name}>{names[s]?.mark ?? s + 1}</td>

										{#if tt === 'cardio'}
											{#if cardioDist}
												<td><input class="inp" type="text" inputmode="numeric" enterkeyhint="done" aria-label="{names[s]?.name ?? `Set ${s + 1}`} time" value={mmss(set.timeSec ?? 0)} onfocus={selectAll} onchange={(e) => { set.timeSec = parsePadTime(e.currentTarget.value); offerSpread(exIndex, s, 'timeSec', mmss(set.timeSec ?? 0)); }} /></td>
												<td><input class="inp inp-kg" type="number" inputmode="numeric" aria-label="{names[s]?.name ?? `Set ${s + 1}`} meters" value={set.distanceMeters ?? ''} onfocus={selectAll} oninput={(e) => (set.distanceMeters = numOrUndef(e.currentTarget.value))} /></td>
												<td class="muted">{cardioSplit500Sec(set) != null ? mmss(cardioSplit500Sec(set)!) : '—'}</td>
											{:else}
												<td><input class="inp" type="text" inputmode="numeric" enterkeyhint="done" aria-label="{names[s]?.name ?? `Set ${s + 1}`} time" value={mmss(set.timeSec ?? 0)} onfocus={selectAll} onchange={(e) => { set.timeSec = parsePadTime(e.currentTarget.value); offerSpread(exIndex, s, 'timeSec', mmss(set.timeSec ?? 0)); }} /></td>
												<td><input class="inp inp-kg" type="number" inputmode="decimal" aria-label="{names[s]?.name ?? `Set ${s + 1}`} incline" value={set.incline ?? ''} onfocus={selectAll} oninput={(e) => (set.incline = numOrUndef(e.currentTarget.value))} /></td>
												<td><input class="inp inp-kg" type="number" inputmode="decimal" aria-label="{names[s]?.name ?? `Set ${s + 1}`} speed" value={set.speed ?? ''} onfocus={selectAll} oninput={(e) => (set.speed = numOrUndef(e.currentTarget.value))} /></td>
											{/if}
										{:else if tt === 'time_hold'}
											{@render restCell(exIndex, s, set, names[s]?.name ?? `Set ${s + 1}`)}
											<td><input class="inp" type="text" inputmode="numeric" enterkeyhint="done" aria-label="{names[s]?.name ?? `Set ${s + 1}`} hold time" value={mmss(set.durationSec ?? 0)} onfocus={selectAll} onchange={(e) => { set.durationSec = parsePadTime(e.currentTarget.value); offerSpread(exIndex, s, 'durationSec', mmss(set.durationSec ?? 0)); }} /></td>
										{:else}
											{@render restCell(exIndex, s, set, names[s]?.name ?? `Set ${s + 1}`)}
											<td><input class="inp" type="number" inputmode="numeric" aria-label="{names[s]?.name ?? `Set ${s + 1}`} reps" value={set.reps ?? ''} onfocus={selectAll} oninput={(e) => (set.reps = numOrUndef(e.currentTarget.value))} /></td>
											{#if !bw}
												<!-- on commit, the new load carries down to the later sets that still
												     agreed with the old one (see workout.propagateWeight) -->
												<td><input class="inp inp-kg" type="number" step="0.5" inputmode="decimal" aria-label="{names[s]?.name ?? `Set ${s + 1}`} weight in kilograms" value={set.weight ?? ''} onfocus={(e) => { weightBefore = set.weight; selectAll(e); }} oninput={(e) => (set.weight = numOrUndef(e.currentTarget.value))} onchange={() => { workout.propagateWeight(exIndex, s, weightBefore); offerSpread(exIndex, s, 'weight', `${set.weight} kg`); }} /></td>
											{/if}
											{#if settings.current.trackRpe}
												<td><input class="inp" type="number" step="0.5" min="6" max="10" inputmode="decimal" aria-label="{names[s]?.name ?? `Set ${s + 1}`} RPE" value={set.rpe ?? ''} onfocus={selectAll} oninput={(e) => (set.rpe = numOrUndef(e.currentTarget.value))} /></td>
											{/if}
										{/if}
									</tr>
								{/each}
							</tbody>
						</table>
						<!-- "Apply to the rest": raised only for THIS exercise, only after a
						     weight/time cell is committed, and only when there is a set it would
						     actually change. States the value and the count so the blast radius is
						     visible before the tap — and it never touches a logged set. -->
						{#if spread && spread.ex === exIndex}
							<div style="display:flex;padding:9px 2px 0">
								<button
									class="chip accent"
									onclick={applySpread}
									aria-label="Apply {spread.label} to the {spread.count} unlogged {spread.count === 1 ? 'set' : 'sets'} of {ex?.name}. Logged sets are not changed."
								>
									<Icon name="check" size={13} sw={2.4} color="var(--accent-ink)" />
									Apply {spread.label} to {spread.count} more {spread.count === 1 ? 'set' : 'sets'}
								</button>
							</div>
						{/if}

						<!-- Remove mirrors the Add/Remove pair in the template editor: the swipe
						     gesture on a set row stays the sighted shortcut, but it is unreachable
						     by VoiceOver/keyboard/Switch Control, so the action needs a real button. -->
						<div style="display:flex;align-items:center;gap:0 16px;flex-wrap:wrap">
							<button
								class="txt-sm tap-row"
								style="display:flex;align-items:center;gap:6px;padding:9px 2px 0;color:var(--ink-2);background:none;border:none"
								onclick={() => { spread = null; addSetKeepingPlace(exIndex); }}
							>
								<Icon name="plus" size={13} sw={2.2} color="var(--ink-3)" />Add set
							</button>
							<button
								class="txt-sm tap-row"
								style="display:flex;align-items:center;gap:6px;padding:9px 2px 0;color:var(--ink-2);background:none;border:none"
								onclick={() => { spread = null; removeLastSet(exIndex); }}
								disabled={le.sets.length <= 1}
								aria-label="Remove last set from {ex?.name}"
							>
								<Icon name="minus" size={13} sw={2.2} color="var(--ink-3)" />Remove
							</button>
							{#if tt !== 'cardio'}
								<button
									class="txt-sm tap-row"
									style="display:flex;align-items:center;gap:6px;padding:9px 2px 0;color:var(--ink-2);background:none;border:none"
									onclick={(e) => { spread = null; openWarmups(le, e); }}
									aria-label="Warm-up sets for {ex?.name}"
								>
									<span class="set-warm" aria-hidden="true" style="font-weight:700">W</span>Warm-up
								</button>
							{/if}
						</div>

						<!-- platesPerSide's input is the BAR TOTAL. A per-side exercise logs one
						     side, so there is no total to break down — suppress rather than invent one. -->
						{#if ex?.equipment === 'barbell' && !perSide && exIndex === workout.activeEx && (le.sets[workout.activeSet]?.weight ?? 0) > 0}
							<div class="txt-sm" style="display:flex;align-items:center;gap:8px;padding:9px 2px 0;color:var(--ink-2)">
								<span style="font-size:calc(var(--dt-base)*10.5/17);font-weight:600;letter-spacing:0.4px;color:var(--ink-3);border:1px solid var(--line);border-radius:5px;padding:1px 5px">BAR</span>
								<span class="mono">{formatPerSide(platesPerSide(le.sets[workout.activeSet]?.weight ?? 0))}</span>
								<span style="color:var(--ink-3)">/ side</span>
							</div>
						{/if}

						{#if sg}
							<div style="display:flex;align-items:center;gap:8px;padding:10px 2px 2px;flex-wrap:wrap">
								<Icon name="spark" size={14} color="var(--accent)" />
								<span class="txt-sm" style="color:var(--ink-2)">Last {suggestionLastLabel(sg)} · {suggestionVerdict(sg, 'workout')}</span>
								<!-- "Last …" is history and always shown; only the suggested STEP is the
								     auto-progression feature the Settings toggle governs -->
								{#if settings.current.autoProgression}
									<span class="suggest">
										{sg.stepLabel} · {suggestionTargetLabel(sg)}
									</span>
								{/if}
							</div>
						{/if}

						{#if workout.restForSet?.ex === exIndex}
							<div style="margin:14px 0"><RestBanner compact={bannerCompact} onskip={skipFromBanner} /></div>
						{/if}
					</div>
				{/each}
				<Button variant="bordered" full style="margin-top:6px" onclick={() => goto('/picker?to=workout')}>
					<Icon name="plus" size={18} />Add exercise
				</Button>

				<div style="margin-top:20px">
					<div class="h-sec" style="margin-bottom:8px">Session notes</div>
					<textarea
						class="note-input"
						placeholder="How did it go? Form cues, how you felt, anything to remember…"
						value={workout.session.note ?? ''}
						oninput={(e) => workout.setNote(e.currentTarget.value)}
					></textarea>
				</div>

				<!-- Discarding used to be what the topbar chevron did. Now that the chevron
				     minimizes, throwing the workout away needs its own named control — kept
				     at the bottom, out of the logging path, and still confirm-gated. -->
				<div style="margin-top:24px;display:flex;justify-content:center">
					<Button variant="destructive" size="regular" onclick={discardWorkout}>Discard workout</Button>
				</div>
			</div>
		</div>
		<!-- Skip in the rest banner: its Undo, over the list for a few seconds. No height of
		     its own, so nothing in the list moves when it comes or goes. -->
		<div class="undo-toast">
			{#if undoSkip != null}
				{@const token = undoSkip}
				<div class="undo-toast-pill" out:backdropOut>
					<span aria-hidden="true">Rest skipped</span>
					<button type="button" class="undo-toast-btn" aria-label="Undo skip" onclick={(e) => void undoSkipFromToast(token, e)} bind:this={undoEl}>Undo</button>
				</div>
			{/if}
			<span class="sr-only" role="status">{undoSkip != null ? 'Rest skipped. Undo is available for 5 seconds' : ''}</span>
		</div>
	</div>
	<!-- The left half of the unfolded iPhone Duo, or the raised half in the tabletop
	     pose (.tabletop-ok); display:none everywhere else. The rest countdown leads
	     it while resting. -->
	<aside class="split-aside tabletop-ok" aria-label="Next set and exercise history" bind:this={paneEl}>
		<div class="split-aside-body">
			<WorkoutNow />
			<ExerciseHistory
				exercise={historyExercise}
				sessions={pastSessions}
				templateId={workout.session.sourceTemplateId}
				templateName={workout.session.title ?? 'this template'}
				gym={workout.session.gym}
				nextTarget={historyNext}
				bind:scope={historyScope}
				titleId="exhist-pane-title"
			/>
			{#if !historyExercise}
				<div class="txt">Add an exercise and its last sessions show up here.</div>
			{/if}
		</div>
	</aside>
	<!-- The folded Duo's status column: the workout's timer (never a link). After the
	     screen in reading order; inert under any sheet. -->
	{#if pillShown}
		<WorkoutTimer blocked={sheetUp} onshow={showFromPill} ondone={(at) => void logFromPill(at)} onlogged={heldFromPill} />
	{/if}
{:else if savedSession}
	<!-- saved, and on the way to its own page: the same block that page opens with -->
	<div class="screen">
		<TopBar title="Workout" back={false} />
		<div class="screen-body">
			<div class="pad" style="padding-bottom:28px"><SessionSummary session={savedSession} saved /></div>
		</div>
	</div>
{/if}

{#if historySheet && workout.session}
	<button class="sheet-backdrop hist-sheet" aria-label="Close history" onclick={closeHistory} out:backdropOut></button>
	<div class="sheet sheet-scroll hist-sheet" role="dialog" aria-modal="true" aria-labelledby="exhist-sheet-title" tabindex="-1" use:dialogFocus={closeHistory} use:sheetDrag={closeHistory} out:sheetOut>
		<div class="sheet-grip" aria-hidden="true"></div>
		<ExerciseHistory
			exercise={historyExercise}
			sessions={pastSessions}
			templateId={workout.session.sourceTemplateId}
			templateName={workout.session.title ?? 'this template'}
			gym={workout.session.gym}
			nextTarget={historyNext}
			bind:scope={historyScope}
			titleId="exhist-sheet-title"
			onclose={closeHistory}
		/>
	</div>
{/if}

{#if warmupFor && warmupIndex >= 0}
	<WarmupSheet
		exerciseName={workout.meta[warmupIndex]?.name ?? 'This exercise'}
		rows={warmupRows}
		ontoggle={(i, on) => workout.markWarmup(warmupIndex, i, on)}
		onclose={closeWarmups}
	/>
{/if}

{#if gymSheet && workout.session}
	<button class="sheet-backdrop" aria-label="Close gym" onclick={closeGymSheet} out:backdropOut></button>
	<div class="sheet sheet-scroll" role="dialog" aria-modal="true" aria-labelledby="gym-sheet-title" tabindex="-1" use:dialogFocus={closeGymIfIdle} use:sheetDrag={closeGymIfIdle} out:sheetOut>
		<div class="sheet-grip" aria-hidden="true"></div>
		<div class="h-card" id="gym-sheet-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Where are you training?</div>
		<div class="txt" style="margin-bottom:14px">Machine and cable exercises use your last numbers from this gym. Free weights are the same everywhere.</div>
		<GymPicker label="Gym" id="workout-gym" {gyms} bind:value={gymDraft} onenter={applyGym} />
		<div style="display:flex;gap:10px;margin-top:18px">
			<Button variant="bordered" full onclick={closeGymSheet} disabled={gymBusy}>Cancel</Button>
			<Button full onclick={applyGym} disabled={gymBusy}>{gymBusy ? 'Updating…' : 'Done'}</Button>
		</div>
	</div>
{/if}

{#if endAsk}
	<button class="sheet-backdrop" aria-label="Cancel" onclick={() => answerEnd(null)} out:backdropOut></button>
	<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="end-title" tabindex="-1" use:dialogFocus={() => answerEnd(null)} use:sheetDrag={() => answerEnd(null)} out:sheetOut>
		<div class="sheet-grip" aria-hidden="true"></div>
		<div class="h-card" id="end-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">{endAsk.at !== null ? 'When did you finish?' : `Save a ${endAsk.hours}-hour workout?`}</div>
		<div class="txt" style="margin-bottom:16px">
			{#if endAsk.at !== null}
				Your last set{endAsk.afterBreak ? ' before the break' : ''} was at {clockAt(endAsk.at, Date.now())}. Ending now would save a workout of {endAsk.open}{settings.current.writeToHealth ? ', in Apple Health too' : ''}.
			{:else if settings.current.writeToHealth}
				This workout has been open for {endAsk.open}. Ending now saves all of it, in Apple Health too — and Apple Health keeps that even if you correct the times here later.
			{:else}
				This workout has been open for {endAsk.open}. Ending now saves all of it — you can correct the times afterwards with Edit workout.
			{/if}
		</div>
		<div style="display:flex;flex-direction:column;gap:9px">
			{#if endAsk.at !== null}
				<Button full onclick={() => answerEnd(endAsk?.at ?? undefined)}>End at {clockAt(endAsk.at, Date.now())}</Button>
			{/if}
			<Button variant={endAsk.at !== null ? 'bordered' : undefined} full onclick={() => answerEnd(undefined)}>End now</Button>
			<Button variant="plain" full onclick={() => answerEnd(null)}>Keep going</Button>
		</div>
	</div>
{/if}

{#if syncPrompt}
	<button class="sheet-backdrop" aria-label="Dismiss" onclick={finalizeSync} disabled={syncBusy} out:backdropOut></button>
	<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" tabindex="-1" bind:this={syncSheetEl} use:dialogFocus={dismissSyncIfIdle} use:sheetDrag={dismissSyncIfIdle} out:sheetOut>
		<div class="sheet-grip" aria-hidden="true"></div>
		<!-- Not over the naming step: that one opens with the keyboard up, and on the folded
		     Duo the icon's height is what cut Back and Save in half (seen 2026-12-24). -->
		{#if !fork}
			<span class="stat-ic" style="width:46px;height:46px;background:var(--accent-tint);margin-bottom:14px"><Icon name="swap" size={22} color="var(--accent-ink)" /></span>
		{/if}

		{#if syncPrompt.template && fork}
			<!-- Step 2 of "Save as a new template": name it. The source template is not
			     touched — which is the whole point: one template per gym, because machines
			     are calibrated differently and the same routine needs different numbers. -->
			<div class="h-card" id="sheet-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Save as a new template</div>
			<div class="txt" style="margin-bottom:14px">“{syncPrompt.template.name}” stays exactly as it is. The new template is this workout as you logged it.</div>
			<input
				class="inp"
				style="width:100%;height:44px;margin-bottom:8px;text-align:left;padding-inline:12px"
				type="text"
				placeholder="Template name"
				aria-label="New template name"
				aria-invalid={forkNameTaken}
				autocapitalize="words"
				enterkeyhint="done"
				aria-describedby="fork-name-hint"
				bind:value={fork.name}
				use:focusSelectNode
				onkeydown={(e) => { if (e.key === 'Enter') void saveFork(); }}
			/>
			<div id="fork-name-hint" class="txt-sm" style="min-height:1.4em;margin:0 4px 12px;color:{forkNameTaken ? 'var(--warn)' : 'var(--ink-3)'}" aria-live="polite">
				{#if forkNameTaken}You already have a template with this name.{:else}{forkCost}{/if}
			</div>
			<div style="display:flex;gap:10px">
				<Button variant="bordered" style="flex:1" onclick={leaveFork} disabled={syncBusy}>Back</Button>
				<Button style="flex:1.3" onclick={saveFork} disabled={syncBusy || !fork.name.trim() || forkNameTaken}>
					{syncBusy ? 'Working…' : 'Save new template'}
				</Button>
			</div>
		{:else if syncPrompt.template}
			<div class="h-card" id="sheet-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Update “{syncPrompt.template.name}”?</div>
			<div class="txt" style="margin-bottom:16px">You made changes this workout — apply them back to the template for next time?</div>
			{#if syncOtherGym}
				<div class="txt-sm" style="margin:-8px 0 16px">This workout was at {syncOtherGym}, and the template belongs to {syncPrompt.template.gym}. Machine and cable weights stay as the template has them; “Save as a new template” keeps this gym’s numbers.</div>
			{/if}
			<!-- Weights-only is the FILLED (default) action: it only touches numbers on
			     sets the template already has. The whole-template option rewrites the
			     exercise list to exactly what was logged — destructive, undoable only by
			     rebuilding the template by hand — so it is bordered and states its cost. -->
			<div style="display:flex;flex-direction:column;gap:9px">
				<Button onclick={() => chooseTemplateSync('weightsOnly')} disabled={syncBusy}>
					Update weights only
				</Button>
				<Button variant="bordered" onclick={() => chooseTemplateSync('full')} disabled={syncBusy}>
					Replace template with this workout
				</Button>
				{#if fullSyncCost}
					<div class="txt-sm" style="margin:-4px 4px 2px;color:var(--ink-3);text-align:center">{fullSyncCost}</div>
				{/if}
				<!-- Non-destructive sibling of Replace: same content, but as a separate
				     template you name in the next step. The ellipsis says there is one. -->
				<Button variant="bordered" onclick={openFork} disabled={syncBusy}>
					Save as a new template…
				</Button>
				<!-- the dismissive last option is the kit's Default (plain) style, not
				     another outlined pill fighting the ones above for weight -->
				<Button variant="plain" onclick={() => chooseTemplateSync('none')} disabled={syncBusy}>
					{syncBusy ? 'Working…' : 'Leave template as-is'}
				</Button>
			</div>
		{:else}
			<div class="h-card" id="sheet-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Save as a template?</div>
			<div class="txt" style="margin-bottom:14px">Turn this quick-logged workout into a reusable template.</div>
			<input
				class="inp"
				style="width:100%;height:44px;margin-bottom:8px;text-align:left;padding-inline:12px"
				type="text"
				placeholder="Template name"
				aria-label="Template name"
				aria-invalid={newNameTaken}
				aria-describedby="new-name-hint"
				autocapitalize="words"
				enterkeyhint="done"
				bind:value={newTemplateName}
				onkeydown={(e) => e.key === 'Enter' && void saveAsNewTemplate(true)}
			/>
			<div id="new-name-hint" class="txt-sm" style="min-height:1.4em;margin:0 4px 12px;color:var(--warn)" aria-live="polite">
				{#if newNameTaken}You already have a template with this name.{/if}
			</div>
			<div style="display:flex;gap:10px">
				<Button variant="bordered" style="flex:1" onclick={() => saveAsNewTemplate(false)} disabled={syncBusy}>Don't save</Button>
				<Button style="flex:1.3" onclick={() => saveAsNewTemplate(true)} disabled={syncBusy || !newTemplateName.trim() || newNameTaken}>
					{syncBusy ? 'Working…' : 'Save as template'}
				</Button>
			</div>
		{/if}
		{#if syncError}
			<div class="txt-sm" style="margin-top:10px;padding-inline:4px;color:var(--warn)">{syncError}</div>
		{/if}
	</div>
{/if}
