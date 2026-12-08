<script lang="ts">
	// Which sets of one exercise are warm-ups: a switch per set, in order. Used by the
	// workout screen (logged sets) and the template editor (planned sets) — both pass
	// plain rows and get a toggle back, so this knows nothing about either store.
	// See $lib/setKind for what marking a set changes.
	import Button from '$lib/components/Button.svelte';
	import { backdropOut, dialogFocus, sheetDrag, sheetOut } from '$lib/sheet';

	let {
		exerciseName,
		rows,
		ontoggle,
		onladder,
		ladderNote = '',
		onclose
	}: {
		exerciseName: string;
		/** one per set, in order: its name ("Set 1", "Warm-up 1") and numbers ("80×8") */
		rows: { name: string; detail: string; warmup: boolean }[];
		ontoggle: (index: number, warmup: boolean) => void;
		/** template editor only: build the warm-ups from the first working set */
		onladder?: () => void;
		/** why the ladder could not be built, shown under its button */
		ladderNote?: string;
		onclose: () => void;
	} = $props();

	// Modal ($lib/sheet): focus moves in, Tab stays inside, Escape and a drag on the
	// grabber close it, focus goes back to the button that opened it, and it slides
	// out. The owner's {#if} around this component is what plays the out: transitions.
</script>

<button class="sheet-backdrop" aria-label="Close warm-up sets" onclick={onclose} out:backdropOut></button>
<div class="sheet sheet-scroll" role="dialog" aria-modal="true" aria-labelledby="warmup-sheet-title" tabindex="-1" use:dialogFocus={onclose} use:sheetDrag={onclose} out:sheetOut>
	<div class="sheet-grip" aria-hidden="true"></div>
	<div class="warmup-head">
		<div class="h-card" id="warmup-sheet-title" style="font-size:calc(var(--dt-base)*19/17)">Warm-up sets</div>
		<Button variant="bordered" size="regular" onclick={onclose}>Done</Button>
	</div>
	<div class="txt" style="margin-bottom:14px">
		{exerciseName}. A warm-up set is still logged, but it does not count toward your next target, volume, set count or records.
	</div>

	{#if onladder}
		<Button variant="bordered" full onclick={onladder}>Suggest warm-up sets</Button>
		<p class="txt-sm" style="margin:8px 2px 14px" role={ladderNote ? 'status' : undefined}>
			{ladderNote || 'Adds about 50, 70 and 85 % of your first working set ahead of it, replacing any warm-ups already here.'}
		</p>
	{/if}

	<div class="card">
		{#each rows as row, i (i)}
			{#if i > 0}<div class="divider"></div>{/if}
			<div class="row" style="justify-content:space-between;gap:12px">
				<div style="min-width:0">
					<div style="font-weight:500">{row.name}</div>
					{#if row.detail}<div class="txt-sm mono">{row.detail}</div>{/if}
				</div>
				<button
					class="toggle {row.warmup ? 'on' : ''}"
					type="button"
					role="switch"
					aria-checked={row.warmup}
					aria-label="Row {i + 1}{row.detail ? `, ${row.detail}` : ''}: warm-up"
					onclick={() => ontoggle(i, !row.warmup)}><i></i></button
				>
			</div>
		{/each}
	</div>
</div>

<style>
	.warmup-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
</style>
