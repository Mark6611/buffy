<script lang="ts">
	// Root error boundary: SvelteKit renders this for an unknown route, and — with
	// kit.experimental.handleRenderingErrors (svelte.config.js) — when a component throws
	// while rendering, anywhere in the tree. Without it an unexpected throw showed the
	// framework's unstyled fallback — inside the iOS app that reads as a crash, with
	// no navigation and no way home. (The coffee sibling found this first, d494221.)
	// A workout in progress is saved as it goes, so say so: it is the first worry.
	import { page } from '$app/state';
	import { afterNavigate } from '$app/navigation';
	import Button from '$lib/components/Button.svelte';
	import { workout } from '$lib/stores/workout.svelte';

	const notFound = $derived(page.status === 404);

	// After a RENDER error the way out has to be a full reload. SvelteKit's error boundary
	// is never reset by a navigation: "Back to Workouts", an edge-swipe back or any goto
	// changed the URL and left this page on screen — force-quit was the only exit. A 404
	// is an ordinary page and navigates away normally.
	const crashed = page.status !== 404;
	const crashedAt = page.url.href;
	/** Set before reloading: the layout's cold-launch resume must not send the user
	 *  straight back into a workout screen that is what just threw. */
	const SKIP_RESUME = 'buffy:skipAutoResume';
	function markSkipResume() {
		try {
			sessionStorage.setItem(SKIP_RESUME, '1');
		} catch {
			/* the resume is a convenience */
		}
	}
	function reloadHome() {
		markSkipResume();
		location.href = '/';
	}
	afterNavigate(({ to }) => {
		if (!crashed) return;
		if (!to) return;
		if (to.url.href === crashedAt) return;
		// Back (or a goto) to Home from a crashed workout screen: without the flag the
		// fresh launch resumed straight back into the screen that threw
		markSkipResume();
		location.reload();
	});
</script>

<svelte:head>
	<title>{notFound ? 'Not found' : 'Something went wrong'} · Buffy</title>
</svelte:head>

<div class="screen">
	<div class="screen-body">
		<div class="pad error-page">
			<h1 class="h-card">{notFound ? 'That screen isn’t here.' : 'Something went wrong.'}</h1>
			<p class="txt">
				{notFound
					? 'The link may be old, or the screen may have moved.'
					: workout.active
						? 'An unexpected error interrupted the app. Your workouts — including the one in progress — are saved on this device and are not affected.'
						: 'An unexpected error interrupted the app. Your workouts are saved on this device and are not affected.'}
			</p>
			{#if crashed}
				<Button onclick={reloadHome}>Back to Workouts</Button>
			{:else}
				<Button href="/">Back to Workouts</Button>
			{/if}
			{#if page.error?.message && !notFound}
				<!-- for diagnosis, not instruction: quiet, and only on a real error -->
				<p class="mono txt-sm error-detail">{page.error.message}</p>
			{/if}
		</div>
	</div>
</div>

<style>
	.error-page {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 12px;
		padding-top: 64px;
		text-align: center;
	}
	.error-detail {
		margin-top: 20px;
		color: var(--ink-3);
		overflow-wrap: anywhere;
	}
</style>
