// The app still launches on iOS 15.0 (IPHONEOS_DEPLOYMENT_TARGET), and WebKit there
// lacks things newer code reaches for without thinking. Each of these shipped and broke
// something on 15.0–15.3 before this gate existed: Array.at (Remove set, the body-weight
// card, Trends), structuredClone (Edit / Duplicate template, every workout-editor save),
// crypto.randomUUID (New template), and hand-written color-mix() (iOS 16.2: the style is
// silently dropped). Use a[a.length - 1], $lib/clone, $lib/id, rgb(var(--x-rgb) / a).
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob(['/src/**/*.{ts,svelte,css}', '!/src/**/*.test.ts'], {
	query: '?raw',
	import: 'default',
	eager: true
}) as Record<string, string>;

/** The code without its comments, so explaining a rule is not breaking it. */
function code(text: string): string {
	// one left-to-right pass, so a comment marker inside another comment ("// see /api/*")
	// is just text — stripping each kind in turn let a "/*" in a line comment eat real code
	return text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|[^:'"`])\/\/.*$/gm, (_m, pre?: string) => pre ?? '');
}

const RULES: { name: string; pattern: RegExp; allow?: (file: string, line: string) => boolean }[] = [
	{ name: 'Array.prototype.at (iOS 15.4)', pattern: /\.at\(/ },
	{ name: 'findLast / findLastIndex (iOS 15.4)', pattern: /\.findLast(Index)?\(/ },
	{ name: 'structuredClone (iOS 15.4)', pattern: /\bstructuredClone\(/ },
	{
		name: 'crypto.randomUUID (iOS 15.4) — use $lib/id',
		pattern: /randomUUID\(/,
		allow: (file) => file.endsWith('/src/lib/id.ts')
	},
	{ name: 'color-mix() (iOS 16.2)', pattern: /color-mix\(/ }
];

describe('the iOS 15.0 floor', () => {
	it('found the sources', () => {
		expect(Object.keys(sources).length).toBeGreaterThan(50);
	});
	for (const rule of RULES) {
		it(`app code uses no ${rule.name}`, () => {
			const hits: string[] = [];
			for (const [file, text] of Object.entries(sources)) {
				code(text)
					.split('\n')
					.forEach((line, i) => {
						if (!rule.pattern.test(line)) return;
						if (rule.allow?.(file, line)) return;
						hits.push(`${file}:${i + 1}  ${line.trim().slice(0, 100)}`);
					});
			}
			expect(hits).toEqual([]);
		});
	}
});
