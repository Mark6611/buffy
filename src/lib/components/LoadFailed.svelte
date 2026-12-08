<script lang="ts">
	// The shared "couldn't read this device's data" state, with a retry. Screens used to
	// treat a failed read as an empty one: History said "0 sessions", Home kept its
	// skeletons for ever, the picker said "Loading exercises…" for ever — a storage
	// error looked like lost data, with no way out. One component so the copy cannot
	// drift between screens.
	import Button from './Button.svelte';

	let { noun, onretry }: { noun: string; onretry: () => void } = $props();
</script>

<div class="load-failed" role="alert">
	<div class="h-card">Couldn’t load your {noun}.</div>
	<p class="txt">Something went wrong reading this device’s storage.</p>
	<Button variant="bordered" onclick={onretry}>Try again</Button>
</div>

<style>
	.load-failed {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
		padding: 48px 20px 24px;
		text-align: center;
	}
</style>
