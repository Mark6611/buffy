<script lang="ts">
	import { page } from '$app/stores';
	import { confirmSheet } from '$lib/stores/confirm.svelte';
	import { goto } from '$app/navigation';
	import { onMount, tick } from 'svelte';
	import { getRepository } from '$lib/db';
	import { templateDerived } from '$lib/compute';
	import { durationLabel, mmss, equipLabel } from '$lib/format';
	import { plannedLine } from '$lib/templateLine';
	import { isWarmup } from '$lib/setKind';
	import { holdsRest, planShape, restsMidRound } from '$lib/workoutOrder';
	import { workout } from '$lib/stores/workout.svelte';
	import { duplicateTemplate } from '$lib/stores/editor.svelte';
	import type { Template, Exercise, TemplateExercise } from '$lib/types';
	import TopBar from '$lib/components/TopBar.svelte';
	import Button from '$lib/components/Button.svelte';
	import Thumb from '$lib/components/Thumb.svelte';
	import EqChip from '$lib/components/EqChip.svelte';
	import MetaStat from '$lib/components/MetaStat.svelte';
	import Icon from '$lib/components/Icon.svelte';

	const id = $derived($page.params.id ?? '');
	let tpl = $state<Template | null>(null);
	let byId = $state<Map<string, Exercise>>(new Map());

	onMount(load);
	async function load() {
		const repo = getRepository();
		const [t, ex] = await Promise.all([repo.getTemplate(id), repo.listExercises()]);
		tpl = t ?? null;
		byId = new Map(ex.map((e) => [e.id, e]));
	}

	const td = $derived(tpl ? templateDerived(tpl, byId) : null);

	type Item = { type: 'single'; te: TemplateExercise } | { type: 'group'; members: TemplateExercise[] };

	const items = $derived.by<Item[]>(() => {
		if (!tpl) return [];
		const out: Item[] = [];
		let i = 0;
		while (i < tpl.exercises.length) {
			const te = tpl.exercises[i];
			if (te.groupId) {
				const gid = te.groupId;
				const members: TemplateExercise[] = [];
				while (i < tpl.exercises.length && tpl.exercises[i].groupId === gid) members.push(tpl.exercises[i++]);
				out.push({ type: 'group', members });
			} else {
				out.push({ type: 'single', te });
				i++;
			}
		}
		return out;
	});

	const line = (te: TemplateExercise): string => plannedLine(te, byId.get(te.exerciseId));

	/**
	 * The rest a superset will ACTUALLY time: after each round, as planned on the round's
	 * last exercise ($lib/workoutOrder). SupersetGroup.restSec is not read by anything —
	 * printing its decorative 60 s was wrong once already. Warm-ups rest on their own.
	 */
	function groupRest(all: TemplateExercise[]): string {
		// the workout skips an exercise the catalog no longer has, so the rounds do too
		const members = all.filter((m) => byId.has(m.exerciseId));
		const shape = planShape(members);
		const holds = (i: number) => holdsRest(byId.get(members[i].exerciseId));
		const vals = new Set<number>();
		members.forEach((m, mi) => {
			const ex = byId.get(m.exerciseId);
			m.plannedSets.forEach((ps, s) => {
				if (isWarmup(ps)) return;
				if (restsMidRound(shape, mi, s, holds)) return;
				const v = ps.targetRestSec ?? ex?.defaultRestSec;
				if (v != null) vals.add(v);
			});
		});
		if (!vals.size) return '';
		const lo = Math.min(...vals);
		const hi = Math.max(...vals);
		if (hi <= 0) return 'no rest between rounds';
		return lo === hi ? `rest ${mmss(lo)} after each round` : `rest ${mmss(lo)}–${mmss(hi)} after each round`;
	}

	// Guarded like Home's Start: the start awaits several reads, so an un-disabled
	// button could start twice. With a workout already running the store refuses to
	// replace it and this button RESUMES it — it used to say Start and quietly open
	// the other workout.
	let starting = $state(false);
	/** A workout from ANOTHER template (or a quick log) is running. */
	const runningElsewhere = $derived(workout.active ? workout.session?.sourceTemplateId !== id : false);
	/** An error raised while the page is scrolled down sits at its top: bring it into view. */
	async function showError(message: string) {
		libraryError = message;
		await tick();
		document.getElementById('template-error')?.scrollIntoView({ block: 'nearest' });
	}
	async function start() {
		if (starting) return;
		if (workout.active) {
			goto('/workout');
			return;
		}
		starting = true;
		libraryError = '';
		try {
			const r = await workout.startFromTemplate(id);
			if (r.ok || r.reason === 'in-progress') {
				goto('/workout');
				return;
			}
			await showError('This template is no longer there — it may have been deleted.');
		} catch {
			await showError('Could not start this workout. Try again.');
		} finally {
			starting = false;
		}
	}

	let libraryError = $state('');

	async function del() {
		if (!tpl) return;
		const which = tpl;
		const ok = await confirmSheet.ask({
			title: `Delete “${which.name}”?`,
			message: 'Workouts you already logged from it are kept.',
			confirm: 'Delete template',
			destructive: true
		});
		if (!ok || tpl !== which) return;
		try {
			await getRepository().deleteTemplate(tpl.id);
			// replaceState so Back can't land on the detail screen of a template that
			// no longer exists (it would render as a blank page under the topbar).
			goto('/', { replaceState: true });
		} catch (e) {
			libraryError = e instanceof Error ? e.message : 'Could not delete this template. Try again.';
		}
	}

	async function duplicate() {
		if (!tpl) return;
		try {
			const copy = duplicateTemplate($state.snapshot(tpl) as Template);
			await getRepository().upsertTemplate(copy);
			// land in the copy's EDITOR, not its detail page — "<name> copy" is a
			// placeholder the user almost always wants to rename straight away
			goto(`/template/${copy.id}/edit`);
		} catch (e) {
			libraryError = e instanceof Error ? e.message : 'Could not duplicate this template. Try again.';
		}
	}
