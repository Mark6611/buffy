<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { getRepository } from '$lib/db';
	import { captureSessionIntensity } from '$lib/sessionIntensity';
	import { sessionVolume, sessionSetCount, sessionDurationSec, cardioSplit500Sec } from '$lib/compute';
	import { setNames } from '$lib/setKind';
	import { hhmm, mmss, kg, volK, elapsedClock, durationLabel } from '$lib/format';
	import { dayWithYear } from '$lib/historyFormat';
	import { buildTemplateFromSession, forkTemplateFromSession, suggestForkName, templateNameTaken } from '$lib/templateSync';
	import { sheetOut, backdropOut, sheetDrag, dialogFocus } from '$lib/sheet';
	import type { WorkoutSession, Exercise, LoggedExercise, SupersetGroup, Template } from '$lib/types';
	import TopBar from '$lib/components/TopBar.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import Kpi from '$lib/components/Kpi.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import Button from '$lib/components/Button.svelte';

	const id = $derived($page.params.id ?? '');
	let s = $state<WorkoutSession | null>(null);
	let byId = $state<Map<string, Exercise>>(new Map());
	let loaded = $state(false);
	let loadError = $state('');
	// "Workout updated." after an edit. The editor returns here with history.back(), so
	// the news arrives as a one-shot flag rather than in the URL (a ?updated=1 entry
	// would show the banner again on every reload). The query form still works for an
	// editor that was opened cold and had no entry to go back to.
	let justUpdated = $state(false);
	const showUpdated = $derived(justUpdated ? true : $page.url.searchParams.get('updated') === '1');

	onMount(async () => {
		try {
			if (sessionStorage.getItem('buffy:historyUpdated') === id) justUpdated = true;
			sessionStorage.removeItem('buffy:historyUpdated');
		} catch { /* no storage: no banner */ }
		try {
		const repo = getRepository();
		const [sess, ex] = await Promise.all([repo.getSession(id), repo.listExercises()]);
		s = sess?.deletedAt ? null : sess ?? null;
		byId = new Map(ex.map((e) => [e.id, e]));
		loaded = true;
		// Lazy intensity backfill: the wearable's HR usually reaches Health well
		// after the workout ended, so viewing a session is the natural retry point.
		//
		// Nested, with the OR on its own line, ON PURPOSE. This was
		// `sess && (!sess.intensity || …)`, and the production bundle emits that
		// shape with the grouping parentheses stripped (see exerciseSearch.ts), which
		// turned a missing session into a TypeError here instead of a skipped backfill.
		if (sess) {
			const incomplete = !sess.intensity || !sess.whoop || !sess.calories;
			if (incomplete) {
				const updated = await captureSessionIntensity($state.snapshot(sess));
				// patch the measured fields only — swapping the whole object would discard
				// a note the user typed into the textarea while the backfill was in flight
				if (updated && s) {
					if (updated.startedAt !== s.startedAt || updated.endedAt !== s.endedAt) return;
					s.intensity = updated.intensity;
					s.whoop = updated.whoop;
					s.calories = updated.calories;
				}
			}
		}
		} catch {
			loadError = 'Could not load this workout. Please reopen it from History.';
		} finally { loaded = true; }
	});

	// --- destructive + creative actions, both via the app's own sheet ------------
	let confirmDelete = $state(false);
	let busy = $state(false);
	let sheetError = $state('');

	function del() {
		sheetError = '';
		confirmDelete = true;
	}
	async function doDelete() {
		if (!s || busy) return;
		busy = true;
		try {
			await getRepository().deleteSession(s.id);
			goto('/history');
		} catch (e) {
			sheetError = e instanceof Error ? e.message : 'Could not delete this workout.';
		} finally {
			busy = false;
		}
	}

	// Save a PAST workout as a reusable template. The mapping itself lives in
	// $lib/templateSync (pure + tested) — the same one the finish-workout sheet uses.
	let saveAsTemplate = $state(false);
	let templateName = $state('');
	let savedName = $state('');
	/** Live template names, read when the sheet opens: two templates that read the same
	 *  on the home screen are one too many ("Push copy" saved twice made two of them). */
	let takenNames = $state<string[]>([]);
	/** The template this workout was logged from, if it still exists. */
	let sourceTemplate = $state<Template | undefined>(undefined);
	const nameTaken = $derived(templateNameTaken(templateName, takenNames));

	async function openSaveTemplate() {
		const session = s;
		if (!session) return;
		sheetError = '';
		let names: string[] = [];
		let source: Template | undefined;
		try {
			const repo = getRepository();
			names = (await repo.listTemplates()).map((t) => t.name);
			if (session.sourceTemplateId) source = await repo.getTemplate(session.sourceTemplateId);
		} catch {
			// can't read the list: still let the user name it; the save reports a real failure
		}
		takenNames = names;
		sourceTemplate = source;
		const title = session.title?.trim() || 'New Template';
		// A workout logged FROM a template sits next to that template, so offer the next
		// free "<name> copy"; a quick log keeps its own title unless a template has it.
		if (source) templateName = suggestForkName(source.name, names);
		else if (templateNameTaken(title, names)) templateName = suggestForkName(title, names);
		else templateName = title;
		saveAsTemplate = true;
	}
	function closeSaveTemplate() {
		if (busy) return; // the save is in flight: the sheet stays until it lands
		saveAsTemplate = false;
	}

	/** buildTemplateFromSession() was written for quick-log sessions, which never group,
	 *  so it returns `groups: []`. A workout logged from a template CAN carry superset
	 *  groupIds, and a template whose `groups` doesn't list them loses the round-based
	 *  rest behaviour — so rebuild the groups from the ids that survived the mapping.
	 *  (Only reached when the source template is gone: a live one is forked instead.) */
	function rebuildGroups(t: Template): SupersetGroup[] {
		const ids = [...new Set(t.exercises.map((e) => e.groupId).filter((g): g is string => !!g))];
		return ids.map((id) => {
			const member = t.exercises.find((e) => e.groupId === id);
			return { id, restSec: member?.plannedSets[0]?.targetRestSec ?? 60 };
		});
	}

	async function doSaveAsTemplate() {
		const name = templateName.trim();
		if (!s || !name || busy) return;
		// Enter in the name field reaches here past the disabled button
		if (templateNameTaken(name, takenNames)) return;
		busy = true;
		sheetError = '';
		try {
			const repo = getRepository();
			const exById = new Map((await repo.listExercises()).map((e) => [e.id, e]));
			const session = $state.snapshot(s);
			const source = sourceTemplate ? $state.snapshot(sourceTemplate) : undefined;
			if (source) {
				// The routine still exists: fork it, as the finish sheet's "Save as a new
				// template" does — its rests are the routine's, not the ones taken today
				// (finish() stamps the few seconds after the last tick onto the last set).
				await repo.upsertTemplate(forkTemplateFromSession(source, session, exById, name));
			} else {
				const t = buildTemplateFromSession(session, exById, name);
				await repo.upsertTemplate({ ...t, groups: rebuildGroups(t) });
			}
			saveAsTemplate = false;
			savedName = name;
		} catch (e) {
			sheetError = e instanceof Error ? e.message : 'Could not save the template.';
		} finally {
			busy = false;
		}
	}

	function closeDelete() {
		if (busy) return;
		confirmDelete = false;
	}
