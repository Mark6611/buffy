<script lang="ts">
	import { page } from '$app/stores';
	import { confirmSheet } from '$lib/stores/confirm.svelte';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { editor, parseTemplateDraftCache, type EditorLoad, type TemplateDraftCache } from '$lib/stores/editor.svelte';
	import { countOf, mmss, parseMmss } from '$lib/format';
	import Icon from '$lib/components/Icon.svelte';
	import Button from '$lib/components/Button.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import GymPicker from '$lib/components/GymPicker.svelte';
	import LoadFailed from '$lib/components/LoadFailed.svelte';
	import { loadKnownGyms } from '$lib/gymList';
	import type { KnownGym } from '$lib/gyms';
	import WarmupSheet from '$lib/components/WarmupSheet.svelte';
	import { setNames } from '$lib/setKind';
	import { holdsRest, planShape, restsMidRound } from '$lib/workoutOrder';
	import type { PlannedSet } from '$lib/types';
	import { exactKg } from '$lib/format';
	import { tick } from 'svelte';
	import { backdropOut, dialogFocus, sheetDrag, sheetOut } from '$lib/sheet';

	const id = $derived($page.params.id ?? '');
	// An unsaved draft stays on this device until it is saved or discarded, so an iOS
	// WebView reload — or the app being closed mid-edit — does not lose it. Keyed by the
	// ROUTE id: a new template's draft lives under 'new' (see parseTemplateDraftCache).
	const cacheKey = $derived(`buffy:templateDraft:${id}`);

	let loadState = $state<'loading' | 'ready' | 'failed' | 'missing'>('loading');
	let restored = $state(false);
	// the cached draft was made from an older version of this template, so it was dropped
	let restoreDropped = $state(false);
	let saving = $state(false);
	// set once the way out is decided (saved, or discarded): the guard lets it through
	let leaving = $state(false);
	let cacheOk = true;
	let discardOpen = $state(false);
	let pendingDestination = '';
	// the navigation that was stopped was a step BACK: Discard then goes back again,
	// instead of pushing the previous screen on top of this editor
	let pendingIsBack = false;

	// Where the editor was opened from (editor.openedFrom). Both halves arrive
	// separately — afterNavigate reports the previous page, load() says whether this is
	// a fresh open, the picker coming back, or a restored draft — so it is settled when
	// the second of them lands.
	let navFrom: string | null = null;
	let loadResult: EditorLoad | null = null;
	let recoveredFrom = '';
	afterNavigate((navigation) => {
		if (navFrom !== null) return;
		// a cold load arrives with a `from` whose url is null
		navFrom = navigation.from?.url?.pathname ?? '';
		settleOpenedFrom();
	});
	function settleOpenedFrom() {
		if (navFrom === null) return;
		if (loadResult === null) return;
		// back from the picker / custom exercise: it was opened from where it was before
		if (loadResult === 'kept') return;
		// a reload has no previous page to report: take the one the draft was saved with
		if (loadResult === 'restored') {
			if (navFrom === '') {
				editor.openedFrom = recoveredFrom;
				return;
			}
		}
		editor.openedFrom = navFrom;
	}

	function clearCache() {
		try {
			localStorage.removeItem(cacheKey);
		} catch {
			/* nothing was kept, then */
		}
	}

	let loadSeq = 0;
	async function open() {
		const seq = ++loadSeq;
		loadState = 'loading';
		restored = false;
		restoreDropped = false;
		let recovered: TemplateDraftCache | null = null;
		try {
			recovered = parseTemplateDraftCache(localStorage.getItem(cacheKey), id);
		} catch {
			/* storage blocked: open without recovery rather than not at all */
		}
		try {
			const result = await editor.load(id, recovered);
			if (seq !== loadSeq) return;
			loadResult = result;
			recoveredFrom = recovered?.openedFrom ?? '';
			if (result === 'missing') {
				clearCache();
				loadState = 'missing';
				return;
			}
			restored = result === 'restored';
			if (recovered) {
				// made from an older version of this template (a workout or iCloud has
				// changed it since): never put it over the newer one
				if (result === 'loaded') {
					restoreDropped = true;
					clearCache();
				}
			}
			loadState = 'ready';
			settleOpenedFrom();
			if (result === 'kept') void reveal(editor.takeReveal());
		} catch {
			// editor.load cleared the draft before it failed: there is nothing to save over
			if (seq === loadSeq) loadState = 'failed';
		}
	}
	onMount(() => {
		void open();
	});

	// Keep the draft while it differs from what is stored; forget it once it does not.
	$effect(() => {
		if (loadState !== 'ready') return;
		if (leaving) return;
		if (!editor.draft) return;
		if (!editor.dirty) {
			clearCache();
			return;
		}
		const cache = editor.draftCache();
		try {
			localStorage.setItem(cacheKey, JSON.stringify(cache));
			cacheOk = true;
		} catch {
			cacheOk = false; // full or blocked: the in-app guard still protects it
		}
	});

	// Leaving with unsaved changes asks first (the history editor's pattern). The picker
	// is not leaving: keepDraft carries the draft there and back.
	beforeNavigate((navigation) => {
		if (leaving) return;
		if (editor.keepDraft) return;
		if (saving) {
			navigation.cancel();
			return;
		}
		if (!editor.dirty) return;
		// A reload or the app closing: the draft is already in localStorage and comes
		// back with an "Unsaved changes restored" note — unless it could not be written.
		if (navigation.willUnload) {
			if (!cacheOk) navigation.cancel();
			return;
		}
		navigation.cancel();
		pendingDestination = navigation.to?.url.href ?? '';
		// a Back gesture or button: SvelteKit has put the entry back, so Discard goes back again
		pendingIsBack = navigation.type === 'popstate' && navigation.delta === -1;
		askDiscard();
	});

	function askDiscard() {
		// one sheet at a time: a Back swipe can arrive with the warm-up sheet open
		if (warmupFor != null) warmupFor = null;
		discardOpen = true;
	}
	function back() {
		if (saving) return;
		if (editor.dirty) {
			pendingDestination = '';
			pendingIsBack = true;
			askDiscard();
			return;
		}
		history.back();
	}
	function closeDiscard() {
		discardOpen = false;
	}
	async function discard() {
		discardOpen = false;
		leaving = true;
		clearCache();
		if (pendingIsBack) {
			history.back();
			return;
		}
		try {
			await goto(pendingDestination || '/', { replaceState: true });
		} catch {
			leaving = false;
		}
	}

	/**
	 * Back from the picker: bring the exercise just added into view — it lands at the end
	 * of the list, under the fold. The layout first puts the screen back where it was
	 * scrolled ($lib/scrollMemory) and holds it there for a few frames, so this waits for
	 * the position to settle before moving it, and gives up if the user touches the screen.
	 */
	async function reveal(index: number | null) {
		if (index == null) return;
		await tick();
		const card = document.getElementById(`tpl-ex-${index}`);
		const scroller = card?.closest<HTMLElement>('.screen-body');
		if (!card) return;
		if (!scroller) return;
		let touched = false;
		const stop = () => (touched = true);
		const opts = { capture: true, passive: true } as const;
		window.addEventListener('touchstart', stop, opts);
		window.addEventListener('wheel', stop, opts);
		const done = () => {
			window.removeEventListener('touchstart', stop, opts);
			window.removeEventListener('wheel', stop, opts);
		};
		let last = scroller.scrollTop;
		let still = 0;
		let frames = 0;
		const step = () => {
			if (touched) return done();
			if (!card.isConnected) return done();
			frames++;
			const top = scroller.scrollTop;
			still = top === last ? still + 1 : 0;
			last = top;
			if (still < 8) {
				if (frames < 120) {
					requestAnimationFrame(step);
					return;
				}
			}
			done();
			const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
			card.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
		};
		requestAnimationFrame(step);
	}

	// Gyms already in use, offered as one-tap choices. A failed read just means typing it.
	let gyms = $state<KnownGym[]>([]);
	onMount(() => { loadKnownGyms().then((g) => (gyms = g)).catch(() => {}); });
	const draft = $derived(editor.draft);
	// A superset rests after each round, on its last exercise ($lib/workoutOrder): the
	// others' Rest cells would set a rest nothing times, so they show "—".
	const shape = $derived(draft ? planShape(draft.exercises) : []);
	// cardio has no Rest field, so a superset's rest can't be planned on it
	const holds = (i: number): boolean => holdsRest(editor.meta[draft?.exercises[i]?.exerciseId ?? '']);
	const midRound = (i: number, s: number): boolean => restsMidRound(shape, i, s, holds);
	// the caption sits under a table with Rest cells; cardio's table has none
	const hasMidRound = (i: number): boolean =>
		holds(i) && (draft?.exercises[i]?.plannedSets ?? []).some((_, s) => midRound(i, s));

	// Cleared back to blank, the gym is absent again — as it is stored — so typing a name
	// and deleting it is not an unsaved change.
	function setGym(v: string) {
		const d = editor.draft;
		if (!d) return;
		if (v) d.gym = v;
		else delete d.gym;
	}

	function numOrUndef(v: string): number | undefined {
		const n = parseFloat(v);
		return Number.isFinite(n) ? n : undefined;
	}

	let saveError = $state('');

	// ── Warm-up sets of one exercise (see $lib/setKind): a switch per planned set, and a
	// ladder built from the first working set.
	let warmupFor = $state<number | null>(null);
	let warmupNote = $state('');
	let warmupOpener: HTMLElement | null = null;
	const warmupRows = $derived.by(() => {
		const te = warmupFor != null ? editor.draft?.exercises[warmupFor] : undefined;
		if (!te) return [];
		const names = setNames(te.plannedSets);
		return te.plannedSets.map((ps, i) => {
			const reps = ps.targetReps != null ? `${ps.targetReps}` : '';
			const weight = ps.targetWeight != null ? exactKg(ps.targetWeight) : '';
			const hold = ps.targetDurationSec != null ? mmss(ps.targetDurationSec) : '';
			const detail = weight ? (reps ? `${weight}×${reps}` : `${weight} kg`) : ps.targetReps != null ? countOf(ps.targetReps, 'rep') : hold;
			return { name: names[i].name, detail, warmup: ps.kind === 'warmup' };
		});
	});
	function openWarmups(i: number, e: MouseEvent) {
		warmupOpener = e.currentTarget as HTMLElement;
		warmupNote = '';
		warmupFor = i;
	}
	function closeWarmups() {
		warmupFor = null;
		const opener = warmupOpener;
		warmupOpener = null;
		void tick().then(() => { if (opener?.isConnected) opener.focus(); });
	}
	function suggestWarmups() {
		if (warmupFor == null) return;
		const built = editor.addWarmupLadder(warmupFor);
		warmupNote = built
			? 'Warm-up sets added ahead of your working sets. Adjust any of them in the table.'
			: 'Enter a weight for the first working set first — and a bodyweight or timed exercise takes no ladder.';
	}

	async function save() {
		if (saving) return;
		if (!editor.draft) return;
		// Refuse to write an empty draft (no name, no exercises — a junk "New Template"),
		// or an exercise left with warm-ups only. See editor.saveProblem.
		const problem = editor.saveProblem();
		if (problem) {
			saveError = problem;
			// it is printed at the top of the list, and Save is often tapped far below it
			await tick();
			document.getElementById('tpl-save-error')?.scrollIntoView({ block: 'nearest' });
			return;
		}
		saveError = '';
		saving = true;
		try {
			const tid = await editor.save();
			if (!tid) return;
			leaving = true;
			clearCache();
			const detail = `/template/${tid}`;
			// Opened with Edit on this template's own screen: go BACK to it. Replacing
			// this entry with it left Home → template → template, so the first Back
			// replayed the screen you were already on.
			if (editor.openedFrom === detail) {
				history.back();
				return;
			}
			// New, Duplicate, or a cold load: replaceState, this editor entry is spent once
			// saved. A push would leave /template/new/edit on the stack, so Back from the
			// detail screen would land on a blank "New Template" editor.
			try {
				await goto(detail, { replaceState: true });
			} catch {
				leaving = false;
				saveError = 'Template saved, but it could not be opened. Tap Back to leave.';
			}
		} catch (e) {
			saveError = e instanceof Error ? e.message : 'Could not save this template. Try again.';
		} finally {
			saving = false;
		}
	}

	async function removeExercise(i: number) {
		const te = editor.draft?.exercises[i];
		if (!te) return;
		const name = editor.meta[te.exerciseId]?.name ?? 'this exercise';
		const ok = await confirmSheet.ask({
			title: `Remove ${name}?`,
			message: `Its ${countOf(te.plannedSets.length, 'planned set')} go with it. Nothing changes until you save the template.`,
			confirm: 'Remove',
			destructive: true
		});
		// the draft may have changed while the sheet was up: remove the same exercise, by identity
		const at = ok ? (editor.draft?.exercises.indexOf(te) ?? -1) : -1;
		if (at >= 0) editor.removeExercise(at);
	}
