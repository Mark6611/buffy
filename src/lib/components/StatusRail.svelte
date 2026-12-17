<script lang="ts">
	import { page } from '$app/state';
	import Icon from './Icon.svelte';
	import { statusRail } from '$lib/statusRail.svelte';
	import { RAIL_ICON, railSection, railShownOn, type RailSection } from '$lib/statusRail';
	import { markNextNavBack } from '$lib/navMotion';

	// The app's sections in the iPhone Duo's status column, the way Teams (and the
	// sibling Brew Log) use it: a glass pill of icon buttons under the clock and
	// camera, low in the column where the right thumb rests ($lib/statusRail has when
	// and why). Mounted OUTSIDE .app-stage, so a screen change slides the page and not
	// the rail; fixed to the viewport, it pays its own insets (app.css .status-rail).
	// Above the action bar, under every sheet. Icon only — the label is the link's
	// accessible name — and the section you are in is tinted and carries aria-current;
	// tapping it on a detail screen goes back to the section's top, as a tab bar does.

	const ITEMS: { key: RailSection; label: string; href: string }[] = [
		{ key: 'workouts', label: 'Workouts', href: '/' },
		{ key: 'trends', label: 'Trends', href: '/trends' },
		{ key: 'history', label: 'History', href: '/history' },
		{ key: 'settings', label: 'Settings', href: '/settings' }
	];

	const shown = $derived(statusRail.on && railShownOn(page.url.pathname) && !page.error);
	const current = $derived(railSection(page.url.pathname));

	// The action bar (template detail, progression) stops at the column while the
	// rail is up, so the pill never sits on its glass (app.css :root[data-rail-on]).
	$effect(() => {
		const root = document.documentElement;
		root.toggleAttribute('data-rail-on', shown);
		return () => root.removeAttribute('data-rail-on');
	});

	function tapped(key: RailSection) {
		// up to Home slides in from the left, as the workout's Minimize and History's
		// Home button do (a tap on Home itself changes nothing)
		if (key !== 'workouts') return;
		// a plain string: SvelteKit types it as the app's routes, but the iOS app's first
		// URL really has an empty path (+layout.svelte)
		const path: string = page.url.pathname;
		if (path !== '/') {
			if (path !== '') markNextNavBack();
		}
	}
</script>

{#if shown}
	<nav class="status-rail" aria-label="Sections">
		<div class="status-rail-pill glass glass-md">
			{#each ITEMS as item (item.key)}
				<a
					class="status-rail-link"
					href={item.href}
					aria-label={item.label}
					aria-current={current === item.key ? 'page' : undefined}
					onclick={() => tapped(item.key)}
				>
					<Icon name={RAIL_ICON[item.key]} size={22} />
				</a>
			{/each}
		</div>
	</nav>
{/if}
