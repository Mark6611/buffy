<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { editor } from '$lib/stores/editor.svelte';
	import { mmss, parseMmss } from '$lib/format';
	import Icon from '$lib/components/Icon.svelte';
	import Button from '$lib/components/Button.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import GymPicker from '$lib/components/GymPicker.svelte';
	import { loadKnownGyms } from '$lib/gymList';
	import type { KnownGym } from '$lib/gyms';
	import WarmupSheet from '$lib/components/WarmupSheet.svelte';
	import { setNames } from '$lib/setKind';
	import { holdsRest, planShape, restsMidRound } from '$lib/workoutOrder';
	import type { PlannedSet } from '$lib/types';
	import { kg } from '$lib/format';
	import { tick } from 'svelte';

	const id = $derived($page.params.id ?? '');
	onMount(() => editor.load(id));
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
			const weight = ps.targetWeight != null ? kg(ps.targetWeight) : '';
			const hold = ps.targetDurationSec != null ? mmss(ps.targetDurationSec) : '';
			const detail = weight ? (reps ? `${weight}×${reps}` : `${weight} kg`) : reps ? `${reps} reps` : hold;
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
		const d = editor.draft;
		if (!d) return;
		// Refuse to write an empty draft. Backing out of a saved template remounts this
		// route with id='new', which mints a blank draft — without this guard, Save on
		// that screen creates a junk "New Template" with no exercises.
		if (!d.name.trim() || d.exercises.length === 0) {
			saveError = 'Give the template a name and at least one exercise before saving.';
			return;
		}
		saveError = '';
		try {
			const tid = await editor.save();
			// replaceState: this editor entry is spent once saved. A push would leave
			// /template/new/edit on the stack, so Back from the detail screen would land
			// on a blank "New Template" editor.
			if (tid) goto(`/template/${tid}`, { replaceState: true });
		} catch (e) {
			saveError = e instanceof Error ? e.message : 'Could not save this template. Try again.';
		}
	}

	function removeExercise(i: number) {
		const te = editor.draft?.exercises[i];
		if (!te) return;
		const name = editor.meta[te.exerciseId]?.name ?? 'this exercise';
		if (confirm(`Remove ${name} and its ${te.plannedSets.length} planned sets?`))
			editor.removeExercise(i);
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
		<button class="icon-btn" onclick={() => history.back()} aria-label="Back"><Icon name="back" size={20} /></button>
		<!-- editor.isNew, not id: the custom-exercise detour returns here under the
		     draft's own uuid, which would otherwise flip the title to "Edit Template"
		     for a template that has never been saved. -->
		<div class="topbar-title">{editor.isNew ? 'New Template' : 'Edit Template'}</div>
		<Button size="regular" onclick={save}>Save</Button>
	</div>

	<div class="screen-body">
		{#if draft}
			<div class="pad" style="padding-bottom:var(--actionbar-clear)">
				{#if saveError}
					<div class="txt-sm" role="alert" style="color:var(--warn);margin-bottom:10px">{saveError}</div>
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
						bind:value={() => draft.gym ?? '', (v) => (draft.gym = v)}
					/>
					{#if editor.gymMoved}
						<div class="card" style="margin-top:10px">
							<div class="row" style="justify-content:space-between;gap:12px">
								<div style="min-width:0">
									<div style="font-weight:600">Reset machine and cable weights</div>
									<div class="txt-sm">They were set at {editor.storedGym}. On save they are replaced with what you last lifted at the new gym, or left blank. Turn this off only if it is the same gym under a new name.</div>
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
						<div class="card card-pad" style={te.groupId ? 'border-color:var(--accent)' : ''}>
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
										<tr><th scope="col" class="l" style="width:34px">Set</th><th scope="col">Reps</th>{#if !bw}<th scope="col">kg{#if perSide}<span class="col-x2"> ×2</span>{/if}</th>{/if}<th scope="col">Rest</th></tr>
									{/if}
								</thead>
								<tbody>
									{#each te.plannedSets as ps, s (s)}
										<tr>
											<td class="l muted {ps.kind === 'warmup' ? 'set-warm' : ''}" aria-label={names[s]?.name}>{names[s]?.mark ?? s + 1}</td>
											{#if tt === 'cardio'}
												{#if cardioDist}
													<td><input class="inp" type="text" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target time" value={mmss(ps.targetTimeSec ?? 0)} onchange={(e) => (ps.targetTimeSec = parseMmss(e.currentTarget.value))} /></td>
													<td><input class="inp" type="number" inputmode="numeric" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target meters" value={ps.targetDistanceMeters ?? ''} oninput={(e) => (ps.targetDistanceMeters = numOrUndef(e.currentTarget.value))} /></td>
												{:else}
													<td><input class="inp" type="text" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target time" value={mmss(ps.targetTimeSec ?? 0)} onchange={(e) => (ps.targetTimeSec = parseMmss(e.currentTarget.value))} /></td>
													<td><input class="inp" type="number" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target incline" value={ps.targetIncline ?? ''} oninput={(e) => (ps.targetIncline = numOrUndef(e.currentTarget.value))} /></td>
													<td><input class="inp" type="number" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target speed" value={ps.targetSpeed ?? ''} oninput={(e) => (ps.targetSpeed = numOrUndef(e.currentTarget.value))} /></td>
												{/if}
											{:else if tt === 'time_hold'}
												<td><input class="inp" type="text" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target hold time" value={mmss(ps.targetDurationSec ?? 0)} onchange={(e) => (ps.targetDurationSec = parseMmss(e.currentTarget.value))} /></td>
												{@render restCell(i, s, ps, names[s]?.name ?? `Set ${s + 1}`)}
											{:else}
												<td><input class="inp" type="number" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target reps" value={ps.targetReps ?? ''} oninput={(e) => (ps.targetReps = numOrUndef(e.currentTarget.value))} /></td>
												{#if !bw}<td><input class="inp" type="number" step="0.5" aria-label="{names[s]?.name ?? `Set ${s + 1}`} target weight in kilograms" value={ps.targetWeight ?? ''} oninput={(e) => (ps.targetWeight = numOrUndef(e.currentTarget.value))} /></td>{/if}
												{@render restCell(i, s, ps, names[s]?.name ?? `Set ${s + 1}`)}
											{/if}
										</tr>
									{/each}
								</tbody>
							</table>
							{#if hasMidRound(i)}
								<div class="txt-sm muted" style="margin-top:6px">Straight on to the next exercise — the rest after each round is set further down the superset.</div>
							{/if}
							<div style="display:flex;gap:8px;margin-top:8px">
								<!-- Reorder lives beside the set controls rather than in the row header:
								     three icon buttons up there squeezed the exercise name to a wrap. -->
								<Button size="medium" variant="bordered" iconOnly label="Move {ex?.name} up" disabled={!editor.canMove(i, -1)} onclick={() => editor.moveExercise(i, -1)}><Icon name="arrowU" size={15} /></Button>
								<Button size="medium" variant="bordered" iconOnly label="Move {ex?.name} down" disabled={!editor.canMove(i, 1)} onclick={() => editor.moveExercise(i, 1)}><Icon name="arrowD" size={15} /></Button>
								<Button size="medium" variant="bordered" style="flex:1" onclick={() => editor.addSet(i)}><Icon name="plus" size={15} />Add set</Button>
								<Button size="medium" variant="bordered" style="flex:1" onclick={() => editor.removeSet(i)}><Icon name="minus" size={15} />Remove</Button>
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
</div>
