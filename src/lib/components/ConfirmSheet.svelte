<script lang="ts">
	// The app's one "are you sure?" sheet ($lib/stores/confirm.svelte — read its header).
	// Same shape as the editors' "Discard changes?" sheets: the way out on the left, the
	// action — named, never "OK" — on the right, red when it removes something.
	import { afterNavigate } from '$app/navigation';
	import Button from './Button.svelte';
	import { confirmSheet } from '$lib/stores/confirm.svelte';
	import { backdropOut, dialogFocus, sheetDrag, sheetOut } from '$lib/sheet';

	const ask = $derived(confirmSheet.current);
	const no = () => confirmSheet.answer(false);
	// a question about the screen that was left is no longer one
	afterNavigate(() => {
		if (confirmSheet.current) no();
	});
</script>

{#if ask}
	<button class="sheet-backdrop" aria-label={ask.cancel ?? 'Cancel'} onclick={no} out:backdropOut></button>
	<div
		class="sheet"
		role="alertdialog"
		aria-modal="true"
		aria-labelledby="confirm-title"
		aria-describedby={ask.message ? 'confirm-copy' : undefined}
		tabindex="-1"
		use:dialogFocus={no}
		use:sheetDrag={no}
		out:sheetOut
	>
		<div class="sheet-grip" aria-hidden="true"></div>
		<h2 class="h-card" id="confirm-title">{ask.title}</h2>
		{#if ask.message}<p class="txt confirm-copy" id="confirm-copy">{ask.message}</p>{/if}
		<div class="confirm-actions">
			<Button variant="bordered" onclick={no}>{ask.cancel ?? 'Cancel'}</Button>
			<Button variant={ask.destructive ? 'destructive' : 'prominent'} onclick={() => confirmSheet.answer(true)}>{ask.confirm}</Button>
		</div>
	</div>
{/if}

<style>
	/* Above the page's own sheets (app.css: backdrop 49, sheet 50): Settings asks
	   "Remove this gym?" over its Edit-gym sheet, which must dim and go inert under it. */
	.sheet-backdrop {
		z-index: 51;
	}
	.sheet {
		z-index: 52;
	}
	.confirm-copy {
		margin: 10px 0 0;
	}
	.confirm-actions {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
		margin-top: 20px;
	}
	.confirm-actions :global(.btn) {
		flex: 1;
	}
</style>
