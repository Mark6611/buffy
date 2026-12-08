// Free-text matching for the exercise picker. The picker is used MID-WORKOUT with
// one thumb, so the only thing that matters is that the first thing you type finds
// the row. People don't type catalog names: they type "pulldown" for "Pull Down",
// "pullups" for "Pull-ups", "biceps" for a curl, "incline press" for "Incline Bench
// Press" — and they search by muscle and equipment at least as often as by name.
//
// Deliberately no fuzzy / edit-distance matching and no index: this runs on every
// keystroke over the whole catalog, and a confidently wrong near-hit costs a user
// mid-set more than a miss does. Everything here is prefix/substring on normalized
// text, which is cheap and predictable.
import type { Exercise } from '$lib/types';
import { equipLabel } from '$lib/format';

/** Lowercase and collapse every run of non-alphanumerics to a single space, so
 *  "Pull-ups", "PULL UPS" and "pull  ups" all become the same token stream.
 *
 *  Letters and digits of ANY script, not just a–z: the old `[^a-z0-9]` turned a Thai
 *  query into '' — which matches everything, so typing Thai showed the whole catalog —
 *  and never flagged two Thai names as the same. Combining marks (\p{M}) are kept as
 *  part of their word: Thai vowel and tone marks are marks, not letters, and dropping
 *  them split "ดัมเบล" into two "words". NFC first so the same text typed two ways
 *  (é as one code point or e + accent) compares equal. */
export function normalizeName(s: string): string {
	return s
		.normalize('NFC')
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
		.trim();
}

/**
 * The readable part of a custom exercise's id ("incline-press" → id
 * "incline-press-1a2b"). ASCII only — ids travel to iCloud as record names — and
 * unchanged for plain Latin names, so an id minted before is minted the same way now.
 * Accents are dropped rather than the whole letter ("Développé" → "developpe"), and a
 * name with no Latin letters at all (Thai) gets "custom" instead of an empty slug, which
 * made its id a bare "-1a2b".
 */
export function exerciseSlug(name: string): string {
	const slug = name
		.normalize('NFD')
		.replace(/\p{M}+/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
	return slug === '' ? 'custom' : slug;
}

/** Crude singular: drop one trailing "s" on tokens long enough for it to be a plural.
 *  Handles curls/curl, lats/lat, biceps/bicep. The length guard keeps "abs" intact.
 *  Irregular plurals (calf/calves) are NOT handled — a real stemmer isn't worth the
 *  weight here, and both spellings of the seeded names are already searchable. */
function stem(t: string): string {
	return t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t;
}

/** Everything about an exercise that a person might type to find it. */
function haystack(ex: Exercise): string {
	return normalizeName([ex.name, ex.equipment, ...ex.primaryMuscles, ...ex.secondaryMuscles].join(' '));
}

/**
 * Does `query` find `ex`? Every whitespace-separated word in the query must match
 * something — as a prefix of one of the exercise's words ("inc" → "Incline"), or as a
 * substring of the whole thing with spaces removed ("pulldown" → "Pull Down"). The
 * words may match in any order, so "press incline" works as well as "incline press".
 * An empty query matches everything.
 */
export function matchesExercise(ex: Exercise, query: string): boolean {
	const q = normalizeName(query);
	if (!q) return true;
	const hay = haystack(ex);
	const words = hay.split(' ').map(stem);
	const compact = hay.replace(/ /g, '');
	return q.split(' ').every((t) => {
		const s = stem(t);
		return words.some((w) => w.startsWith(s)) || compact.includes(s);
	});
}

/**
 * The picker's whole "which rows to show" step: equipment chip, then free text,
 * then a case-insensitive name sort.
 *
 * Lives in this plain module ON PURPOSE, written as statements rather than one
 * boolean. It used to be `(filter === 'All' || equipLabel(e.equipment) === filter)
 * && matchesExercise(e, q)` inside the picker's $derived, and the production
 * bundle emitted that with the grouping parentheses stripped — `All || (equip &&
 * matches)` — so under the default "All" chip every row passed and typing did
 * nothing.
 *
 * Where the drop happens (verified 2026-08-11, svelte 5.56.1 / vite 8.0.16 /
 * rolldown 1.0.3): NOT Svelte's compiler — `compile()` on this exact source
 * preserves the parens in dev and prod — and NOT the minifier, since a
 * `--minify false` bundle already lacks them. It is Rolldown's handling of
 * vite-plugin-svelte's output: in that same unminified bundle, identical shapes
 * in plain .ts modules (sessionIntensity.ts) kept their parens verbatim, while
 * every .svelte / .svelte.ts site lost them (this one, whoop.svelte.ts, the
 * history detail page; editor.svelte.ts and the home page hit it earlier).
 *
 * So: mixed `||` / `&&` logic does not belong in a .svelte or .svelte.ts file.
 * Put it in a plain module, or write it as statements. Unit tests pin this
 * function's behaviour; e2e/picker.spec.ts pins it against the production
 * bundle, the only place the bug can actually appear.
 *
 * The sort belongs here too: listExercises() returns IndexedDB key order (UTF-16
 * code units), where every capitalised name sorts above every lowercase one, so a
 * custom "front squat" would sink below the entire seeded catalog.
 */
export function filterCatalog(all: Exercise[], filter: string, query: string): Exercise[] {
	const rows = all.filter((e) => {
		if (filter !== 'All' && equipLabel(e.equipment) !== filter) return false;
		return matchesExercise(e, query);
	});
	return rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** Do two exercise names refer to the same thing as far as a human is concerned?
 *  Used to warn (not block) when a custom exercise duplicates one already in the
 *  catalog — "Pull-Ups" and "pull ups" are indistinguishable in a picker row. */
export function sameExerciseName(a: string, b: string): boolean {
	const na = normalizeName(a);
	return na !== '' && na === normalizeName(b);
}
