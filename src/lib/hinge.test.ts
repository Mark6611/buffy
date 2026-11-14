import { describe, expect, it } from 'vitest';
import { applyHingeState, createHingeTracker, isFoldable, parseHingeState, PARTIAL_SETTLE_MS } from './hinge';

describe('parseHingeState', () => {
	it('passes through every state the native plugin sends', () => {
		for (const s of ['none', 'unknown', 'closed', 'partial', 'open'] as const) {
			expect(parseHingeState(s)).toBe(s);
		}
	});

	it('treats anything else as no hinge', () => {
		for (const v of [undefined, null, '', 'OPEN', 'fullyOpen', 1, {}]) {
			expect(parseHingeState(v)).toBe('none');
		}
	});
});

describe('isFoldable', () => {
	it('is true for any report of a hinge, in any pose', () => {
		for (const s of ['unknown', 'closed', 'partial', 'open'] as const) {
			expect(isFoldable(s)).toBe(true);
		}
		expect(isFoldable('none')).toBe(false);
	});
});

describe('applyHingeState', () => {
	it('never marks a device without a hinge', () => {
		const root = { dataset: {} as DOMStringMap };
		applyHingeState(root, 'none');
		expect('foldable' in root.dataset).toBe(false);
	});

	it('marks a hinged device and stays marked through every pose — no mid-fold flip', () => {
		const root = { dataset: {} as DOMStringMap };
		for (const s of ['closed', 'partial', 'open', 'closed', 'none', 'unknown'] as const) {
			applyHingeState(root, s);
			expect('foldable' in root.dataset).toBe(true);
		}
	});
});

describe('createHingeTracker', () => {
	// a hand-cranked clock: no DOM, no waiting
	function harness() {
		const root = { dataset: {} as DOMStringMap };
		let queued: { fn: () => void; ms: number } | null = null;
		const track = createHingeTracker(root, {
			set: (fn, ms) => {
				queued = { fn, ms };
				return queued;
			},
			clear: (h) => {
				if (queued === h) queued = null;
			}
		});
		const elapse = () => {
			const q = queued;
			queued = null;
			q?.fn();
		};
		return { root, track, elapse, pendingMs: () => queued?.ms ?? null };
	}

	it('publishes open and closed at once', () => {
		const h = harness();
		h.track('closed');
		expect(h.root.dataset.hinge).toBe('closed');
		expect('foldable' in h.root.dataset).toBe(true);
		h.track('open');
		expect(h.root.dataset.hinge).toBe('open');
	});

	it('publishes partial only once the hinge has rested there', () => {
		const h = harness();
		h.track('closed');
		h.track('partial');
		expect(h.root.dataset.hinge).toBe('closed'); // still on the way past
		expect(h.pendingMs()).toBe(PARTIAL_SETTLE_MS);
		h.elapse();
		expect(h.root.dataset.hinge).toBe('partial');
	});

	it('never flashes partial while the phone is simply being opened or closed', () => {
		const h = harness();
		h.track('closed');
		h.track('partial');
		h.track('open'); // passed straight through
		expect(h.pendingMs()).toBeNull();
		h.elapse();
		expect(h.root.dataset.hinge).toBe('open');
	});

	it('ignores a momentary none or unknown, which a scene transition can report', () => {
		const h = harness();
		h.track('open');
		h.track('none');
		h.track('unknown');
		expect(h.root.dataset.hinge).toBe('open');
		// …and they do not cancel a partial that is settling
		h.track('partial');
		h.track('none');
		h.elapse();
		expect(h.root.dataset.hinge).toBe('partial');
	});

	it('sets nothing on a device with no hinge', () => {
		const h = harness();
		h.track('none');
		expect(h.root.dataset.hinge).toBeUndefined();
		expect('foldable' in h.root.dataset).toBe(false);
	});
});