</script>

{#snippet logTable(le: LoggedExercise)}
	{@const ex = byId.get(le.exerciseId)}
	{@const tt = ex?.trackingType ?? 'weight_reps'}
	{@const bw = ex?.loadType === 'bodyweight'}
	{@const perSide = ex?.loadType === 'per_side'}
	{@const cardioDist = ex?.cardioMetric === 'distance'}
	{@const hasRpe = le.sets.some((x) => x.completed && x.rpe != null)}
	{@const shown = le.sets.filter((x) => x.completed)}
	{@const names = setNames(shown)}
	<div class="ex-head" style="padding-bottom:4px">
		<Thumb equip={ex?.equipment ?? 'dumbbell'} size="sm" />
		<div class="ex-title">
			<div class="ex-name" style="font-size:calc(var(--dt-base)*15/17)">{ex?.name ?? 'Unavailable exercise'}</div>
			{#if le.setupNote}<span class="setup-note" style="margin-top:4px"><Icon name="cog" size={11} sw={2} />{le.setupNote}</span>{/if}
		</div>
	</div>
	<table class="settable">
		<thead>
			{#if tt === 'cardio'}
				{#if cardioDist}
					<tr><th class="l" style="width:34px">Set</th><th>Time</th><th>Meters</th><th>/500m</th></tr>
				{:else}
					<tr><th class="l" style="width:34px">Set</th><th>Time</th><th>Incline</th><th>Speed</th></tr>
				{/if}
			{:else if tt === 'time_hold'}
				<tr><th class="l" style="width:38px">Set</th><th>Rest</th><th>Hold</th></tr>
			{:else}
				<tr><th class="l" style="width:38px">Set</th><th>Rest</th><th>Reps</th>{#if !bw}<th>kg{#if perSide}<span class="col-x2">&nbsp;×2</span>{/if}</th>{/if}{#if hasRpe}<th>RPE</th>{/if}</tr>
			{/if}
		</thead>
		<tbody>
			{#each shown as set, i (i)}
				<tr>
					<td class="l muted {set.kind === 'warmup' ? 'set-warm' : ''}" aria-label={names[i]?.name}>{names[i]?.mark ?? i + 1}</td>
					{#if tt === 'cardio'}
						{#if cardioDist}
							<td>{mmss(set.timeSec ?? 0)}</td><td>{set.distanceMeters ?? 0}</td><td class="muted">{cardioSplit500Sec(set) != null ? mmss(cardioSplit500Sec(set)!) : '—'}</td>
						{:else}
							<td>{mmss(set.timeSec ?? 0)}</td><td>{set.incline ?? 0}%</td><td>{set.speed ?? 0}</td>
						{/if}
					{:else if tt === 'time_hold'}
						<td class="muted">{set.restTakenSec ? mmss(set.restTakenSec) : '—'}</td><td>{mmss(set.durationSec ?? 0)}</td>
					{:else}
						<td class="muted">{set.restTakenSec ? mmss(set.restTakenSec) : '—'}</td><td>{set.reps ?? ''}</td>{#if !bw}<td>{kg(set.weight)}</td>{/if}{#if hasRpe}<td class="muted">{set.rpe ?? '—'}</td>{/if}
					{/if}
				</tr>
			{/each}
		</tbody>
	</table>
{/snippet}

<div class="screen">
	<TopBar title="Workout" actions={['trash']} onAction={del} />
	<div class="screen-body">
		{#if s}
			<div class="pad" style="padding-bottom:28px">
				{#if showUpdated}<p class="txt-sm" role="status" style="color:var(--accent-ink);margin-bottom:12px">Workout updated.</p>{/if}
				<h1 class="h-app" style="font-size:calc(var(--dt-base)*26/17)">{s.title ?? 'Workout'}</h1>
				<div class="txt-sm mono" style="margin-top:4px;margin-bottom:12px">
					{dayWithYear(s.startedAt)} · {hhmm(s.startedAt)} · {durationLabel(sessionDurationSec(s) ?? 0)}{#if s.gym}{' '}· {s.gym}{/if}
				</div>
				<div class="card card-pad" style="display:flex;justify-content:space-between;margin-bottom:16px">
					<Kpi v={String(sessionSetCount(s))} l="sets" />
					<span style="width:1px;background:var(--line)"></span>
					<Kpi v={volK(sessionVolume(s))} l="volume kg" mono />
					<span style="width:1px;background:var(--line)"></span>
					<Kpi v={elapsedClock(sessionDurationSec(s) ?? 0)} l="duration" mono />
				</div>

				{#if s.intensity || s.whoop || s.calories}
					{@const wi = s.intensity}
					<div class="card card-pad" style="margin-bottom:16px">
						{#if s.calories}
							<div class="row" style="justify-content:space-between;margin-bottom:{s.whoop || wi ? '8px' : '0'}">
								<div style="font-weight:500">~{s.calories.kcal} kcal</div>
								<span class="txt-sm">{s.calories.method === 'whoop' ? 'via Whoop' : s.calories.method === 'hr' ? 'from heart rate' : 'estimated'}</span>
							</div>
						{/if}
						{#if s.whoop}
							<div class="row" style="justify-content:space-between;margin-bottom:{wi ? '8px' : '0'}">
								<div style="font-weight:500">Whoop strain {s.whoop.strain.toFixed(1)}</div>
								<span class="txt-sm mono">avg {s.whoop.avgHr} · max {s.whoop.maxHr} bpm</span>
							</div>
						{/if}
						{#if wi}
						<div class="row" style="justify-content:space-between;margin-bottom:10px">
							<div style="font-weight:500;text-transform:capitalize">Intensity — {wi.band} · {wi.score}</div>
							<span class="txt-sm mono">avg {wi.avgHr} · peak {wi.peakHr} bpm</span>
						</div>
						<!-- time-in-zone bar: z1→z5 left to right, deeper tint = harder -->
						<div style="display:flex;gap:1px;height:8px;border-radius:var(--r-pill);overflow:hidden;background:var(--surface-2)">
							{#each [wi.zones.z1, wi.zones.z2, wi.zones.z3, wi.zones.z4, wi.zones.z5] as frac, zi (zi)}
								{#if frac > 0}
									<span style="width:{frac * 100}%;background:rgb(var(--accent-rgb) / {(15 + zi * 21) / 100})"></span>
								{/if}
							{/each}
						</div>
						<div class="txt-sm" style="margin-top:6px">
							heart rate via Apple Health — % of workout per effort zone
						</div>
						{/if}
					</div>
				{/if}

				{#if s.endedAt}<Button variant="bordered" full style="margin-bottom:20px" onclick={() => goto(`/history/${id}/edit`)}><Icon name="edit" size={17} />Edit workout</Button>{/if}
				<div class="h-sec" style="margin-bottom:10px">Logged exercises</div>
				<div style="display:flex;flex-direction:column;gap:10px">
					{#each s.exercises as le, i (le.exerciseId + ':' + i)}
						<div class="card card-pad">
							{#if le.groupId}
								<span class="chip accent" style="font-size:calc(var(--dt-base)*10.5/17);padding:3px 8px;margin-bottom:8px">
									<Icon name="link" size={11} color="var(--accent-ink)" sw={2.2} />Superset
								</span>
							{/if}
							{@render logTable(le)}
						</div>
					{/each}
				</div>

				<button
					class="card card-pad"
					style="margin-top:12px;display:flex;align-items:center;gap:11px;width:100%;text-align:left"
					onclick={openSaveTemplate}
				>
					<span class="stat-ic"><Icon name="copy" size={16} color="var(--accent-ink)" /></span>
					<div style="flex:1">
						<div style="font-weight:500">Save as a template</div>
						<div class="txt-sm">reuse these exercises, sets and weights</div>
					</div>
					<Icon name="chevR" size={16} color="var(--ink-3)" />
				</button>
				{#if savedName}
					<div class="txt-sm" style="margin-top:8px;padding-inline:4px;color:var(--ink-2)">
						Saved “{savedName}” — it's on your home screen now.
					</div>
				{/if}

				<div class="card card-pad" style="margin-top:12px;display:flex;align-items:flex-start;gap:10px">
					<Icon name="note" size={18} color="var(--ink-3)" />
					<div style="flex:1;min-width:0"><div class="txt-sm" style="margin-bottom:4px">Workout notes</div><p class="txt" style="margin:0;white-space:pre-wrap;overflow-wrap:anywhere">{s.note || 'No notes yet. Add one with Edit workout.'}</p></div>
				</div>
			</div>
		{:else if !loaded}<p class="pad txt" role="status">Loading workout…</p>
		{:else}<div class="pad"><p role="alert">{loadError || 'This workout is no longer available.'}</p><Button variant="bordered" onclick={() => goto('/history')}>Back to History</Button></div>
		{/if}
	</div>

	{#if saveAsTemplate}
		<button class="sheet-backdrop" aria-label="Cancel" onclick={closeSaveTemplate} disabled={busy} out:backdropOut></button>
		<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="tpl-title" tabindex="-1" use:dialogFocus={closeSaveTemplate} use:sheetDrag={closeSaveTemplate} out:sheetOut>
			<div class="sheet-grip" aria-hidden="true"></div>
			<span class="stat-ic" style="width:46px;height:46px;background:var(--accent-tint);margin-bottom:14px"><Icon name="copy" size={22} color="var(--accent-ink)" /></span>
			<div class="h-card" id="tpl-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Save as a template?</div>
			<div class="txt" style="margin-bottom:14px">Turn this workout into a reusable template. Nothing about the workout itself changes.</div>
			<input
				class="inp"
				style="width:100%;height:44px"
				type="text"
				aria-label="Template name"
				placeholder="Template name"
				aria-invalid={nameTaken}
				aria-describedby="tpl-name-hint"
				enterkeyhint="done"
				bind:value={templateName}
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						void doSaveAsTemplate();
					}
				}}
			/>
			<div id="tpl-name-hint" class="txt-sm" aria-live="polite" style="min-height:1.4em;margin:6px 4px 10px;color:var(--warn)">
				{#if nameTaken}You already have a template with this name.{/if}
			</div>
			<div style="display:flex;gap:10px">
				<Button variant="bordered" style="flex:1" onclick={closeSaveTemplate} disabled={busy}>Cancel</Button>
				<Button style="flex:1.3" onclick={doSaveAsTemplate} disabled={busy || !templateName.trim() || nameTaken}>
					{busy ? 'Saving…' : 'Save as template'}
				</Button>
			</div>
			{#if sheetError}
				<div class="txt-sm" style="margin-top:10px;padding-inline:4px;color:var(--warn)">{sheetError}</div>
			{/if}
		</div>
	{/if}

	{#if confirmDelete}
		<button class="sheet-backdrop" aria-label="Cancel" onclick={closeDelete} disabled={busy} out:backdropOut></button>
		<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="del-title" tabindex="-1" use:dialogFocus={closeDelete} use:sheetDrag={closeDelete} out:sheetOut>
			<div class="sheet-grip" aria-hidden="true"></div>
			<span class="stat-ic" style="width:46px;height:46px;background:var(--warn-tint);margin-bottom:14px"><Icon name="trash" size={22} color="var(--warn)" /></span>
			<div class="h-card" id="del-title" style="font-size:calc(var(--dt-base)*19/17);margin-bottom:6px">Delete this workout?</div>
			<div class="txt" style="margin-bottom:16px">
				{s?.title ?? 'This workout'} and every set logged in it are removed from your history. This can't be undone.
			</div>
			<div style="display:flex;gap:10px">
				<Button variant="bordered" style="flex:1" onclick={closeDelete} disabled={busy}>Cancel</Button>
				<Button style="flex:1.3;background:var(--warn);color:#fff" onclick={doDelete} disabled={busy}>{busy ? 'Deleting…' : 'Delete'}</Button>
			</div>
			{#if sheetError}
				<div class="txt-sm" style="margin-top:10px;padding-inline:4px;color:var(--warn)">{sheetError}</div>
			{/if}
		</div>
	{/if}
</div>
