// A canary for the compiler that turns .svelte and .svelte.ts files into JavaScript.
//
// esrap 2.2.10, the printer inside Svelte's compiler, dropped the parentheses of a mixed
// `||` / `&&` expression once Svelte had rewritten anything in it: `(a || b) && c` went out
// as `a || b && c`, which means `a || (b && c)`. It shipped four bugs, one of them an
// exercise search that did nothing. Nothing else in this suite can see it: svelte-check
// reads the source, and a plain .ts file is never printed by esrap.
//
// These compile the real shapes and RUN the result, for every combination of values, so a
// later update of Svelte or esrap that brings the fault back fails here and not on a phone.
//
// The version is held at 2.2.11 (package-lock.json). With svelte 5.56.1, 2.2.12 and later
// print TypeScript's optional marker into the JavaScript (`function f(e, ms?)`), and the app
// does not build: the last test here. Svelte 5.63 with esrap 2.4.2 gets both right.
import { describe, expect, it } from 'vitest';
import { compile, compileModule } from 'svelte/compiler';

type Fn = (a: boolean, b: boolean, c: boolean) => boolean;

const SHAPES: { name: string; src: string; want: Fn }[] = [
	{ name: '(a || b) && c', src: '(a.v || b.v) && c.v', want: (a, b, c) => (a || b) && c },
	{ name: 'c && (a || b)', src: 'c.v && (a.v || b.v)', want: (a, b, c) => c && (a || b) },
	{ name: '(a === true || b === true) && c === true', src: '(a.v === true || b.v === true) && c.v === true', want: (a, b, c) => (a || b) && c },
	{ name: 'c && (a != null || b != null)', src: 'c.v && (a.n != null || b.n != null)', want: (a, b, c) => c && (a || b) },
	{ name: '!(a || b) && c', src: '!(a.v || b.v) && c.v', want: (a, b, c) => !(a || b) && c },
	{ name: '(a ?? b) || c', src: '((a.n ?? b.n) != null || c.v)', want: (a, b, c) => a || b || c }
];

/** The compiled text of the one expression marked `PICK`, as JavaScript that can run. */
function picked(code: string): string {
	const at = code.indexOf('PICK(');
	if (at < 0) throw new Error(`no PICK in:\n${code}`);
	let depth = 0;
	for (let i = at + 4; i < code.length; i++) {
		if (code[i] === '(') depth++;
		else if (code[i] === ')') {
			depth--;
			if (depth === 0) return code.slice(at + 5, i);
		}
	}
	throw new Error('unbalanced PICK');
}

/** Run it with every combination of three values; `$` stands in for Svelte's runtime. */
function table(expr: string): boolean[] {
	const $ = {
		get: (x: unknown) => x,
		strict_equals: (x: unknown, y: unknown, equal = true) => (x === y) === equal,
		equals: (x: unknown, y: unknown, equal = true) => (x == y) === equal
	};
	const run = new Function('$', 'a', 'b', 'c', `return (${expr});`);
	const out: boolean[] = [];
	for (const [a, b, c] of combos) out.push(!!run($, cell(a), cell(b), cell(c)));
	return out;
}
const combos = [false, true].flatMap((a) => [false, true].flatMap((b) => [false, true].map((c) => [a, b, c] as const)));
const cell = (v: boolean) => ({ v, n: v ? 1 : null });

describe('Svelte keeps the parentheses of a mixed || / && expression', () => {
	for (const dev of [false, true]) {
		for (const s of SHAPES) {
			const want = combos.map(([a, b, c]) => s.want(a, b, c));
			it(`.svelte.ts, ${dev ? 'dev' : 'production'}: ${s.name}`, () => {
				const src = `let a = $state({ v: false, n: null }); let b = $state({ v: false, n: null }); let c = $state({ v: false, n: null });\nexport const go = () => { a = { v: true, n: 1 }; b = a; c = a; };\nexport const out = () => PICK(${s.src});`;
				const { js } = compileModule(src, { filename: 'canary.svelte.js', dev, generate: 'client' });
				expect(table(picked(js.code))).toEqual(want);
			});
			it(`.svelte, ${dev ? 'dev' : 'production'}: ${s.name}`, () => {
				const src = `<script>let a = $state({ v: false, n: null }); let b = $state({ v: false, n: null }); let c = $state({ v: false, n: null });\nfunction go() { a = { v: true, n: 1 }; b = a; c = a; }\nconst out = $derived(PICK(${s.src}));</script><button onclick={go}>{out}</button>`;
				const { js } = compile(src, { filename: 'Canary.svelte', dev, generate: 'client' });
				expect(table(picked(js.code))).toEqual(want);
			});
		}
	}
});

describe('no TypeScript is left in what Svelte prints', () => {
	it('an optional parameter, property or argument', () => {
		const src = `<script lang="ts">
let { a }: { a?: number } = $props();
function late(e: number, ms?: number): number { return ms ?? e; }
class Box { private n?: number; put(v?: number): void { this.n = v; } }
const twice = (q?: number) => q! * 2;
</script>{late(1)}{twice(a)}{new Box()}`;
		const { js } = compile(src, { filename: 'Canary.svelte', dev: false, generate: 'client' });
		const body = js.code.replace(/^import .*$/gm, '').replace(/export default /g, '');
		expect(() => new Function(body)).not.toThrow();
	});
});
