// The iPhone Duo's hinge, as ios/App/App/HingePlugin.swift reports it.
//
// Why the layout needs it: unfolded, the Duo's inner display is 951×669pt LANDSCAPE
// with the hinge down the middle (measured on the iOS 27.2 Duo simulator). That
// width is above app.css's 700px fill band, so by width alone the app would float
// its 440pt iPad column in the middle of the Duo — the phone-in-a-window look the
// fill band exists to remove. CSS cannot tell the Duo from an iPad (WebKit on 27.2
// has no viewport-segments or device-posture support), so the native shell tells us,
// and `data-foldable` on <html> switches the fill-band rules on. See app.css.
//
// The switch means "this device has a hinge", not "it is open right now": every Duo
// pose should fill (466, 669, 951pt and the Split View halves), and the hinge status
// changes a beat before or after the window resizes while folding — keying the
// layout to it made the column float at 440pt for a frame mid-fold (seen on the
// simulator). So it is set on the first hinge report and never cleared: a device
// does not lose its hinge, even when a scene transition briefly reports none.

// Must match the strings HingePlugin.name(for:) sends — rename both together, or an
// unrecognised string parses as 'none' and the Duo falls back to the floating column.
export type HingeState = 'none' | 'unknown' | 'closed' | 'partial' | 'open';

const STATES: ReadonlySet<string> = new Set<HingeState>(['none', 'unknown', 'closed', 'partial', 'open']);

/** Anything the bridge hands us that is not a known state counts as "no hinge". */
export function parseHingeState(value: unknown): HingeState {
	return typeof value === 'string' && STATES.has(value) ? (value as HingeState) : 'none';
}

/** Any report of a hinge object at all — open, closed, part-way, or status unknown. */
export function isFoldable(state: HingeState): boolean {
	return state !== 'none';
}

/** Mark <html> once the device turns out to have a hinge. Sticky: 'none' never clears
 *  it. Takes the element so tests need no DOM. */
export function applyHingeState(root: { dataset: DOMStringMap }, state: HingeState): void {
	if (isFoldable(state)) root.dataset.foldable = '';
}

// ── data-hinge: the pose, for the one layout that depends on it ────────────────
//
// data-foldable (above) answers "does this device fold" and drives the fill and the
// side-by-side split by WIDTH alone. The tabletop layout — half-folded and standing
// on a surface, top half for reading, bottom half for touching — cannot be told from
// "open and turned" by width: both are a tall inner display. It needs the hinge
// status itself, published as <html data-hinge="closed|partial|open">.
//
// Every open and every close passes THROUGH 'partial', so it is only published once
// the hinge has rested there: otherwise opening the phone flashes the tabletop
// layout on the way past (the same class of flash that made data-foldable sticky).
// 'closed' and 'open' publish at once. 'none' and 'unknown' change nothing: a scene
// transition briefly reports no hinge on a device that certainly has one.
export const PARTIAL_SETTLE_MS = 700;

type Timers = {
	set: (fn: () => void, ms: number) => unknown;
	clear: (handle: unknown) => void;
};

const realTimers: Timers = {
	set: (fn, ms) => setTimeout(fn, ms),
	clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
};

/** A hinge listener for one <html>: keeps data-foldable and data-hinge in step with
 *  the reports. Takes the element and the timers so tests need no DOM and no waiting. */
export function createHingeTracker(root: { dataset: DOMStringMap }, timers: Timers = realTimers) {
	let pending: unknown = null;
	return (state: HingeState): void => {
		applyHingeState(root, state);
		if (state === 'none') return;
		if (state === 'unknown') return;
		if (pending != null) {
			timers.clear(pending);
			pending = null;
		}
		if (state !== 'partial') {
			root.dataset.hinge = state;
			return;
		}
		pending = timers.set(() => {
			pending = null;
			root.dataset.hinge = 'partial';
		}, PARTIAL_SETTLE_MS);
	};
}

/**
 * Keep a flag in step with "the hinge itself says closed" — folded, for the workout
 * timer in the status column ($lib/workoutTimer): not the open display turned upright,
 * not a Split View half, and nothing before the first hinge report of a cold launch.
 * Follows <html data-hinge> live, as watchSplit does data-foldable. Returns the
 * teardown; call from onMount.
 */
export function watchHingeClosed(set: (closed: boolean) => void): () => void {
	const root = document.documentElement;
	const update = () => set(root.dataset.hinge === 'closed');
	const mo = new MutationObserver(update);
	mo.observe(root, { attributes: true, attributeFilter: ['data-hinge'] });
	update();
	return () => mo.disconnect();
}
