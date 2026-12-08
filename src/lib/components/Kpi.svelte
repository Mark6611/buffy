<script lang="ts">
	let { v, l, mono = false }: { v: string; l: string; mono?: boolean } = $props();
</script>

<!-- the table's capped text token, not the open-ended --dt-base: three KPIs share a
     320pt row, and an h:mm:ss duration at an accessibility size ran past the card. Never
     allowed to wrap — "1:23:4" over "5" is worse than tight. -->
<div style="text-align:center;flex:1">
	<div class={mono ? 'num' : ''} style="font-size:calc(var(--dt-table)*22/17);font-weight:700;white-space:nowrap">{v}</div>
	<div class="txt-sm" style="margin-top:2px">{l}</div>
</div>
