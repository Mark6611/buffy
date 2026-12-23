// What App Review would send back or Apple's API would refuse about the LISTING, worked
// out from data asc-preflight.mjs has already fetched — kept apart from it so the rules
// can be tested without calling App Store Connect (listing-checks.test.mjs).

/** The two screenshot sizes Buffy's listing uses (scripts/asc-screenshots.mjs DEVICES). */
export const REQUIRED_SETS = ['APP_IPHONE_65', 'APP_IPAD_PRO_3GEN_129'];

/** Age-rating attributes whose null is a real answer, not a missing one. */
export const OPTIONAL_AGE_FIELDS = new Set([
	'kidsAgeBand', // null = not in the Kids category
	'gracRatingClassificationNumber', // Korea GRAC number, only for rated games
	'developerAgeRatingInfoUrl' // optional link
]);

/**
 * Names of the unanswered questions in an ageRatingDeclaration's `attributes`. Apple adds
 * questions over time and an existing app gets each new one as `null`; nothing says so
 * until adding the version to a review submission answers 409 ("You must provide a value
 * for the attribute 'socialMedia'", 1.5 on 2026-11-15). A `<parent>AgeRestricted`
 * follow-up needs an answer only when its parent is not false. Ported from Chawan.
 * @param {Record<string, unknown> | null | undefined} attrs
 * @returns {string[]}
 */
export function unansweredAgeRating(attrs) {
	if (!attrs) return [];
	return Object.entries(attrs)
		.filter(([key, value]) => {
			if (value !== null) return false;
			if (OPTIONAL_AGE_FIELDS.has(key)) return false;
			const parent = key.match(/^(.+)AgeRestricted$/)?.[1];
			if (parent && attrs[parent] === false) return false;
			return true;
		})
		.map(([key]) => key);
}

/**
 * Release notes and screenshots of the version about to be submitted.
 * @typedef {{ type: string, shots: { state?: string, checksum?: string }[] }} ShotSet
 * @typedef {{ locale: string, whatsNew?: string | null, sets: ShotSet[] }} Localization
 * @param {{ target: string, localizations: Localization[], live?: Localization[] }} input
 *   `live` is the version on sale: App Store Connect copies its pictures into a new one.
 * @returns {{ blockers: string[], warnings: string[], ok: string[] }}
 */
export function listingFindings({ target, localizations, live = [] }) {
	const blockers = [];
	const warnings = [];
	const ok = [];
	if (!localizations.length) blockers.push(`v${target}: no localization found — nothing to show in the store`);
	for (const loc of localizations) {
		const name = `v${target} ${loc.locale}`;
		if (!loc.whatsNew?.trim()) blockers.push(`${name}: release notes are empty`);
		else ok.push(`${name}: release notes are in (${loc.whatsNew.trim().length} characters)`);
		const before = live.find((l) => l.locale === loc.locale);
		for (const type of REQUIRED_SETS) {
			const shots = loc.sets.find((s) => s.type === type)?.shots ?? [];
			const unfinished = shots.filter((s) => s.state !== 'COMPLETE').length;
			if (!shots.length) blockers.push(`${name} ${type}: no screenshots`);
			else if (unfinished) blockers.push(`${name} ${type}: ${unfinished} of ${shots.length} screenshots are not COMPLETE`);
			else {
				const old = new Set((before?.sets.find((s) => s.type === type)?.shots ?? []).map((s) => s.checksum));
				const carried = shots.filter((s) => s.checksum && old.has(s.checksum)).length;
				if (carried)
					warnings.push(
						`${name} ${type}: ${carried} of ${shots.length} screenshots are the ones on sale now, copied forward — ` +
							'replace them if those screens changed (scripts/gen-shots.mjs, then asc-screenshots.mjs <versionLocalizationId> --replace)'
					);
				else ok.push(`${name} ${type}: ${shots.length} new screenshots COMPLETE`);
			}
		}
	}
	return { blockers, warnings, ok };
}
