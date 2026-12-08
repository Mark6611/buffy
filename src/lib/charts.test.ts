import { describe, it, expect } from 'vitest';
import { HEAT, niceTicks, shade, showAxisLabel, volumeTick } from './charts';

const shown = (n: number) => Array.from({ length: n }, (_, i) => i).filter((i) => showAxisLabel(i, n));

describe('showAxisLabel — x-axis labels on long windows', () => {
	it('draws every label on a short chart', () => {
		expect(shown(4)).toEqual([0, 1, 2, 3]);
		expect(shown(8)).toHaveLength(8);
	});

	it('thins a three-year "All" chart to about six labels, always keeping the last', () => {
		const n = 157;
		const picked = shown(n);
		expect(picked[picked.length - 1]).toBe(n - 1);
		expect(picked.length).toBeGreaterThanOrEqual(5);
		expect(picked.length).toBeLessThanOrEqual(7);
		// evenly spaced: every gap is the same stride
		const gaps = picked.slice(1).map((v, i) => v - picked[i]);
		expect(new Set(gaps).size).toBe(1);
		expect(gaps[0]).toBe(Math.ceil(n / 6));
	});

	it('keeps the last label at every length past the cut-off', () => {
		for (let n = 9; n <= 60; n++) {
			const picked = shown(n);
			expect(picked[picked.length - 1]).toBe(n - 1);
			expect(picked.length).toBeLessThanOrEqual(7);
		}
	});
});

describe('niceTicks — round gridline values', () => {
	it('steps in 1 / 2 / 2.5 / 5 × a power of ten, from 0 up past the max', () => {
		expect(niceTicks(13.2)).toEqual([0, 5, 10, 15]);
		expect(niceTicks(9)).toEqual([0, 5, 10]);
		expect(niceTicks(30)).toEqual([0, 10, 20, 30]);
		expect(niceTicks(7, 3)).toEqual([0, 2.5, 5, 7.5]);
	});

	it('gives weeks under 1,000 kg (values under 1, in thousands) real ticks', () => {
		const t = niceTicks(0.6);
		expect(t[0]).toBe(0);
		expect(t[t.length - 1]).toBeGreaterThanOrEqual(0.6);
		expect(t.length).toBeGreaterThan(2);
		// no floating-point dust like 0.30000000000000004
		for (const v of t) expect(String(v).length).toBeLessThanOrEqual(4);
	});

	it('has a single 0 tick when there is nothing to scale', () => {
		expect(niceTicks(0)).toEqual([0]);
		expect(niceTicks(Number.NaN)).toEqual([0]);
	});
});

describe('volumeTick — weekly-volume axis labels', () => {
	it('says K for thousands of kg and plain kg below 1,000', () => {
		expect(volumeTick(0)).toBe('0');
		expect(volumeTick(0.5)).toBe('500');
		expect(volumeTick(0.25)).toBe('250');
		expect(volumeTick(1)).toBe('1K');
		expect(volumeTick(2.5)).toBe('2.5K');
		expect(volumeTick(15)).toBe('15K');
	});
});

describe('chart colours stay inside the iOS 15.0 floor', () => {
	it('uses no color-mix() or oklch() in values that land in SVG attributes', () => {
		for (const c of [...HEAT, shade(0), shade(0.3), shade(1), shade(2)]) {
			expect(c).not.toMatch(/color-mix|oklch/);
		}
	});

	it('shades from a faint tint to the full accent, clamped at 1', () => {
		expect(shade(0)).toBe('var(--surface-2)');
		expect(shade(0.5)).toBe('rgb(var(--accent-rgb) / 0.6)');
		expect(shade(1)).toBe('rgb(var(--accent-rgb) / 1)');
		expect(shade(5)).toBe('rgb(var(--accent-rgb) / 1)');
	});
});