</script>

{#snippet exRow(te: TemplateExercise, bare = false)}
	{@const ex = byId.get(te.exerciseId)}
	<div class={bare ? '' : 'card card-pad'} style="display:flex;gap:12px;align-items:center">
		<Thumb equip={ex?.equipment ?? 'dumbbell'} />
		<div style="flex:1;min-width:0">
			<div class="ex-name">{ex?.name}</div>
			<div class="num" style="font-size:calc(var(--dt-base)*13/17);color:var(--ink-2);margin-top:4px">{line(te)}</div>
			{#if te.setupNote ?? ex?.setupNote}
				<span class="setup-note" style="margin-top:6px">
					<Icon name="cog" size={12} sw={2} />{te.setupNote ?? ex?.setupNote}
				</span>
			{/if}
		</div>
	</div>
{/snippet}

<div class="screen">
	<TopBar
		title="Template"
		actions={['edit', 'trash']}
		onAction={(a) => (a === 'trash' ? del() : goto(`/template/${id}/edit`))}
	/>
	<div class="screen-body">
		{#if tpl && td}
			<div class="pad">
				{#if libraryError}
					<div class="txt-sm" role="alert" id="template-error" style="color:var(--warn);margin-bottom:10px">{libraryError}</div>
				{/if}
				<div class="hero" style="margin-bottom:16px"></div>
				<h1 class="h-app" style="margin-bottom:14px">{tpl.name}</h1>
				{#if runningElsewhere}
					<!-- the button below says "Resume" (all the room there is): say which workout -->
					<div class="txt-sm" role="status" style="margin:-6px 0 14px;color:var(--accent-ink)">
						{workout.session?.title ?? 'Another workout'} is in progress — Resume goes back to it. Finish or discard it to start {tpl.name}.
					</div>
				{/if}

				<div style="margin-bottom:8px">
					<MetaStat icon="clock">{durationLabel(td.estDurationSec)}</MetaStat>
					<MetaStat icon="body">{td.muscles.join(', ')}</MetaStat>
					{#if tpl.gym}<MetaStat icon="pin">{tpl.gym}</MetaStat>{/if}
				</div>

				<div style="display:flex;gap:7px;flex-wrap:wrap;margin:6px 0 22px">
					{#each td.equipment as e (e)}<EqChip equip={e} />{/each}
				</div>

				<div class="h-sec" style="margin-bottom:12px">Exercises · {tpl.exercises.length}</div>

				<div style="display:flex;flex-direction:column;gap:10px">
					{#each items as item, i (item.type === 'single' ? item.te.exerciseId + ':' + i : item.members[0].exerciseId + ':' + i)}
						{#if item.type === 'single'}
							{@render exRow(item.te)}
						{:else}
							{@const rest = groupRest(item.members)}
							<div class="superset">
								<span class="superset-tag"><Icon name="link" size={12} color="#fff" sw={2.2} />Superset</span>
								{#each item.members as m, mi (m.exerciseId + ':' + mi)}
									<div class="ss-member">{@render exRow(m, true)}</div>
								{/each}
								{#if rest}
									<div class="ss-rest">
										<Icon name="timer" size={13} color="var(--accent)" />{rest}
									</div>
								{/if}
							</div>
						{/if}
					{/each}
				</div>

				<Button variant="bordered" full style="margin-top:14px" onclick={duplicate}>
					<Icon name="copy" size={17} />Duplicate template
				</Button>
				<div class="actionbar-clear"></div>
			</div>
		{/if}
	</div>

	<!-- the 1.1 : 1.3 split lives in .actionbar-pair (app.css), content-aware -->
	<div class="actionbar actionbar-pair">
		<!-- "Resume", not "Resume workout": the pair shares one line and neither half can
		     shrink below its label — the longer one pushed Auto-Progression off a 375–390pt
		     screen. The full meaning is in the accessible name. -->
		<Button variant="dark" onclick={start} disabled={starting} label={workout.active ? 'Resume the workout in progress' : undefined}>
			<Icon name="play" size={15} color="#fff" />{workout.active ? 'Resume' : 'Start'}
		</Button>
		<!-- shortened while "Resume" sits beside it: the pair cannot shrink below its labels,
		     and at larger text sizes the long one ran off a 375pt screen -->
		<Button onclick={() => goto(`/template/${id}/progression`)} label={workout.active ? 'Auto-Progression' : undefined}>
			<Icon name="spark" size={17} color="#fff" />{workout.active ? 'Progression' : 'Auto-Progression'}
		</Button>
	</div>
</div>
