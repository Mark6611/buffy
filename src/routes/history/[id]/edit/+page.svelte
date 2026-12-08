<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { page } from '$app/stores';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { skipNextRestore } from '$lib/scrollMemory';
	import { getRepository } from '$lib/db';
	import type { Exercise, WorkoutSession } from '$lib/types';
	import { createSessionEditDraft, createSessionEditExercise, appendSessionEditSet, isSessionEditDraft, resetDraftTimesForZone, sessionEditTimeZone, validateSessionEdit, type SessionEditDraft, type DraftExercise, type DraftSet } from '$lib/sessionEdit';
	import { filterCatalog } from '$lib/exerciseSearch';
	import { autoBackup } from '$lib/data';
	import { syncWidget } from '$lib/widgetSync';
	import { runCloudSync } from '$lib/cloudSync';
	import { settings } from '$lib/stores/settings.svelte';
	import { isNative } from '$lib/native';
	import Button from '$lib/components/Button.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import SessionEditSet from '$lib/components/SessionEditSet.svelte';
	import GymPicker from '$lib/components/GymPicker.svelte';
	import { loadKnownGyms } from '$lib/gymList';
	import type { KnownGym } from '$lib/gyms';
	import { setNames } from '$lib/setKind';
	import { sheetOut, backdropOut, sheetDrag, dialogFocus } from '$lib/sheet';

	const id = $derived($page.params.id ?? '');
	const cacheKey = $derived(`buffy:historyEdit:${id}`);
	let original = $state<WorkoutSession | null>(null);
	let draft = $state<SessionEditDraft | null>(null);
	let baseline = $state('');
	let catalog = $state<Exercise[]>([]);
	const byId = $derived(Object.fromEntries(catalog.map((ex) => [ex.id, ex])));
	let loaded = $state(false);
	let loadError = $state('');
	let saving = $state(false);
	let leaving = $state(false);
	let restored = $state(false);
	let cacheError = $state(false);
	let errors = $state<Record<string, string>>({});
	let saveError = $state('');
	let conflict = $state(false);
	let discardOpen = $state(false);
	let pendingDestination = $state('');
	// True when the place we are leaving for is the PREVIOUS history entry — then the way
	// out is history.back(), never a new entry. Pushing the workout page on top of the
	// editor left the editor underneath it: Back reopened the editor, whose Cancel pushed
	// the workout page again, with no way out but deleting the workout.
	let pendingIsBack = $state(false);
	let reloadRequested = $state(false);
	let timesReset = $state(false);
	/** Path of the page that opened the editor ('' on a cold load of this URL). */
	let openedFrom = '';
	// a cold load arrives with a `from` whose url is null — that threw here on every reload
	afterNavigate((navigation) => { openedFrom = navigation.from?.url?.pathname ?? ''; });
	const detailPath = $derived(`/history/${id}`);
	const UPDATED_KEY = 'buffy:historyUpdated';
	let pickerOpen = $state(false);
	let query = $state('');
	let timingOpen = $state(true);
	const matches = $derived(filterCatalog(catalog, 'All', query));
	const dirty = $derived(draft ? JSON.stringify(draft) !== baseline : false);
	const setCount = $derived(draft?.exercises.reduce((count, row) => count + row.sets.filter((set) => set.completed && !set.warmup).length, 0) ?? 0);
	const duration = $derived.by(() => {
		if (!draft) return '';
		const minutes = (Date.parse(draft.endedAtLocal) - Date.parse(draft.startedAtLocal)) / 60000;
		if (!Number.isFinite(minutes) || minutes <= 0) return '';
		const rounded = Math.round(minutes);
		if (rounded < 60) return `${rounded} min`;
		return `${Math.floor(rounded / 60)} hr ${rounded % 60} min`;
	});
	type Undo = { kind: 'exercise'; row: DraftExercise; index: number; label: string } | { kind: 'set'; rowKey: string; set: DraftSet; index: number; label: string };
	let undo = $state<Undo | null>(null);

	function clearCache() {
		try { localStorage.removeItem(cacheKey); } catch { /* Saving to the repository does not depend on localStorage. */ }
	}
	async function load(restore = true) {
		loadError = '';
		try {
			const repo = getRepository();
			const [session, exercises] = await Promise.all([repo.getSession(id), repo.listExercises()]);
			catalog = exercises;
			if (!session || session.deletedAt || !session.endedAt) {
				loadError = 'This finished workout is no longer available.';
				return;
			}
			let source = session;
			let recovered: SessionEditDraft | null = null;
			let zoneReset = false;
			if (restore) {
				try {
					const cached = JSON.parse(localStorage.getItem(cacheKey) ?? 'null');
					if (cached?.version === 1) {
						if (cached.original?.id === id) {
							if (cached.original.endedAt && isSessionEditDraft(cached.draft)) {
								// Validate the cached baseline's shape before accepting either part.
								createSessionEditDraft(cached.original);
								source = cached.original;
								recovered = cached.draft;
								// a draft cached before workouts had a gym: take the stored one
								if (typeof cached.draft.gym !== 'string') cached.draft.gym = cached.original.gym ?? '';
								// typed in another time zone: keep the edits, not their wall-clock times
								zoneReset = resetDraftTimesForZone(cached.draft, cached.original, cached.zone);
							}
						}
					}
				} catch { /* An old or malformed draft must not block access to saved history. */ }
			}
			original = source;
			baseline = JSON.stringify(createSessionEditDraft(source));
			draft = recovered ?? createSessionEditDraft(source);
			restored = !!recovered;
			timesReset = zoneReset;
			errors = {};
			saveError = '';
			conflict = false;
			undo = null;
		} catch {
			loadError = 'Could not load this workout. Please try again.';
		} finally {
			loaded = true;
		}
	}
	onMount(() => { void load(); });
	// Gyms already in use, as one-tap choices; a failed read just means typing the name.
	let gyms = $state<KnownGym[]>([]);
	onMount(() => { loadKnownGyms().then((g) => (gyms = g)).catch(() => {}); });
	$effect(() => {
		if (!loaded || leaving || !draft || !original) return;
		if (!dirty) { clearCache(); return; }
		try {
			localStorage.setItem(cacheKey, JSON.stringify({ version: 1, zone: sessionEditTimeZone(), original: $state.snapshot(original), draft: $state.snapshot(draft) }));
			cacheError = false;
		} catch { cacheError = true; }
	});

	beforeNavigate((navigation) => {
		if (leaving) return;
		if (saving) { navigation.cancel(); return; }
		if (pickerOpen) {
			if (!navigation.willUnload) { navigation.cancel(); pickerOpen = false; return; }
		}
		if (!dirty) return;
		navigation.cancel();
		// For a document unload SvelteKit displays the browser's confirmation;
		// the local draft is already persisted, so reopening recovers it.
		if (navigation.willUnload) return;
		pendingDestination = navigation.to?.url.href ?? detailPath;
		// a Back gesture or button: SvelteKit has put the entry back, so Discard goes back again
		pendingIsBack = navigation.type === 'popstate' && navigation.delta === -1;
		reloadRequested = false;
		discardOpen = true;
	});
	/** Leave the editor without stacking a new entry on top of it. */
	async function leaveTo(destination: string, isBack: boolean) {
		if (isBack) {
			history.back();
			return;
		}
		await goto(destination, { replaceState: true });
	}
	function cancel() {
		if (saving) return;
		if (dirty) {
			pendingDestination = detailPath;
			pendingIsBack = openedFrom === detailPath;
			reloadRequested = false;
			discardOpen = true;
		} else {
			leaving = true;
			void leaveTo(detailPath, openedFrom === detailPath);
		}
	}
	async function discard() {
		discardOpen = false;
		if (reloadRequested) {
			// Keep the recoverable draft if reloading fails.
			await load(false);
			if (!loadError) clearCache();
			return;
		}
		leaving = true;
		clearCache();
		try { await leaveTo(pendingDestination || detailPath, pendingIsBack); }
		catch {
			leaving = false;
			// Discard has been confirmed even if the destination failed to open.
			if (original) draft = createSessionEditDraft($state.snapshot(original));
			saveError = 'Changes discarded. Could not open History. Please try again.';
		}
	}
	function removeExercise(index: number) {
		if (!draft) return;
		const [row] = draft.exercises.splice(index, 1);
		undo = { kind: 'exercise', row, index, label: `${byId[row.exerciseId]?.name ?? 'Exercise'} removed` };
		errors = {};
	}
	function removeSet(row: DraftExercise, index: number) {
		// named before it is taken out, as the screen named it
		const was = setNames(row.sets.map((x) => (x.warmup ? { kind: 'warmup' as const } : {})))[index]?.name ?? `Set ${index + 1}`;
		const [set] = row.sets.splice(index, 1);
		undo = { kind: 'set', rowKey: row.key, set, index, label: `${was} removed` };
		errors = {};
	}
	function undoRemoval() {
		if (!draft || !undo) return;
		if (undo.kind === 'exercise') draft.exercises.splice(undo.index, 0, undo.row);
		else {
			const rowKey = undo.rowKey;
			draft.exercises.find((row) => row.key === rowKey)?.sets.splice(undo.index, 0, undo.set);
		}
		undo = null;
		errors = {};
	}
	async function addExercise(exercise: Exercise) {
		if (!draft) return;
		const row = createSessionEditExercise(exercise);
		draft.exercises.push(row);
		pickerOpen = false;
		errors = {};
		await tick();
		document.getElementById(row.key)?.scrollIntoView({ block: 'start', behavior: 'auto' });
		// focus now, still inside the tap — iOS only raises the keyboard for a focus made
		// in response to the user's touch. The picker, still sliding out, leaves it alone
		// (dialogFocus only restores focus that is still its own).
		document.getElementById(row.key)?.querySelector<HTMLInputElement>('.inp')?.focus();
	}
	function closePicker() { pickerOpen = false; }
	function closeDiscard() { discardOpen = false; }
	async function updateRelatedData() {
		const repo = getRepository();
		await Promise.allSettled([
			autoBackup(),
			Promise.all([repo.listSessions(), repo.listTemplates()]).then(([sessions, templates]) => syncWidget(sessions, templates)),
			settings.load().then(() => { if (settings.current.cloudSyncEnabled) return runCloudSync(); })
		]);
	}
	async function save() {
		if (!original || !draft || saving) return;
		saveError = '';
		let result: ReturnType<typeof validateSessionEdit>;
		// A throw here must not turn Save into a button that silently does nothing.
		try { result = validateSessionEdit($state.snapshot(original), $state.snapshot(draft), $state.snapshot(byId)); }
		catch {
			saveError = 'Could not check your changes. Your draft is still here. Please try again.';
			return;
		}
		if (!result.ok) {
			errors = result.errors;
			if (errors.startedAtLocal || errors.endedAtLocal) timingOpen = true;
			saveError = 'Check the highlighted fields before saving.';
			await tick();
			document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
			return;
		}
		errors = {};
		saving = true;
		try {
			const saved = await getRepository().saveSessionEdit($state.snapshot(original), result.session);
			if (saved.status === 'missing') {
				saveError = 'This workout was deleted. Your draft is still here, but it cannot be saved over a deleted workout.';
				return;
			}
			if (saved.status === 'conflict') {
				conflict = true;
				saveError = 'This workout changed since you opened it. Your draft is still here. Reload the latest workout before editing again.';
				return;
			}
			// The transaction is committed. Establish a fresh baseline before any
			// navigation so a route failure cannot leave a stale, unprotected draft.
			original = saved.session;
			draft = createSessionEditDraft(saved.session);
			baseline = JSON.stringify(draft);
			restored = false;
			undo = null;
			conflict = false;
			leaving = true;
			clearCache();
			void updateRelatedData();
			// Back to the workout page that opened the editor, which shows the confirmation
			// once. Only a cold-loaded editor has no such entry and replaces itself instead.
			const viaBack = openedFrom === detailPath;
			if (viaBack) {
				try { sessionStorage.setItem(UPDATED_KEY, id); } catch { /* the banner is a courtesy */ }
				// the "Workout updated." line sits at the top of the workout: arrive there, not
				// at the scroll position the workout was left at
				skipNextRestore();
			}
			try { await leaveTo(`${detailPath}?updated=1`, viaBack); }
			catch {
				leaving = false;
				saveError = 'Workout saved. Could not open History. You can keep editing or tap Cancel to return.';
			}
		} catch {
			saveError = 'Could not save your changes. Your draft is still here. Please try again.';
		} finally { saving = false; }
	}

