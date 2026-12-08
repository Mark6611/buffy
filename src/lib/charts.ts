// Shared chart palette helpers (ported from the design's charts.jsx).
//
// These values land in SVG fill attributes and inline styles, which the CSS build never
// sees — so nothing here may use color-mix() (iOS 16.2+) or oklch() (iOS 15.4+): the app
// still runs on iOS 15.0. Tints are rgb(var(--accent-rgb) / alpha) over the card.
// HEAT[2] is the sRGB value of the oklch(0.8 0.1 50) the design specified.
export const HEAT = ['var(--surface-2)', 'var(--accent-tint)', 'rgb(242 171 131)', 'var(--accent)'];

/** intensity 0..1 → tangerine shade for the body map. */
export function shade(v: number): string {
	if (v <= 0) return 'var(--surface-2)';
	return `rgb(var(--accent-rgb) / ${Math.round(20 + Math.min(1, v) * 80) / 100})`;
}

/**
 * Should the x-axis label at `i` (of `n`) be drawn? All of them up to 8; past that about
 * six, evenly spaced back from the LAST, which is always kept (it is the current week or
 * the latest entry). "All" on a three-year history is 157 bars: every other label was
 * still 78 labels on top of each other.
 */
export function showAxisLabel(i: number, n: number, target = 6): boolean {
	if (n <= 8) return true;
	const stride = Math.ceil(n / target);
	return (n - 1 - i) % stride === 0;
}

/** Round ("nice") gridline values from 0 up to at least `max`, about `count` steps:
 *  0 / 5 / 10 / 15 rather than the 0 / 4.4 / 8.8 / 13.2 that thirds of the max gave. */
export function niceTicks(max: number, count = 3): number[] {
	if (!(max > 0)) return [0];
	const raw = max / count;
	const mag = 10 ** Math.floor(Math.log10(raw));
	const norm = raw / mag;
	const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
	const steps = Math.ceil(max / step - 1e-9);
	return Array.from({ length: steps + 1 }, (_, i) => Math.round(i * step * 1e6) / 1e6);
}

/** A weekly-volume tick, given in THOUSANDS of kg: 0, 2.5K, 10K — and in plain kg below
 *  1,000 (200, 400), where "0.2K" reads worse than the number. */
export function volumeTick(thousands: number): string {
	if (thousands === 0) return '0';
	if (thousands < 1) return String(Math.round(thousands * 1000));
	return `${Math.round(thousands * 10) / 10}K`;
}
