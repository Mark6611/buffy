// Whether the status-column rail is up right now ($lib/statusRail has the rule and
// why). Read by StatusRail, which draws it, and by Home, which drops the header icons
// it replaces — one answer, so the two can never both show or both hide.
import { isNative } from './native';
import { railFits } from './statusRail';

let on = $state(false);

/** What brings up the keyboard (or the picker wheel): not a checkbox, button or slider. */
const FIELD =
	'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"]):not([type="file"]):not([type="color"]), textarea, select, [contenteditable=""], [contenteditable="true"]';

export const statusRail = {
	get on() {
		return on;
	}
};

/**
 * Start following the insets. Two hidden probes (app.css .inset-probe), fixed to the
 * left and right edges, each exactly as wide as its own safe-area inset, so their
 * widths ARE the insets. Brew Log reads its body's padding instead; Buffy's body pays
 * no insets (.screen does, and only where the column fills). Two one-sided boxes, not
 * one padded on both sides, because a ResizeObserver only sees a change of size: the
 * folded Duo turned from one landscape side to the other moves the column across at
 * the same width, and a single box would not change. The env() lives in app.css, not
 * here — verify-duo-layout simulates the insets by rewriting the served CSS.
 */
export function watchStatusRail(): () => void {
	const root = document.documentElement;
	const probe = (side: 'left' | 'right') => {
		const el = document.createElement('div');
		el.className = `inset-probe inset-probe-${side}`;
		el.setAttribute('aria-hidden', 'true');
		document.body.appendChild(el);
		return el;
	};
	const left = probe('left');
	const right = probe('right');
	const update = () => {
		on = railFits({
			native: isNative,
			foldable: 'foldable' in root.dataset,
			left: left.getBoundingClientRect().width,
			right: right.getBoundingClientRect().width
		});
	};
	update();
	const sizes = new ResizeObserver(update);
	sizes.observe(left);
	sizes.observe(right);
	const marks = new MutationObserver(update);
	marks.observe(root, { attributes: true, attributeFilter: ['data-foldable'] });
	// A field in focus means the keyboard is up (or on its way): the rail steps aside,
	// as a tab bar does (app.css :root[data-typing]). Focus, not the visual viewport: on
	// the iPhone Duo simulator the keyboard came up with no visualViewport event at all —
	// iOS moved the web view instead — so [data-kb] never arrived, and the pill rode the
	// page up into the status column, over the clock (seen 2026-12-17).
	const typing = () => {
		const el = document.activeElement;
		const field = el instanceof HTMLElement && el.matches(FIELD);
		root.toggleAttribute('data-typing', field);
		if (field) removed.observe(document.body, { childList: true, subtree: true });
		else removed.disconnect();
	};
	// WebKit sends no focusout when the field in focus is removed (Return in the rest
	// banner's exact time): the mark stayed on and hid the rail and the workout timer
	// until another field was used. So while one has focus, look again as the page changes.
	const removed = new MutationObserver(typing);
	// on blur, focus is on <body> for a moment before it moves on: read it after that
	const blurred = () => requestAnimationFrame(typing);
	document.addEventListener('focusin', typing);
	document.addEventListener('focusout', blurred);
	typing();
	return () => {
		sizes.disconnect();
		marks.disconnect();
		document.removeEventListener('focusin', typing);
		document.removeEventListener('focusout', blurred);
		removed.disconnect();
		root.removeAttribute('data-typing');
		left.remove();
		right.remove();
	};
}
