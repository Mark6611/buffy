/**
 * Reopening the app mid-workout: does this first navigation go straight back into it?
 * Only a cold launch that lands on the home screen. Any other destination was asked for
 * (a WHOOP callback, a widget or notification tap, a shared link) and must not be
 * swallowed; Home carries its own "Workout in progress" bar.
 *
 * The iOS app starts at capacitor://localhost, whose path is EMPTY, not "/" (measured in
 * the simulator, 2026-12-08). Comparing with "/" alone is why this never worked on a
 * phone in any build up to 26, while the browser test passed. Pinned in coldResume.test.ts
 * and, with a browser made to report the path as iOS does, in e2e/finish.spec.ts.
 */
export function landsOnHomeCold(type: string, pathname: string | undefined): boolean {
	if (type !== 'enter') return false;
	return pathname === undefined || pathname === '' || pathname === '/';
}
