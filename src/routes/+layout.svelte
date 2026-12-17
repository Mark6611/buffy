<script lang="ts">
	import { onMount } from 'svelte';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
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
	import { navDirection, navMotion, shouldAnimateNav, takeNextNavBack, wantsLightHaptic } from '$lib/navMotion';
	import { workout } from '$lib/stores/workout.svelte';
	import { settings } from '$lib/stores/settings.svelte';
	import { recovery } from '$lib/stores/recovery.svelte';
	import { whoop } from '$lib/stores/whoop.svelte';
	import { runCloudSync } from '$lib/cloudSync';
	import { cancelRestore, entryKey, restoreScroll, saveScroll } from '$lib/scrollMemory';
	import ConfirmSheet from '$lib/components/ConfirmSheet.svelte';
	import StatusRail from '$lib/components/StatusRail.svelte';
	import { watchStatusRail } from '$lib/statusRail.svelte';

	// Svelte 5 runes: `children` is the page being rendered inside the layout.
	let { children } = $props();

	// The incoming screen eases in from the direction of travel (see $lib/navMotion
	// for the motion and for why it is neither CSS on .screen nor a view transition).
	// afterNavigate runs once the new page is in the DOM and before it paints.
	let stageEl = $state<HTMLDivElement>();
	afterNavigate((navigation) => {
		const upward = takeNextNavBack(); // taken on every navigation, animated or not
		if (navigation.type === 'enter') return; // first paint: the splash fade owns it
		if (!shouldAnimateNav(navigation.from?.route.id, navigation.to?.route.id)) return;
		if (typeof stageEl?.animate !== 'function') return;
		const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const motion = navMotion(upward ? 'back' : navDirection(navigation.type, navigation.delta), reduce);
		stageEl.animate(motion.keyframes, motion.options);
	});

	// The cold-launch resume (see onMount below), once the first navigation has finished.
	// Reopening the app mid-workout left you on Home with a "Resume" card on iOS — in
	// every build up to 26: the check below compared the path with "/" and the app's
	// first URL has an empty one. Skipped straight after the error page's "Back to
	// Workouts": if the workout screen is what threw, resuming into it would throw again
	// (+error.svelte).
	let resumeChecked = false;
	afterNavigate((navigation) => {
		if (resumeChecked) return;
		resumeChecked = true;
		if (navigation.type !== 'enter') return;
		let skipResume = false;
		try {
			skipResume = sessionStorage.getItem('buffy:skipAutoResume') === '1';
			sessionStorage.removeItem('buffy:skipAutoResume');
		} catch {
			/* no session storage: resume as usual */
		}
		if (skipResume) return;
		workout.restore(); // no-op once onMount has run it
		if (!workout.active) return;
		// The iOS app starts at capacitor://localhost — an EMPTY path, not "/" (measured in
		// the simulator, 2026-12-08). Comparing against "/" alone is why this never resumed
		// on a phone.
		const path = navigation.to?.url.pathname || '/';
		if (path !== '/') return;
		void goto('/workout');
	});

	// Back returns to where the screen was scrolled ($lib/scrollMemory): leaving a screen
	// remembers its position against its history entry; arriving by a step back puts it
	// back once the list has rendered.
	const scroller = () => stageEl?.querySelector<HTMLElement>('.screen-body') ?? null;
	let currentEntry = '';
	beforeNavigate(() => {
		cancelRestore();
		if (currentEntry) saveScroll(currentEntry, scroller());
	});
	afterNavigate((navigation) => {
		currentEntry = entryKey();
		if (navigation.type === 'popstate') restoreScroll(currentEntry, scroller);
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
		// …and the sections move into the status column when it is on the right ($lib/statusRail)
		const stopRail = watchStatusRail();
		requestNotificationPermission();
		// Resume an in-progress workout after an app restart / WebView purge. Dropping the
		// user straight back into it is the first afterNavigate above — COLD LAUNCH ONLY,
		// and only from the home screen: every cold entry used to resume, including deep
		// links (the buffy:// Whoop callback, a widget or notification tap, a shared
		// /history/<id> URL), silently swallowing the destination. Landing anywhere other
		// than "/" means the user asked for that screen; Home carries a "Workout in
		// progress" bar to get back.
		workout.restore();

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
		// The on-screen keyboard's height, as --kb-inset, for the bottom sheets: WKWebView
		// does not resize the page for the keyboard, so a sheet that opens straight onto
		// its text field (the template editor's "Save as a new template…" name) sat wholly
		// BEHIND the keyboard — seen in the iOS simulator, 2026-12-08. The visual viewport
		// is what the keyboard shrinks (iOS 13+).
		const vv = window.visualViewport;
		const keyboardInset = () => {
			if (!vv) return;
			// When a TAP focuses a field, iOS pans the whole page up to it (offsetTop takes the
			// keyboard's height and the inset comes out 0); when the app focuses one (a sheet
			// that opens on its name field) it does not pan, and the inset carries the sheet.
			const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
			document.documentElement.style.setProperty('--kb-inset', `${Math.round(inset)}px`);
			// a keyboard is up, panned or not (well over 100px: not a rounding)
			document.documentElement.toggleAttribute('data-kb', window.innerHeight - vv.height > 100);
		};
		vv?.addEventListener('resize', keyboardInset);
		vv?.addEventListener('scroll', keyboardInset);
		keyboardInset();
		return () => {
			stopRail();
			document.removeEventListener('visibilitychange', onVisible);
			document.removeEventListener('click', onTap);
			vv?.removeEventListener('resize', keyboardInset);
			vv?.removeEventListener('scroll', keyboardInset);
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
	<!-- outside the stage, so a screen change slides the page and not the rail; after
	     the screen in reading order, as a tab bar is -->
	<StatusRail />
	<!-- after the screen, so it stacks above any sheet the screen has open -->
	<ConfirmSheet />
</div>
