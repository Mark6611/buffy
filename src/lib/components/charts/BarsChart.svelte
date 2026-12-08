<script lang="ts">
	import { niceTicks, showAxisLabel } from '$lib/charts';

	let {
		data,
		w = 358,
		h = 168,
		highlightLast = true,
		yticks = 3,
		fmt = (v: number) => String(v),
		label = 'Bar chart'
	}: {
		data: { l: string; v: number }[];
		w?: number;
		h?: number;
		highlightLast?: boolean;
		yticks?: number;
		/** a gridline value as text, with its unit where the header has none */
		fmt?: (v: number) => string;
		label?: string;
	} = $props();

	const padL = 30,
		padB = 22,
		padT = 10;
	// round gridlines, and the bars scaled to the top one so they line up with them
	const ticks = $derived(niceTicks(Math.max(0, ...data.map((d) => d.v)), yticks));
	const max = $derived(ticks[ticks.length - 1] || 1);
	const innerW = $derived(w - padL);
	const innerH = $derived(h - padB - padT);
	const slot = $derived(innerW / Math.max(1, data.length));
	const barW = $derived(Math.min(slot * 0.62, 26));
</script>

<svg viewBox="0 0 {w} {h}" width="100%" style="display:block" role="img" aria-label={label}>
	{#each ticks as val, i (i)}
		{@const y = padT + innerH - (val / max) * innerH}
		<line x1={padL} y1={y} x2={w} y2={y} stroke="var(--line-soft)" stroke-width="1" />
		<text
			x={padL - 6}
			y={y + 3}
			text-anchor="end"
			font-family="var(--font-mono)"
			font-size="9"
			fill="var(--ink-3)"
			style="font-variant-numeric:tabular-nums">{fmt(val)}</text
		>
	{/each}
	{#each data as d, i (i)}
		{@const bh = (d.v / max) * innerH}
		{@const x = padL + i * slot + (slot - barW) / 2}
		{@const y = padT + innerH - bh}
		{@const hot = highlightLast && i === data.length - 1}
		<rect
			{x}
			{y}
			width={barW}
			height={Math.max(bh, 1)}
			rx="3"
			fill={hot ? 'var(--accent)' : 'var(--accent-tint)'}
			stroke={hot ? 'none' : 'var(--line)'}
			stroke-width="1"
		/>
		{#if showAxisLabel(i, data.length)}
			<!-- held inside the right edge: on a long window the last bar is a sliver at
			     the edge, and a label centred on it ran out of the chart -->
			<text
				x={Math.min(x + barW / 2, w - 14)}
				y={h - 6}
				text-anchor="middle"
				font-family="var(--font-mono)"
				font-size="9"
				fill="var(--ink-3)"
				style="font-variant-numeric:tabular-nums">{d.l}</text
			>
		{/if}
	{/each}
</svg>
