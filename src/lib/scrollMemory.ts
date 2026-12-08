// Where each screen was scrolled to, so Back returns there.
//
// Every screen scrolls inside its own .screen-body (the document never scrolls — see
// "NATIVE FEEL" in app.css), so SvelteKit's own scroll restoration, which restores the
// WINDOW, never applied: Back from the exercise picker put the workout at its top with
// the exercise you were on five screens down; Back from a workout in History reset
// the list. Positions are kept per history ENTRY (the index SvelteKit stores in
// history.state), so opening a screen anew still starts at the top and only a step
// back restores.

const saved = new Map<string, number>();
const LIMIT = 60;

/** The current history entry: SvelteKit's index for it, else the URL. Read it on
 *  ARRIVAL (afterNavigate): on a step back the browser has already switched
 *  history.state to the destination by the time beforeNavigate runs, so reading it
 *  when leaving filed the screen's position under the wrong entry. */
export function entryKey(): string {
	const state = typeof history !== 'undefined' ? (history.state as Record<string, unknown> | null) : null;
	const index = state?.['sveltekit:history'];
	return typeof index === 'number' ? `#${index}` : location.pathname + location.search;
}

export function saveScroll(key: string, scroller: Element | null | undefined): void {
	if (!scroller) return;
	saved.delete(key);
	saved.set(key, scroller.scrollTop);
	if (saved.size > LIMIT) saved.delete(saved.keys().next().value as string);
}

/** The restore in progress, if any — at most one, and never past the next navigation. */
let cancelActive: (() => void) | null = null;

/** Stop a restore still running (the layout calls this as any navigation begins: a
 *  restore left running scrolled the NEXT screen to the previous one's position). */
export function cancelRestore(): void {
	cancelActive?.();
	cancelActive = null;
}

let skipNext = false;
/** The next step back keeps the screen at its top instead of restoring — for a screen
 *  that has something to show there on return (History's "Workout updated."). */
export function skipNextRestore(): void {
	skipNext = true;
}

/**
 * Put the screen back where it was. The page usually renders its list a frame or two
 * after it mounts (an IndexedDB read), so this keeps trying for a moment until the
 * content is tall enough — and gives up the moment the user touches, clicks, scrolls
 * or types, or navigates on.
 */
export function restoreScroll(key: string, find: () => HTMLElement | null): void {
	cancelRestore();
	if (skipNext) {
		skipNext = false;
		return;
	}
	const top = saved.get(key);
	if (!top) return;
	const startedAt = performance.now();
	let stopped = false;
	const stop = () => {
		stopped = true;
	};
	const events = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;
	for (const type of events) window.addEventListener(type, stop, { capture: true, passive: true });
	const cleanup = () => {
		for (const type of events) window.removeEventListener(type, stop, { capture: true });
		if (cancelActive === stop) cancelActive = null;
	};
	cancelActive = stop;
	// Success counts only once the SAME scroller has held the position for a few
	// frames: several screens swap their .screen-body for a new one as their data
	// arrives (the workout does), and a position set on the first one was lost with it.
	let current: HTMLElement | null = null;
	let held = 0;
	const step = () => {
		if (stopped) return cleanup();
		const el = find();
		if (el) {
			if (el !== current) {
				current = el;
				held = 0;
			}
			if (Math.abs(el.scrollTop - top) >= 2) el.scrollTop = top;
			held = Math.abs(el.scrollTop - top) < 2 ? held + 1 : 0;
			if (held >= 6) return cleanup();
		}
		if (performance.now() - startedAt > 1500) return cleanup();
		requestAnimationFrame(step);
	};
	step();
}
