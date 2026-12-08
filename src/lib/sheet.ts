// Bottom sheets: how they leave, how the grabber drags them down, and where focus goes.
//
// Every sheet in the app is the same three pieces (app.css "Bottom sheet"):
//   {#if open}
//     <button class="sheet-backdrop" … out:backdropOut></button>
//     <div class="sheet" role="dialog" … use:dialogFocus={close} use:sheetDrag={close} out:sheetOut>
//       <div class="sheet-grip" aria-hidden="true"></div>
//
// ENTRY is a CSS animation on .sheet / .sheet-backdrop (app.css): it plays on mount
// with no script, works down to iOS 15 (no @starting-style), and the reduced-motion
// block swaps it for a fade. EXIT has to be a Svelte transition — CSS cannot animate an
// element that is being removed — and Svelte runs transitions as Web Animations, which
// a CSS media query cannot reach, so the reduced-motion branch lives here (as in
// navMotion). Before this, every sheet appeared and vanished in a single frame.
import { cubicIn } from 'svelte/easing';
import type { TransitionConfig } from 'svelte/transition';

function reduceMotion(): boolean {
	return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The sheet slides back down — from wherever a drag on its grabber left it. */
export function sheetOut(node: Element): TransitionConfig {
	if (reduceMotion()) return { duration: 140, css: (t) => `opacity:${t};pointer-events:none` };
	const from = Number((node as HTMLElement).dataset.dragOffset ?? 0) || 0;
	return {
		duration: 220,
		easing: cubicIn,
		css: (_t, u) => `transform:translateY(calc(${from}px + ${u} * (100% - ${from}px)));pointer-events:none`
	};
}

/** The dimming fades out with it. No pointer events while it does: a tap meant for the
 *  screen underneath must not land on a backdrop that is already on its way out. */
export function backdropOut(_node: Element): TransitionConfig {
	return { duration: reduceMotion() ? 140 : 200, css: (t) => `opacity:${t};pointer-events:none` };
}

/**
 * Drag the sheet down by its grabber to dismiss it, like any iOS sheet (the grabber was
 * drawn on every sheet, but nothing answered a drag). Past 90pt, or a quick flick, it
 * calls `close`; otherwise — or when `close` declines, e.g. while the sheet is busy —
 * it springs back. Pass no function to make a sheet undraggable.
 */
export function sheetDrag(node: HTMLElement, onclose?: () => void) {
	let close = onclose;
	const grip = node.querySelector<HTMLElement>('.sheet-grip');
	if (!grip) return {};
	let startY = 0;
	let startT = 0;
	let dy = 0;
	let dragging = false;

	function settle() {
		node.style.transition = 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)';
		node.style.transform = '';
		delete node.dataset.dragOffset;
		setTimeout(() => (node.style.transition = ''), 240);
	}
	function down(e: PointerEvent) {
		if (!close || e.button !== 0) return;
		dragging = true;
		startY = e.clientY;
		startT = e.timeStamp;
		dy = 0;
		node.style.transition = 'none';
		grip!.setPointerCapture(e.pointerId);
	}
	function move(e: PointerEvent) {
		if (!dragging) return;
		dy = Math.max(0, e.clientY - startY);
		node.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
	}
	function up(e: PointerEvent) {
		if (!dragging) return;
		dragging = false;
		const speed = dy / Math.max(1, e.timeStamp - startT); // px per ms
		if (dy > 90 || (dy > 24 && speed > 0.6)) {
			node.dataset.dragOffset = String(dy);
			close?.();
			// Svelte marks an outgoing element inert; if it is not, the sheet stayed
			setTimeout(() => {
				if (node.isConnected && !node.inert) settle();
			}, 0);
		} else if (dy > 0) {
			settle();
		} else {
			node.style.transition = '';
		}
	}
	grip.addEventListener('pointerdown', down);
	grip.addEventListener('pointermove', move);
	grip.addEventListener('pointerup', up);
	grip.addEventListener('pointercancel', up);
	return {
		update(next?: () => void) {
			close = next;
		},
		destroy() {
			grip.removeEventListener('pointerdown', down);
			grip.removeEventListener('pointermove', move);
			grip.removeEventListener('pointerup', up);
			grip.removeEventListener('pointercancel', up);
		}
	};
}

/**
 * A modal sheet's focus: it takes focus when it opens, Tab stays inside it, Escape
 * closes it (when `close` is given), and focus goes back to whatever opened it when it
 * closes — several sheets left a VoiceOver or keyboard user stranded at the top of the
 * page.
 */
export function dialogFocus(node: HTMLElement, onclose?: () => void) {
	let close = onclose;
	const previous = document.activeElement as HTMLElement | null;
	node.focus();
	function keydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && close) {
			event.preventDefault();
			close();
			return;
		}
		if (event.key !== 'Tab') return;
		const controls = [...node.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea, select, [tabindex="0"]')];
		if (controls.length === 0) return;
		const first = controls[0];
		const last = controls[controls.length - 1];
		if (event.shiftKey) {
			if (document.activeElement === first || document.activeElement === node) {
				event.preventDefault();
				last.focus();
			}
		} else if (document.activeElement === last || document.activeElement === node) {
			event.preventDefault();
			first.focus();
		}
	}
	node.addEventListener('keydown', keydown);
	return {
		update(next?: () => void) {
			close = next;
		},
		destroy() {
			node.removeEventListener('keydown', keydown);
			// Give focus back only if it is still ours to give: inside this sheet, or
			// dropped to <body> when it went. A sheet that finishes leaving after another
			// dialog has opened (Back with the warm-up sheet up raises "Discard changes?"),
			// or after its caller has focused something on purpose (the workout editor's new
			// row), must not pull focus back to its old opener.
			const active = document.activeElement;
			const ours = !active || active === document.body || node.contains(active);
			if (ours && previous?.isConnected) previous.focus();
		}
	};
}
