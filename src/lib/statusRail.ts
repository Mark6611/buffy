// The iPhone Duo's status column as a home for the app's sections — ported from the
// sibling Brew Log app (its 1.10 build 30), which took it from Teams on the user's Duo.
//
// On the Duo the system's status column (clock, battery, camera) runs down the RIGHT
// edge: 84pt on both displays (measured; see scripts/verify-duo-layout.mjs). .screen
// pads it out, so under the status items it was 84pt of empty paper on every screen.
// StatusRail puts a glass pill of section buttons there, low in the column where the
// right thumb rests; Home drops the header icons it replaces.
//
// When the rail shows is decided from the insets, not from the hinge: the native
// HingePlugin's first report lands after first paint, so waiting for it would draw
// Home with its icons and then pull them away. A right inset this wide with NOTHING
// on the left is the status column: iPhone landscape (which Buffy allows, unlike
// Brew Log) insets both sides — the notch side and its mirror, 59–62pt each — and
// the Duo's status area moved to the top leaves the right at 0. `foldable` stands in
// for `native` where the shell is faked (verify-duo-layout, e2e).
//
// Plain .ts on purpose: a mixed ||/&& in a .svelte or .svelte.ts file ships with its
// parentheses stripped (CLAUDE.md, "Svelte gotchas").
import type { IconName } from './icons';

export type RailSection = 'workouts' | 'trends' | 'history' | 'settings';

/** Narrower than this and it is not the status column (measured: 84pt). */
export const RAIL_MIN_INSET = 60;

export function railFits(o: { native: boolean; foldable: boolean; left: number; right: number }): boolean {
	return (o.native || o.foldable) && o.right >= RAIL_MIN_INSET && o.left < 1;
}

/** One glyph per section, shared with Home's header icons so the two never drift
 *  apart (Brew Log's SectionIcon does the same job). */
export const RAIL_ICON: Record<RailSection, IconName> = {
	workouts: 'dumbbell',
	trends: 'chart',
	history: 'cal',
	settings: 'cog'
};

/** `/trends/` and `/trends` are the same screen. The iOS app's first URL is
 *  capacitor://localhost with an EMPTY path (+layout.svelte): that is Home. */
function norm(path: string): string {
	if (path === '') return '/';
	return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

/** Tasks with their own way out (Finish, Save, Cancel) — like a tab bar, the rail
 *  steps aside for them. The live workout above all: its set table runs to the right
 *  edge, and a tap beside a weight field must never leave the workout mid-set (it
 *  has Minimize and Finish). */
const NO_RAIL = [
	/^\/workout$/,
	/^\/quick$/,
	/^\/picker$/,
	/^\/exercise\/new$/,
	/^\/template\/[^/]+\/edit$/,
	/^\/history\/[^/]+\/edit$/,
	/^\/whoop(\/|$)/
];

export function railShownOn(pathname: string): boolean {
	const p = norm(pathname);
	return !NO_RAIL.some((re) => re.test(p));
}

/** The section a screen belongs to, for the rail's "you are here". Backup & restore
 *  lives in Trends' URL space and Trends' empty state links to it too, but its home
 *  is Settings (its row there is how it is normally reached), so it is marked
 *  Settings from either; Privacy is opened from Settings. A screen of no section (a
 *  future /exercise/<id>) marks nothing. */
export function railSection(pathname: string): RailSection | null {
	const p = norm(pathname);
	if (p === '/trends/backup' || p === '/settings' || p === '/privacy') return 'settings';
	if (p === '/' || p.startsWith('/template/')) return 'workouts';
	if (p === '/trends' || p.startsWith('/trends/')) return 'trends';
	if (p === '/history' || p.startsWith('/history/')) return 'history';
	return null;
}
