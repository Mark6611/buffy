// Which way a screen change should move, and which taps get a light haptic. Plain
// functions so the layout stays declarative and both rules are unit-tested.

export type NavDirection = 'forward' | 'back';

/**
 * A browser-history step backwards (the back button, the edge swipe, history.back())
 * moves "back"; everything else — links, goto(), a history step forwards — moves
 * "forward". `delta` is SvelteKit's navigation.delta, only present for popstate.
 */
export function navDirection(type: string, delta: number | undefined): NavDirection {
	if (type !== 'popstate') return 'forward';
	return (delta ?? 0) < 0 ? 'back' : 'forward';
}

/**
 * How the incoming screen arrives: a short ease from the side it came from — the
 * right going forward, the left going back — with a fade. With Reduce Motion on the
 * slide goes and a quicker fade stays (a cross-fade is Apple's stated substitute for
 * motion, not "nothing").
 *
 * It is a Web Animation on the stage — the wrapper inside .app that holds whatever the
 * route renders — run after the new page is mounted. The stage, not .app itself: .app
 * is the viewport box, and moving it leaked 24px of horizontal overflow into the
 * document and dragged the floating column's frame along.
 * Two other designs were built first and dropped:
 * - The View Transitions API: while a transition runs, its overlay takes every
 *   pointer event, so a tap or swipe made in the first quarter second on a new screen
 *   was dropped (observed in Chromium: elementFromPoint returned <html> throughout).
 *   The swipe E2E tests, which gesture the moment the URL changes, caught it.
 *   Mid-workout that is the wrong trade. Whether `pointer-events: none` on
 *   ::view-transition would let input through was NOT established — it is also
 *   iOS 18+ only, so this was the simpler way out either way.
 * - A CSS animation on .screen: several routes swap one .screen for another when
 *   their data arrives, and each swap replayed the slide.
 * This way the screen is live from its first frame, nothing replays, and it works
 * down to the iOS 15 floor. No `fill`: no transform outlives the animation, so the
 * container never stays a containing block for the position:fixed sheets inside it.
 */
export function navMotion(
	direction: NavDirection,
	reduceMotion: boolean
): { keyframes: Keyframe[]; options: KeyframeAnimationOptions } {
	if (reduceMotion) {
		return { keyframes: [{ opacity: 0 }, { opacity: 1 }], options: { duration: 160, easing: 'ease-out' } };
	}
	const from = direction === 'back' ? -24 : 24;
	return {
		keyframes: [
			{ opacity: 0, transform: `translateX(${from}px)` },
			{ opacity: 1, transform: 'translateX(0)' }
		],
		options: { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
	};
}

// A screen change that goes UP to a parent without being a history step back — the
// workout's minimize chevron, which opens Home as a new entry — still moves "back":
// the caller marks it just before navigating, and the layout takes the mark once.
let nextIsBack = false;
export function markNextNavBack(): void {
	nextIsBack = true;
}
export function takeNextNavBack(): boolean {
	const was = nextIsBack;
	nextIsBack = false;
	return was;
}

/** No transition between two states of the same screen (query-only changes, tabs). */
export function shouldAnimateNav(fromRoute: string | null | undefined, toRoute: string | null | undefined): boolean {
	if (toRoute == null) return false; // leaving the app
	return fromRoute !== toRoute;
}

// Small state changes that a native control confirms with a tick: a switch, a
// segmented control, the rest timer's ±15 steppers. Logging a set and the end of a
// rest already have their own, stronger haptics in the workout store. The status-
// column timer's +15 / Skip / Undo / Resume / Start / Cancel tick too (its Stop logs
// a set, and has that haptic instead — so it never carries the class), and the Undo that
// follows the banner's Skip.
const LIGHT_HAPTIC = '[role="switch"], .seg > button, .rest-ctrl, .workout-timer-tick, .undo-toast-btn';

export function wantsLightHaptic(target: EventTarget | null): boolean {
	if (!target) return false;
	const el = target as { closest?: (selector: string) => unknown };
	if (typeof el.closest !== 'function') return false;
	return el.closest(LIGHT_HAPTIC) != null;
}
