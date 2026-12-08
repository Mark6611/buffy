// No window.confirm / alert / prompt in app code. In the iOS app they are system alerts
// with "Cancel / OK" buttons (Capacitor's WKUIDelegate) that say nothing about what is
// about to happen, and they block the page while up. Ask with confirmSheet
// ($lib/stores/confirm.svelte) instead: a sheet whose buttons name the action.
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob(['/src/**/*.{ts,svelte}', '!/src/**/*.test.ts'], {
	query: '?raw',
	import: 'default',
	eager: true
}) as Record<string, string>;

/** The code without its comments, so explaining the rule is not breaking it. */
function code(text: string): string {
	// one left-to-right pass, so a comment marker inside another comment ("// see /api/*")
	// is just text — stripping each kind in turn let a "/*" in a line comment eat real code
	return text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|[^:'"`])\/\/.*$/gm, (_m, pre?: string) => pre ?? '');
}

// a bare call or window.x(…) — not a method of something else (confirmSheet.ask, d.confirm)
const NATIVE = /(?:^|[^.\w$])(?:window\.)?(confirm|alert|prompt)\s*\(/;

describe('native dialogs', () => {
	it('found the sources', () => {
		expect(Object.keys(sources).length).toBeGreaterThan(50);
	});
	it('the pattern tells a native dialog from a method of the same name', () => {
		for (const bad of ['if (confirm(msg))', 'window.alert("x")', '  prompt("Name")', '!confirm(`x`)']) expect(NATIVE.test(bad), bad).toBe(true);
		for (const ok of ['confirmSheet.ask({})', 'dialog.confirm()', 'myconfirm(x)', 'onconfirm(x)']) expect(NATIVE.test(ok), ok).toBe(false);
	});
	it('a comment marker inside another comment does not hide the code after it', () => {
		const lines = code('// see /api/*\nconfirm(x)\nconst u = "https://x"; // ok').split('\n');
		expect(lines.some((l) => NATIVE.test(l))).toBe(true);
		expect(lines[2]).toContain('https://x');
	});
	it('app code calls no confirm(), alert() or prompt()', () => {
		const hits: string[] = [];
		for (const [file, text] of Object.entries(sources)) {
			code(text)
				.split('\n')
				.forEach((line, i) => {
					if (NATIVE.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
				});
		}
		expect(hits).toEqual([]);
	});
});
