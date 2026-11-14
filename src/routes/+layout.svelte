<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import { page } from '$app/stores';
	import '../app.css';
	// Self-hosted fonts — bundled into the app so they load instantly and work
	// offline (no Google Fonts request, which blanks the screen inside a WebView).
	import '@fontsource/space-grotesk/400.css';
	import '@fontsource/space-grotesk/500.css';
	import '@fontsource/space-grotesk/600.css';
	import '@fontsource/space-grotesk/700.css';
	import '@fontsource/jetbrains-mono/400.css';
	import '@fontsource/jetbrains-mono/500.css';
	import '@fontsource/jetbrains-mono/600.css';
	import '@fontsource/jetbrains-mono/700.css';
	import favicon from '$lib/assets/favicon.svg';
	import {
		ensurePersistentStorage,
		setupNativeChrome,
		hideSplash,
		requestNotificationPermission,
		onAppUrlOpen,
		watchHinge,
		haptic,
		isNative
	} from '$lib/native';
	import { createHingeTracker } from '$lib/hinge';
	import { navDirection, navMotion, shouldAnimateNav, wantsLightHaptic } from '$lib/navMotion';
	import { workout } from '$lib/stores/workout.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { recovery } from '$lib/stores/recovery.svelte';
	import { whoop } from '$lib/stores/whoop.svelte';
	import { runCloudSync } from '$lib/cloudSync';

	// Svelte 5 runes: `children` is the page being rendered inside the layout.
	let { children } = $props();

	// The incoming screen eases in from the direction of travel (see $lib/navMotion
	// for the motion and for why it is neither CSS on .screen nor a view transition).
	// afterNavigate runs once the new page is in the DOM and before it paints.
	let stageEl = $state<HTMLDivElement>();
	afterNavigate((navigation) => {
		if (navigation.type === 'enter') return; // first paint: the splash fade owns it
		if (!shouldAnimateNav(navigation.from?.route.id, navigation.to?.route.id)) return;
		if (typeof stageEl?.animate !== 'function') return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const motion = navMotion(navDirection(navigation.type, navigation.delta), reduce);
		stageEl.animate(motion.keyframes, motion.options);
	});

	// Sync on launch and whenever the app returns to the foreground — but not more
	// than once a minute, so rapid app-switching doesn't hammer CloudKit.
	// (runCloudSync itself serializes overlapping passes and records the last
	// successful sync time; this only rate-limits how often we ask.)
	const MIN_SYNC_INTERVAL_MS = 60_000;
	let lastSyncAttemptMs = 0;
	async function maybeCloudSync() {
		if (!isNative) return;
		await settings.load();
		if (!settings.current.cloudSyncEnabled) return;
		const now = Date.now();
		if (now - lastSyncAttemptMs < MIN_SYNC_INTERVAL_MS) return;
		lastSyncAttemptMs = now;
		await runCloudSync();
	}

	onMount(() => {
		hideSplash(); // app has painted — fade the native splash out (no black gap)
		ensurePersistentStorage();
		setupNativeChrome();
		// iPhone Duo: the column fills every display, unfolded too (data-foldable), and the
		// settled pose is published for the tabletop layout (data-hinge) — see $lib/hinge
		void watchHinge(createHingeTracker(document.documentElement));
		requestNotificationPermission();
		// Resume an in-progress workout after an app restart / WebView purge, and
		// drop the user straight back into it.
		//
		// COLD LAUNCH ONLY, and only from the home screen. This onMount runs once per
		// app boot, so it never fired on in-app navigation — but it did fire for every
		// cold entry, including deep links (the buffy:// Whoop callback, a widget or
		// notification tap, a shared /history/<id> URL), silently swallowing the
		// destination. Landing anywhere other than "/" now means the user asked for
		// that screen; home carries a "Workout in progress" bar to get back.
		workout.restore();
		if (workout.active && $page.url.pathname === '/') goto('/workout');

		void maybeCloudSync();
		void recovery.refresh();
		// Whoop OAuth lands back here via the buffy:// scheme (relayed by the
		// Vercel callback page) — on success the badge switches source immediately.
		onAppUrlOpen((url) => {
			if (url.startsWith('buffy://whoop-callback')) {
				void whoop.handleCallback(url).then((ok) => {
					if (ok) void recovery.refresh(true);
				});
			}
		});
		const onVisible = () => {
			if (document.visibilityState === 'visible') {
				void maybeCloudSync();
				void recovery.refresh();
			}
		};
		document.addEventListener('visibilitychange', onVisible);
		// A light tick for switches, segmented controls and the rest steppers — one
		// delegated listener instead of a haptic call at every call site.
		const onTap = (e: MouseEvent) => {
			if (wantsLightHaptic(e.target)) void haptic('light');
		};
		document.addEventListener('click', onTap);
		return () => {
			document.removeEventListener('visibilitychange', onVisible);
			document.removeEventListener('click', onTap);
		};
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

<div class="app">
	<div class="app-stage" bind:this={stageEl}>
		{@render children()}
	</div>
</div>
