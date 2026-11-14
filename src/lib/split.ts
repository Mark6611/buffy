// "Is the two-pane layout on screen right now?" — for handlers that must do one thing
// when a list sits beside its detail pane (select the item) and another when it does
// not (navigate to it).
//
// The layout itself is pure CSS ("DUO SPLIT" in app.css): a hinged device, 840px or
// wider — the unfolded iPhone Duo in landscape. This is the JavaScript twin of that
// media query and must say the same thing. Ask at the moment of the tap and never
// cache the answer: the Duo resizes the window continuously as it folds.
export const SPLIT_MIN_WIDTH = 840;

export function isSplitLayout(): boolean {
	if (typeof document === 'undefined') return false;
	if (!('foldable' in document.documentElement.dataset)) return false;
	return window.matchMedia(`(min-width: ${SPLIT_MIN_WIDTH}px)`).matches;
}

/** Is this element on screen at all? For a pane whose visibility CSS decides by more
 *  than one rule (the workout's is shown side by side AND in the tabletop pose):
 *  reading its own display cannot disagree with the stylesheet. Ask at tap time. */
export function isShown(el: Element | null | undefined): boolean {
	if (!el) return false;
	return getComputedStyle(el).display !== 'none';
}

/**
 * Keep a flag in step with the split layout, for markup whose MEANING changes with it
 * (a card that selects instead of navigating must say so). Event-driven — the width
 * crossing 840px, or the native shell marking the device as hinged, which lands a
 * moment after first paint — so nothing is cached between events. Returns the
 * teardown; call from onMount.
 */
export function watchSplit(set: (split: boolean) => void): () => void {
	const mq = window.matchMedia(`(min-width: ${SPLIT_MIN_WIDTH}px)`);
	const update = () => set(isSplitLayout());
	mq.addEventListener('change', update);
	const mo = new MutationObserver(update);
	mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-foldable'] });
	update();
	return () => {
		mq.removeEventListener('change', update);
		mo.disconnect();
	};
}
