<script lang="ts">
	import { page } from '$app/stores';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { getRepository } from '$lib/db';
	import { templateDerived } from '$lib/compute';
	import { durationLabel, kg, mmss, equipLabel } from '$lib/format';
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

	function line(te: TemplateExercise): string {
		const ex = byId.get(te.exerciseId);
		if (!ex) return '';
		const n = te.plannedSets.length;
		const p = te.plannedSets[0] ?? {};
		if (ex.trackingType === 'time_hold') return `${n} × ${mmss(p.targetDurationSec ?? 0)} hold`;
		if (ex.trackingType === 'cardio') return 'cardio · log-only';
		// a template can legitimately carry no target weight (the editor no longer invents
		// one) — print the reps alone rather than a bare "· kg"
		const w = kg(p.targetWeight);
		return `${n} × ${p.targetReps}${w ? ` · ${w}kg${ex.loadType === 'per_side' ? ' ×2' : ''}` : ''}`;
	}

	/**
	 * The rest a superset will ACTUALLY time. SupersetGroup.restSec is not read by the
	 * workout store — since supersets started timing rest after EVERY logged set, the
	 * seed comes from each planned set's targetRestSec (falling back to the exercise's
	 * own default). Printing the group's decorative 60s next to "after each round" was
	 * wrong twice over, so show the real numbers and the real cadence instead.
	 */
	function groupRest(members: TemplateExercise[]): string {
		const vals = new Set<number>();
		for (const m of members) {
			const ex = byId.get(m.exerciseId);
			for (const ps of m.plannedSets) {
				const v = ps.targetRestSec ?? ex?.defaultRestSec;
				if (v != null) vals.add(v);
			}
		}
		if (!vals.size) return '';
		const lo = Math.min(...vals);
		const hi = Math.max(...vals);
		return lo === hi ? `rest ${mmss(lo)} after each set` : `rest ${mmss(lo)}–${mmss(hi)} after each set`;
	}

	async function start() {
		await workout.startFromTemplate(id);
		goto('/workout');
	}

	let libraryError = $state('');

	async function del() {
		if (!tpl) return;
		if (!confirm(`Delete "${tpl.name}"? Workouts you already logged from it are kept.`)) return;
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
					<div class="txt-sm" role="alert" style="color:var(--warn);margin-bottom:10px">{libraryError}</div>
				{/if}
				<div class="hero" style="margin-bottom:16px"></div>
				<h1 class="h-app" style="margin-bottom:14px">{tpl.name}</h1>

				<div style="margin-bottom:8px">
					<MetaStat icon="clock">{durationLabel(td.estDurationSec)}</MetaStat>
					<MetaStat icon="body">{td.muscles.join(', ')}</MetaStat>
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
		<Button variant="dark" onclick={start}>
			<Icon name="play" size={15} color="#fff" />Start
		</Button>
		<Button onclick={() => goto(`/template/${id}/progression`)}>
			<Icon name="spark" size={17} color="#fff" />Auto-Progression
		</Button>
	</div>
</div>