</script>

<svelte:head><title>Edit workout · Buffy</title></svelte:head>

<div class="screen">
	<div class="editor-main" inert={pickerOpen || discardOpen}>
		<header class="editor-top"><Button variant="plain" size="regular" onclick={cancel} disabled={saving}>Cancel</Button><h1>Edit workout</h1><span aria-hidden="true" class="top-spacer"></span></header>
		<div class="screen-body">
			{#if !loaded}<p class="pad txt" role="status">Loading workout…</p>
			{:else if loadError}<div class="pad"><p role="alert">{loadError}</p><Button variant="bordered" onclick={() => load()}>Try again</Button></div>
			{:else if draft}
				<form id="workout-edit" class="editor-content pad" onsubmit={(event) => { event.preventDefault(); void save(); }}>
					<fieldset disabled={saving}>
						{#if restored}<p class="notice" role="status">Unsaved changes restored.{#if timesReset}{' '}This device’s time zone has changed, so the date and times were reset to the saved ones.{/if}</p>{/if}
						{#if cacheError}<p class="notice" role="status">Draft recovery is unavailable. Keep this screen open until you save.</p>{/if}
						<div class="intro"><p class="eyebrow">CORRECT YOUR LOG</p><p class="txt-sm">Changes apply to this workout. Your routine stays as planned.</p></div>
						<div class="card card-pad session-fields">
							<label class="field"><span>Workout name</span><input class="inp title-input" type="text" placeholder="Workout" bind:value={draft.title} /></label>
							<label class="field"><span>Workout notes</span><textarea class="inp" rows="2" placeholder="What would you like to remember?" bind:value={draft.note}></textarea></label>
								<GymPicker label="Gym" id="session-gym" {gyms} bind:value={draft.gym} />
							<details class="timing" bind:open={timingOpen}>
								<summary><span>Date & duration</span><span class="mono">{duration}</span></summary>
								<div class="time-fields">
									<label class="field"><span>Started at</span><input class="inp" type="datetime-local" step="1" aria-label="Started at" bind:value={draft.startedAtLocal} aria-invalid={!!errors.startedAtLocal} aria-describedby={errors.startedAtLocal ? 'start-error' : undefined} />{#if errors.startedAtLocal}<span id="start-error" class="error">{errors.startedAtLocal}</span>{/if}</label>
									<label class="field"><span>Finished at</span><input class="inp" type="datetime-local" step="1" aria-label="Finished at" bind:value={draft.endedAtLocal} aria-invalid={!!errors.endedAtLocal} aria-describedby={errors.endedAtLocal ? 'end-error' : undefined} />{#if errors.endedAtLocal}<span id="end-error" class="error">{errors.endedAtLocal}</span>{/if}</label>
								</div><p class="txt-sm time-hint">Dates and times use this device’s time zone.</p>
							</details>
						</div>
						<div class="section-heading"><h2>Logged exercises</h2><span>{draft.exercises.length}</span></div>
						{#if errors.exercises}<p class="error">{errors.exercises}</p>{/if}
						{#each draft.exercises as row, rowIndex (row.key)}
							{@const exercise = byId[row.exerciseId]}
							{@const source = original?.exercises.find((_, index) => row.key === `e:${index}`)}
							<section class="card exercise-card" id={row.key} aria-label={`${exercise?.name ?? 'Unavailable exercise'} logged sets`}>
								<div class="exercise-head"><Thumb equip={exercise?.equipment ?? 'dumbbell'} size="sm" /><div class="exercise-name"><h3>{exercise?.name ?? 'Unavailable exercise'}</h3>{#if source?.groupId}<span class="txt-sm">Superset</span>{/if}{#if source?.setupNote}<p class="txt-sm">{source.setupNote}</p>{/if}</div><button class="icon-btn remove-exercise" type="button" aria-label={`Remove ${exercise?.name ?? 'exercise'}`} onclick={() => removeExercise(rowIndex)}><Icon name="trash" size={18} /></button></div>
								{#if !exercise}<p class="txt-sm">This exercise is no longer in your library. Its logged measurements are preserved.</p>{/if}
								{#if errors[`exercises/${row.key}`]}<p class="error">{errors[`exercises/${row.key}`]}</p>{/if}
								<div class="set-list">{#each row.sets as set, setIndex (set.key)}<SessionEditSet bind:set={row.sets[setIndex]} {exercise} name={setNames(row.sets.map((x) => (x.warmup ? { kind: 'warmup' as const } : {})))[setIndex]?.name ?? `Set ${setIndex + 1}`} path={`exercises/${row.key}/${set.key}`} {errors} dropsWhenUnticked={source?.sets.find((old) => old.index === set.index)?.completed ?? true} onremove={() => removeSet(row, setIndex)} />{/each}</div>
								{#if exercise}<Button variant="plain" size="medium" full onclick={() => { appendSessionEditSet(row, exercise); errors = {}; }}><Icon name="plus" size={16} />Add set</Button>{/if}
							</section>
						{/each}
						<Button variant="bordered" full onclick={() => { query = ''; pickerOpen = true; }}><Icon name="plus" size={18} />Add exercise</Button>
						{#if isNative}<p class="txt-sm health-note">Changes update Buffy. Workouts already saved to Apple Health won’t be changed.</p>{/if}
					</fieldset>
				</form>
			{/if}
		</div>
		{#if draft}
			<footer class="editor-footer">
				{#if undo}<div class="undo" role="status"><span>{undo.label}</span><Button size="regular" variant="plain" onclick={undoRemoval} disabled={saving}>Undo</Button></div>{/if}
				{#if saveError}<div class="save-error" role="alert"><p>{saveError}</p>{#if conflict}<Button size="regular" variant="bordered" onclick={() => { reloadRequested = true; discardOpen = true; }}>Reload latest</Button>{/if}</div>{/if}
				<div class="save-row"><span class="txt-sm">{setCount} completed {setCount === 1 ? 'set' : 'sets'}<br /><span class="draft-status">{dirty ? 'Unsaved changes' : 'No changes yet'}</span></span><Button type="submit" form="workout-edit" disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save changes'}</Button></div>
			</footer>
		{/if}
	</div>
	{#if discardOpen}
		<button class="sheet-backdrop" aria-label="Keep editing" onclick={closeDiscard} out:backdropOut></button>
		<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="discard-title" tabindex="-1" use:dialogFocus={closeDiscard} use:sheetDrag={closeDiscard} out:sheetOut>
			<div class="sheet-grip" aria-hidden="true"></div><h2 class="h-card" id="discard-title">Discard changes?</h2><p class="txt dialog-copy">{reloadRequested ? 'Your draft will be replaced with the latest saved workout.' : 'Your saved workout will stay as it was. These edits will be removed.'}</p><div class="dialog-actions"><Button variant="bordered" onclick={closeDiscard}>Keep editing</Button><Button variant="destructive" onclick={discard}>Discard changes</Button></div>
		</div>
	{/if}
	{#if pickerOpen}
		<button class="sheet-backdrop" aria-label="Close exercise picker" onclick={closePicker} out:backdropOut></button>
		<div class="sheet picker" role="dialog" aria-modal="true" aria-labelledby="picker-title" tabindex="-1" use:dialogFocus={closePicker} use:sheetDrag={closePicker} out:sheetOut>
			<div class="sheet-grip" aria-hidden="true"></div><div class="picker-heading"><h2 class="h-card" id="picker-title">Add exercise</h2><Button variant="plain" size="regular" onclick={closePicker}>Done</Button></div>
			<input class="inp search-input" type="search" aria-label="Search exercises" placeholder="Search exercises…" bind:value={query} />
			<div class="picker-results">{#each matches as exercise (exercise.id)}<button type="button" class="picker-row" aria-label={exercise.name} onclick={() => addExercise(exercise)}><Thumb equip={exercise.equipment} size="sm" /><span>{exercise.name}<small>{exercise.equipment}</small></span><Icon name="plus" size={18} /></button>{:else}<p class="txt empty-results">No exercises found. Try another name.</p>{/each}</div>
		</div>
	{/if}
</div>

<style>
	.editor-main { display:flex; flex-direction:column; flex:1; min-height:0; }
	.editor-top { padding:calc(var(--safe-top, 0px) + 8px) 14px 10px; display:flex; align-items:center; justify-content:space-between; gap:8px; border-bottom:1px solid var(--line); }
	.editor-top h1 { font-size:calc(var(--dt-base)*17/17); font-weight:600; margin:0; text-align:center; }
	.top-spacer { width:68px; }
	.editor-content { padding-top:20px; padding-bottom:24px; }
	fieldset { border:0; margin:0; padding:0; min-width:0; }
	.intro { margin-bottom:16px; }
	.eyebrow { font-size:calc(var(--dt-base)*10/17); letter-spacing:.12em; font-weight:600; color:var(--accent-ink); margin:0 0 5px; }
	.intro p:last-child { margin:0; }
	.session-fields { display:flex; flex-direction:column; gap:16px; }
	.field { display:flex; flex-direction:column; gap:7px; font-size:calc(var(--dt-base)*12/17); color:var(--ink-2); min-width:0; }
	.field .inp { width:100%; min-width:0; min-height:46px; font-size:max(16px,var(--dt-base)); padding:10px 12px; text-align:left; }
	/* iOS sizes a native date field to its text and ignores width:100%: "5 Dec BE 2569 at
	   21:56" (a Buddhist-calendar locale) ran past the card's edge in the simulator.
	   Without the native appearance it takes the column's width; tapping still opens
	   the system date picker. */
	.field .inp[type='datetime-local'] { display:block; -webkit-appearance:none; appearance:none; max-width:100%; }
	.field .inp[type='datetime-local']::-webkit-date-and-time-value { text-align:left; }
	.field textarea { resize:vertical; font-family:var(--font-ui); }
	.title-input { font-weight:500; }
	.timing { border-top:1px solid var(--line); padding-top:4px; }
	.timing summary { display:flex; justify-content:space-between; gap:10px; cursor:pointer; min-height:44px; align-items:center; font-size:calc(var(--dt-base)*12/17); }
	.timing summary::after { content:'+'; color:var(--accent-ink); }
	.timing[open] summary::after { content:'−'; }
	.timing summary .mono { margin-left:auto; color:var(--ink-3); }
	.time-fields { display:grid; grid-template-columns:minmax(0,1fr); gap:14px; margin-top:10px; }
	.time-hint { margin:10px 0 0; }
	.section-heading { display:flex; align-items:center; gap:8px; margin:24px 0 12px; }
	.section-heading h2 { font-size:calc(var(--dt-base)*16/17); margin:0; }
	.section-heading > span { color:var(--ink-3); font-size:calc(var(--dt-base)*12/17); }
	.exercise-card { padding:14px; margin-bottom:14px; scroll-margin-top:12px; }
	.exercise-head { display:flex; align-items:center; gap:10px; margin-bottom:14px; }
	.exercise-name { flex:1; min-width:0; }
	.exercise-name h3 { margin:0; font-size:calc(var(--dt-base)*14/17); line-height:1.4; }
	.exercise-name p { margin:4px 0 0; }
	.remove-exercise { color:var(--ink-3); flex-shrink:0; }
	.set-list { display:flex; flex-direction:column; gap:10px; margin-bottom:4px; }
	.editor-footer { padding:10px 20px calc(12px + env(safe-area-inset-bottom, 0px)); border-top:1px solid var(--line); background:var(--surface); }
	.save-row { display:flex; align-items:center; justify-content:space-between; gap:12px; }
	.draft-status { font-size:calc(var(--dt-base)*11/17); color:var(--ink-3); }
	.undo { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:calc(var(--dt-base)*12/17); border-bottom:1px solid var(--line); margin-bottom:8px; }
	.undo > span { overflow-wrap:anywhere; }
	.save-error { color:var(--warn); font-size:calc(var(--dt-base)*12/17); max-height:25vh; overflow:auto; margin-bottom:10px; }
	.save-error p { margin:0 0 8px; }
	.error { color:var(--warn); font-size:calc(var(--dt-base)*12/17); }
	.inp[aria-invalid="true"] { border-color:var(--warn); }
	.notice { padding:10px 12px; background:var(--accent-tint); border-radius:12px; font-size:calc(var(--dt-base)*12/17); margin:0 0 16px; }
	.health-note { margin:16px 4px 0; }
	.dialog-copy { margin:10px 0 20px; }
	.dialog-actions { display:flex; gap:10px; flex-wrap:wrap; }
	.dialog-actions :global(.btn) { flex:1; }
	.picker { display:flex; flex-direction:column; height:80%; max-height:700px; }
	.picker-heading { display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:12px; }
	.search-input { width:100%; min-height:48px; padding:12px; flex-shrink:0; font-size:max(16px,var(--dt-base)); }
	.picker-results { overflow:auto; margin-top:12px; min-height:0; }
	.picker-row { display:flex; align-items:center; gap:12px; width:100%; padding:14px 0; text-align:left; border-bottom:1px solid var(--line); }
	.picker-row > span { flex:1; font-size:calc(var(--dt-base)*14/17); }
	.picker-row small { display:block; color:var(--ink-3); margin-top:4px; font-size:calc(var(--dt-base)*11/17); text-transform:capitalize; }
	.empty-results { padding:16px 0; }
	@media (max-width:340px) { .top-spacer { display:none; } .save-row { align-items:stretch; flex-direction:column; } }
</style>