</script>

{#snippet restCell(i: number, s: number, ps: PlannedSet, label: string)}
	{#if midRound(i, s)}
		<td class="muted"><span class="rest-none"><span aria-hidden="true">—</span><span class="sr-only">{label}: no rest of its own, the round's rest is on the superset's last exercise</span></span></td>
	{:else}
		<td><input class="inp" type="text" aria-label="{label} target rest" value={mmss(ps.targetRestSec ?? 0)} onchange={(e) => (ps.targetRestSec = parseMmss(e.currentTarget.value))} /></td>
	{/if}
{/snippet}

<div class="screen">
	<div class="topbar">
		<button class="icon-btn" onclick={back} aria-label="Back"><Icon name="back" size={20} /></button>
		<!-- editor.isNew, not id: a new template's draft carries its own uuid, and the
		     title must not flip to "Edit Template" for one that has never been saved. -->
		<div class="topbar-title">{editor.isNew ? 'New Template' : 'Edit Template'}</div>
		<Button size="regular" onclick={save} disabled={saving || loadState !== 'ready'}>Save</Button>
	</div>

	<div class="screen-body">
		{#if loadState === 'failed'}
			<LoadFailed noun="template" onretry={() => void open()} />
		{:else if loadState === 'missing'}
			<div class="pad" style="padding-top:48px;text-align:center" role="alert">
				<div class="h-card">This template is no longer here.</div>
				<p class="txt">It may have been deleted on this device or another.</p>
				<Button variant="bordered" onclick={() => goto('/', { replaceState: true })}>Back to Workouts</Button>
			</div>
		{:else if loadState === 'loading'}
			<!-- a local read, usually done within a frame: say so to VoiceOver, but do not
			     flash a line of text at everyone else -->
			<span class="sr-only" role="status">Loading template</span>
		{:else if draft}
			<div class="pad" style="padding-bottom:var(--actionbar-clear)">
				{#if restored}
					<p class="notice" role="status">Unsaved changes restored.</p>
				{:else if restoreDropped}
					<p class="notice" role="status">This template changed since your last unsaved edits, so they were not restored.</p>
				{/if}
				{#if saveError}
					<div class="txt-sm" id="tpl-save-error" role="alert" style="color:var(--warn);margin-bottom:10px">{saveError}</div>
				{/if}
				<div class="txt-sm" style="margin-bottom:6px">NAME</div>
				<input
					class="h-app"
					style="font-size:calc(var(--dt-base)*24/17);width:100%;border:none;border-bottom:2px solid var(--accent);background:transparent;padding-bottom:8px;margin-bottom:18px"
					aria-label="Template name"
					placeholder="Template name"
					bind:value={draft.name}
				/>

				<div style="margin-bottom:20px">
					<GymPicker
						label="GYM"
						id="template-gym"
						{gyms}
						hint="Machine and cable weights are kept per gym. Past workouts from this template that name no gym are tagged with it too."
						bind:value={() => draft.gym ?? '', setGym}
					/>
					{#if editor.gymMoved}
						<div class="card" style="margin-top:10px">
							<div class="row" style="justify-content:space-between;gap:12px">
								<div style="min-width:0">
									<div style="font-weight:600">Reset machine and cable weights</div>
									<div class="txt-sm">They were set at {editor.storedGym}. On save, the ones you have not changed here are replaced with what you last lifted at the new gym, or left blank. Turn this off only if it is the same gym under a new name.</div>
								</div>
								<button class="toggle {editor.resetGymWeights ? 'on' : ''}" type="button" role="switch" aria-checked={editor.resetGymWeights} aria-label="Reset machine and cable weights for the new gym" onclick={() => (editor.resetGymWeights = !editor.resetGymWeights)}><i></i></button>
							</div>
						</div>
					{/if}
				</div>

				<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
					<span class="h-sec">Exercises · {draft.exercises.length}</span>
					{#if editor.selection.size > 0}
						<span class="chip accent" style="font-size:calc(var(--dt-base)*11/17)">{editor.selection.size} selected</span>
					{/if}
				</div>

				<div style="display:flex;flex-direction:column;gap:10px">
					<!-- keyed by OBJECT IDENTITY, not index: the rows carry live inputs, and
					     reordering with an index key would hand row N's DOM (and whatever is
					     half-typed in it) to the exercise shifting into slot N. Same reason the
					     live workout keys its exercise blocks by `le`. -->
					{#each draft.exercises as te, i (te)}
						{@const ex = editor.meta[te.exerciseId]}
						{@const tt = ex?.trackingType ?? 'weight_reps'}
						{@const bw = ex?.loadType === 'bodyweight'}
						{@const names = setNames(te.plannedSets)}
						{@const perSide = ex?.loadType === 'per_side'}
						{@const cardioDist = ex?.cardioMetric === 'distance'}
						<div class="card card-pad tpl-ex" id="tpl-ex-{i}" style={te.groupId ? 'border-color:var(--accent)' : ''}>
							<div style="display:flex;align-items:center;gap:10px">
								<button class="setcheck {editor.selection.has(i) ? 'done' : ''}" style="width:22px;height:22px" onclick={() => editor.toggleSelect(i)} role="checkbox" aria-checked={editor.selection.has(i)} aria-label="Select {ex?.name}">
									{#if editor.selection.has(i)}<Icon name="check" size={13} sw={2.6} color="#fff" />{/if}
								</button>
								<Thumb equip={ex?.equipment ?? 'dumbbell'} size="sm" />
								<div style="flex:1;min-width:0">
									<div class="ex-name" style="font-size:calc(var(--dt-base)*14/17)">{ex?.name}</div>
									{#if te.groupId}
										<!-- A full-size chip, not a dense badge: this ungroups a superset, so it
										     needs a real target. margin-top gives its hit expansion room to reach
										     44pt without the band reaching the exercise name above it. -->
										<button class="chip accent" style="margin-top:8px" onclick={() => editor.ungroup(te.groupId!)}>
											<Icon name="link" size={13} color="var(--accent-ink)" sw={2.2} />Superset · ungroup
										</button>
									{/if}
								</div>
								<button class="icon-btn ghost" onclick={() => removeExercise(i)} aria-label="Remove {ex?.name}"><Icon name="trash" size={17} color="var(--ink-3)" /></button>
							</div>

							<table class="settable editable" style="margin-top:8px" aria-label="{ex?.name} planned sets">
								<thead>
									{#if tt === 'cardio'}
										{#if cardioDist}
											<tr><th scope="col" class="l" style="width:34px">Set</th><th scope="col">Time</th><th scope="col">Meters</th></tr>
										{:else}
											<tr><th scope="col" class="l" style="width:34px">Set</th><th scope="col">Time</th><th scope="col">Incl</th><th scope="col">Spd</th></tr>
										{/if}
									{:else if tt === 'time_hold'}
										<tr><th scope="col" class="l" style="width:34px">Set</th><th scope="col">Hold</th><th scope="col">Rest</th></tr>
									{:else}
										<tr><th scope="col" class="l" style="width:34px">Set</th><th scope="col">Reps</th>{#if !bw}<th scope="col">kg{#if perSide}<span class="col-x2">&nbsp;×2</span>{/if}</th>{/if}<th scope="col">Rest</th></tr>
									{/if}
								</thead>
								<tbody>
									{#each te.plannedSets as ps, s (s)}
										<tr>
											<td class="l muted {ps.kind === 'warmup' ? 'set-warm' : ''}" aria-label={names[s]?.name}>{names[s]?.mark ?? s + 1}</td>
											{#if tt === 'cardio'}
												{#if cardioDist}
													<td><input class="inp" type="text" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target time" value={mmss(ps.targetTimeSec ?? 0)} onchange={(e) => (ps.targetTimeSec = parseMmss(e.currentTarget.value))} /></td>
													<td><input class="inp inp-kg" type="number" inputmode="numeric" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target meters" value={ps.targetDistanceMeters ?? ''} oninput={(e) => (ps.targetDistanceMeters = numOrUndef(e.currentTarget.value))} /></td>
												{:else}
													<td><input class="inp" type="text" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target time" value={mmss(ps.targetTimeSec ?? 0)} onchange={(e) => (ps.targetTimeSec = parseMmss(e.currentTarget.value))} /></td>
													<td><input class="inp inp-kg" type="number" inputmode="decimal" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target incline" value={ps.targetIncline ?? ''} oninput={(e) => (ps.targetIncline = numOrUndef(e.currentTarget.value))} /></td>
													<td><input class="inp inp-kg" type="number" inputmode="decimal" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target speed" value={ps.targetSpeed ?? ''} oninput={(e) => (ps.targetSpeed = numOrUndef(e.currentTarget.value))} /></td>
												{/if}
											{:else if tt === 'time_hold'}
												<td><input class="inp" type="text" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target hold time" value={mmss(ps.targetDurationSec ?? 0)} onchange={(e) => (ps.targetDurationSec = parseMmss(e.currentTarget.value))} /></td>
												{@render restCell(i, s, ps, names[s]?.name ?? `Set ${s + 1}`)}
											{:else}
												<!-- type=number alone opens iOS's small punctuation keyboard: reps get
												     the number pad, weights the pad with a decimal point -->
												<td><input class="inp" type="number" inputmode="numeric" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target reps" value={ps.targetReps ?? ''} oninput={(e) => (ps.targetReps = numOrUndef(e.currentTarget.value))} /></td>
												{#if !bw}<td><input class="inp inp-kg" type="number" step="0.5" inputmode="decimal" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target weight in kilograms" value={ps.targetWeight ?? ''} oninput={(e) => (ps.targetWeight = numOrUndef(e.currentTarget.value))} /></td>{/if}
												{@render restCell(i, s, ps, names[s]?.name ?? `Set ${s + 1}`)}
											{/if}
										</tr>
									{/each}
								</tbody>
							</table>
							{#if hasMidRound(i)}
								<div class="txt-sm muted" style="margin-top:6px">Straight on to the next exercise — the rest after each round is set further down the superset.</div>
							{/if}
							<!-- wraps on a 320pt screen: Remove drops to its own line instead of
							     spilling out of the card -->
							<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
								<!-- Reorder lives beside the set controls rather than in the row header:
								     three icon buttons up there squeezed the exercise name to a wrap. -->
								<Button size="medium" variant="bordered" iconOnly label="Move {ex?.name} up" disabled={!editor.canMove(i, -1)} onclick={() => editor.moveExercise(i, -1)}><Icon name="arrowU" size={15} /></Button>
								<Button size="medium" variant="bordered" iconOnly label="Move {ex?.name} down" disabled={!editor.canMove(i, 1)} onclick={() => editor.moveExercise(i, 1)}><Icon name="arrowD" size={15} /></Button>
								<Button size="medium" variant="bordered" style="flex:1 1 96px" onclick={() => editor.addSet(i)}><Icon name="plus" size={15} />Add set</Button>
								<!-- never the only set, nor the last working set (editor.canRemoveSet) -->
								<Button size="medium" variant="bordered" style="flex:1 1 96px" disabled={!editor.canRemoveSet(i)} onclick={() => editor.removeSet(i)}><Icon name="minus" size={15} />Remove</Button>
							</div>
							{#if tt !== 'cardio'}
								<!-- its own row: a fifth control beside Add / Remove squeezed all of them -->
								<div style="margin-top:8px">
									<Button size="medium" variant="plain" full label="Warm-up sets for {ex?.name}" onclick={(e: MouseEvent) => openWarmups(i, e)}><span class="set-warm" aria-hidden="true" style="font-weight:700">W</span>Warm-up sets</Button>
								</div>
							{/if}
						</div>
					{/each}
				</div>

				<Button variant="bordered" full style="margin-top:14px" onclick={() => { editor.keepDraft = true; goto('/picker?to=tpl'); }}>
					<Icon name="plus" size={18} />Add exercise
				</Button>
			</div>
		{/if}
	</div>

	{#if editor.selection.size >= 2}
		<div class="actionbar">
			<Button style="flex:1" onclick={() => editor.groupSelected()}>
				<Icon name="link" size={18} color="#fff" />Group as superset · {editor.selection.size}
			</Button>
		</div>
	{/if}
	{#if warmupFor != null && editor.draft?.exercises[warmupFor]}
		<WarmupSheet
			exerciseName={editor.meta[editor.draft.exercises[warmupFor].exerciseId]?.name ?? 'This exercise'}
			rows={warmupRows}
			ontoggle={(i, on) => { if (warmupFor != null) editor.markWarmup(warmupFor, i, on); }}
			onladder={suggestWarmups}
			ladderNote={warmupNote}
			onclose={closeWarmups}
		/>
	{/if}
	{#if discardOpen}
		<button class="sheet-backdrop" aria-label="Keep editing" onclick={closeDiscard} out:backdropOut></button>
		<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="tpl-discard-title" tabindex="-1" use:dialogFocus={closeDiscard} use:sheetDrag={closeDiscard} out:sheetOut>
			<div class="sheet-grip" aria-hidden="true"></div>
			<h2 class="h-card" id="tpl-discard-title">Discard changes?</h2>
			<p class="txt dialog-copy">{editor.isNew ? 'This template has not been saved. Everything in it will be removed.' : 'Your saved template will stay as it was. These edits will be removed.'}</p>
			<div class="dialog-actions">
				<Button variant="bordered" onclick={closeDiscard}>Keep editing</Button>
				<Button variant="destructive" onclick={discard}>Discard changes</Button>
			</div>
		</div>
	{/if}
</div>

<style>
	.notice { padding: 10px 12px; background: var(--accent-tint); border-radius: 12px; font-size: calc(var(--dt-base) * 12 / 17); margin: 0 0 16px; }
	.dialog-copy { margin: 10px 0 20px; }
	.dialog-actions { display: flex; gap: 10px; flex-wrap: wrap; }
	.dialog-actions :global(.btn) { flex: 1; }
	/* the reveal after the picker lands the card clear of the screen's edges */
	.tpl-ex { scroll-margin: 12px 0; }
</style>
