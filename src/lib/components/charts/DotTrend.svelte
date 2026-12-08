<script lang="ts">
	import { showAxisLabel } from '$lib/charts';

	let {
		data,
		w = 358,
		h = 70,
		label = 'Trend chart'
	}: { data: number[]; w?: number; h?: number; label?: string } = $props();

	// padT leaves room for the label ABOVE the highest dot. At 8 it only fitted while the
	// range was a few reps: the dot rises toward padT as the range grows (min and max are
	// padded by one), so a 40→50 kg trend cut the top of its peak label and a wide range
	// (seconds, metres) lost it entirely.
	const padL = 26,
		padR = 8,
		padT = 18,
		padB = 18;
	const min = $derived(Math.min(...data) - 1);
	const max = $derived(Math.max(...data) + 1);
	const innerW = $derived(w - padL - padR);
	const innerH = $derived(h - padT - padB);
	const x = (i: number) => padL + (i / Math.max(1, data.length - 1)) * innerW;
	const y = (v: number) => padT + innerH - ((v - min) / (max - min || 1)) * innerH;
</script>

<svg viewBox="0 0 {w} {h}" width="100%" style="display:block" role="img" aria-label={label}>
	{#each data as v, i (i)}
		<circle cx={x(i)} cy={y(v)} r="4" fill="var(--accent-tint)" stroke="var(--accent)" stroke-width="1.5" />
		<!-- the last dot sits 8 units from the right edge: a centred "102.5" ran past it,
		     so the newest value — the one that matters most — ends at its dot instead -->
		{@const last = data.length > 1 && i === data.length - 1}
		<!-- every value up to 8 dots; on a long window ("All") about six, always the newest -->
		{#if showAxisLabel(i, data.length)}
			<text x={last ? x(i) + 4 : x(i)} y={y(v) - 8} text-anchor={last ? 'end' : 'middle'} font-family="var(--font-mono)" font-size="8.5" fill="var(--ink-2)"
				>{v}</text
			>
		{/if}
	{/each}
</svg>
