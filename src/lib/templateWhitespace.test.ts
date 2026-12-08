// Svelte 5 drops the whitespace at the START and END of every block's content ({#if},
// {:else}, {#each}, {#key}, {#await}) and of an element's content, so
//   kg{#if streak} · 🔥 3-day streak{/if}      renders  "kg· 🔥 3-day streak"
//   a<b> c</b>                                renders  "ac"
// (a space in the PARENT, before the block, is kept). It shipped that way in eight
// places — the workout's "1 set· target 10 reps", Home's "kg· 🔥", every History row
// with a gym, the edit screen's "restored.This device’s…" — before the iOS simulator
// pass of 2026-12-08 caught it. Write the space as an expression, which is kept:
//   {#if x}{' '}· {y}{/if}
// This walks the parsed markup (the compiler's own AST, not a regex) and fails on a
// dropped space that would glue two pieces of inline text together.
import { describe, expect, it } from 'vitest';
import { parse } from 'svelte/compiler';

const sources = import.meta.glob(['/src/**/*.svelte'], {
	query: '?raw',
	import: 'default',
	eager: true
}) as Record<string, string>;

// Elements whose content runs inline with the text around them. A block element (div,
// p, li…) starts its own line, so a space dropped at its edge glues nothing.
const INLINE = new Set([
	'a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'dfn', 'em', 'i', 'kbd', 'label',
	'mark', 'output', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var'
]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;

// What renders in place, in order: comments render nothing, and {@const}/{@debug}/snippet
// definitions are hoisted out of the flow (a snippet's body is checked on its own).
const HOISTED = new Set(['Comment', 'ConstTag', 'DeclarationTag', 'DebugTag', 'SnippetBlock']);
const visible = (nodes: Node[]) => nodes.filter((n) => !HOISTED.has(n.type));
// What Svelte trims: ASCII whitespace only. A no-break space (&nbsp;) is kept — and is
// the other correct way to write a glued separator.
const WS_START = /^[ \t\r\n]/;
const WS_END = /[ \t\r\n]$/;

const BLOCK = new Set(['IfBlock', 'EachBlock', 'KeyBlock', 'AwaitBlock']);
/** The rendered branches of a block, each a list of flow nodes. */
function branches(n: Node): Node[][] {
	switch (n.type) {
		case 'IfBlock':
			return [n.consequent?.nodes ?? [], n.alternate?.nodes ?? []];
		case 'EachBlock':
			return [n.body?.nodes ?? [], n.fallback?.nodes ?? []];
		case 'KeyBlock':
			return [n.fragment?.nodes ?? []];
		case 'AwaitBlock':
			return [n.pending?.nodes ?? [], n.then?.nodes ?? [], n.catch?.nodes ?? []];
	}
	return [];
}

/** Renders something inline at its very start / end (no whitespace there). A block
 *  counts when any of its branches does; components are not judged (their markup is
 *  elsewhere, and in this app they sit in flex rows where spaces do not show). */
function startsInline(n: Node | undefined): boolean {
	if (!n) return false;
	if (n.type === 'Text') return n.data.length > 0 && !WS_START.test(n.data);
	if (n.type === 'ExpressionTag' || n.type === 'HtmlTag' || n.type === 'RenderTag') return true;
	if (BLOCK.has(n.type)) return branches(n).some((b) => startsInline(visible(b)[0]));
	return n.type === 'RegularElement' && INLINE.has(n.name);
}
function endsInline(n: Node | undefined): boolean {
	if (!n) return false;
	if (n.type === 'Text') return n.data.length > 0 && !WS_END.test(n.data);
	if (n.type === 'ExpressionTag' || n.type === 'HtmlTag' || n.type === 'RenderTag') return true;
	if (BLOCK.has(n.type)) return branches(n).some((b) => endsInline(visible(b).at(-1)));
	return n.type === 'RegularElement' && INLINE.has(n.name);
}

/** The fragment starts with whitespace that will be dropped, before real content. */
function dropsLeading(nodes: Node[]): boolean {
	const [first, ...rest] = visible(nodes);
	if (first?.type !== 'Text' || !WS_START.test(first.data)) return false;
	return /\S/.test(first.data) || startsInline(rest[0]);
}
/** The fragment ends with whitespace that will be dropped, after real content. */
function dropsTrailing(nodes: Node[]): boolean {
	const v = visible(nodes);
	const last = v[v.length - 1];
	if (last?.type !== 'Text' || !WS_END.test(last.data)) return false;
	return /\S/.test(last.data) || endsInline(v[v.length - 2]);
}

/** The flow nodes with the Text at either end that Svelte drops whole (ASCII whitespace
 *  only — a lone &nbsp; is kept) left out: what an each item is, edges trimmed. */
function core(nodes: Node[]): Node[] {
	const v = visible(nodes);
	const blank = (n: Node) => n.type === 'Text' && !/[^ \t\r\n]/.test(n.data);
	let a = 0;
	let b = v.length;
	while (a < b && blank(v[a])) a++;
	while (b > a && blank(v[b - 1])) b--;
	return v.slice(a, b);
}
/** The edge character of a string an expression is sure to produce, 'x' for any other
 *  value. {' '}, {', '}, {more ? ', ' : ''} and {`${v}, `} are written to keep a space. */
function exprEdge(e: Node, end: boolean): string {
	const pick = (str: string) => (str ? str[end ? str.length - 1 : 0] : '');
	if (e?.type === 'Literal' && typeof e.value === 'string') return pick(e.value);
	if (e?.type === 'TemplateLiteral') {
		const q = e.quasis[end ? e.quasis.length - 1 : 0]?.value?.cooked ?? '';
		return q ? pick(q) : 'x';
	}
	if (e?.type === 'ConditionalExpression') {
		// glued only if every branch that shows something shows a word there
		const chs = [exprEdge(e.consequent, end), exprEdge(e.alternate, end)].filter((c) => c !== '');
		return chs.length > 0 && chs.every((c) => /\S/.test(c)) ? 'x' : ' ';
	}
	return 'x';
}
/** The character an item shows at its start or end once Svelte has trimmed it: '' when
 *  it can't be told (an element — the app's element loops sit in flex rows, where
 *  spacing is the layout's job), 'x' for a value. A block counts when any branch shows
 *  a word there. */
function edgeChar(n: Node | undefined, end: boolean): string {
	if (!n) return '';
	if (n.type === 'Text') {
		const t: string = n.data.replace(end ? /[ \t\r\n]+$/ : /^[ \t\r\n]+/, '');
		return t ? t[end ? t.length - 1 : 0] : '';
	}
	if (n.type === 'ExpressionTag') return exprEdge(n.expression, end);
	if (n.type === 'HtmlTag') return 'x';
	if (BLOCK.has(n.type)) {
		for (const b of branches(n)) {
			const c = core(b);
			if (wordy(edgeChar(end ? c[c.length - 1] : c[0], end))) return 'x';
		}
	}
	return '';
}
/** May render nothing: an {#if} with no {:else}, an {#each} with no {:else}. */
const optional = (n: Node) => (n.type === 'IfBlock' && !n.alternate) || (n.type === 'EachBlock' && !n.fallback);
/** An item's edge character, looking past blocks that may render nothing — then the
 *  item starts (or ends) with what follows them. */
function itemEdge(c: Node[], end: boolean): string {
	const order = end ? [...c].reverse() : c;
	for (const n of order) {
		const ch = edgeChar(n, end);
		if (wordy(ch) || !optional(n)) return ch;
	}
	return '';
}
/** A visible character, not a separator — \s counts the kept &nbsp; as a space too. */
const wordy = (ch: string) => ch !== '' && /\S/.test(ch);

function lineOf(src: string, at: number): number {
	return src.slice(0, at).split('\n').length;
}

function scan(src: string): number[] {
	const hits: number[] = [];
	const root = parse(src, { modern: true });

	/** A block/element fragment that sits between `prev` and `next` in the rendered flow. */
	function edges(nodes: Node[] | undefined, prev: Node, next: Node, at: number) {
		if (!nodes) return;
		if (endsInline(prev) && dropsLeading(nodes)) hits.push(lineOf(src, at));
		if (startsInline(next) && dropsTrailing(nodes)) hits.push(lineOf(src, at));
	}

	/** `outPrev`/`outNext`: what renders just before/after this fragment one level up — a
	 *  block's or an inline element's first child glues to the text BEFORE the block. */
	function walk(nodes: Node[], outPrev?: Node, outNext?: Node) {
		const v = visible(nodes);
		v.forEach((n, i) => checkNode(n, i > 0 ? v[i - 1] : outPrev, i < v.length - 1 ? v[i + 1] : outNext));
		for (const n of nodes) if (n.type === 'SnippetBlock') walk(n.body?.nodes ?? []);
	}

	function checkNode(n: Node, prev: Node, next: Node) {
		switch (n.type) {
			case 'IfBlock': {
				edges(n.consequent?.nodes, prev, next, n.start);
				walk(n.consequent?.nodes ?? [], prev, next);
				const alt = n.alternate?.nodes ?? [];
				const only = visible(alt);
				// {:else if} is an IfBlock alone in the alternate, standing where the outer one does
				if (only.length === 1 && only[0].type === 'IfBlock' && only[0].elseif) checkNode(only[0], prev, next);
				else {
					edges(alt, prev, next, n.start);
					walk(alt, prev, next);
				}
				break;
			}
			case 'EachBlock': {
				const body = n.body?.nodes ?? [];
				// items abut each other as well as the neighbours
				edges(body, prev, next, n.start);
				const items = visible(body);
				if (dropsLeading(body) && endsInline(items[items.length - 1])) hits.push(lineOf(src, n.start));
				if (dropsTrailing(body) && startsInline(items[0])) hits.push(lineOf(src, n.start));
				// the multi-line form Prettier writes — "\n\t{v},\n" — trims at both edges, so
				// neither check above sees a word meeting a word: "a,b,c,"
				const first = items[0];
				const last = items[items.length - 1];
				const trimmed = (first?.type === 'Text' && WS_START.test(first.data)) || (last?.type === 'Text' && WS_END.test(last.data));
				const c = core(body);
				if (trimmed && wordy(itemEdge(c, false)) && wordy(itemEdge(c, true))) hits.push(lineOf(src, n.start));
				walk(body, prev, next);
				// …and a block at an item's edge against the NEXT item — a separator in a block,
				// "{v}{#if more}, {/if}", glues to it ("a,b"). Blocks only: an element at the
				// edge is a flex-row chip, exempt as above.
				const lastN = c[c.length - 1];
				if (lastN && BLOCK.has(lastN.type)) checkNode(lastN, c[c.length - 2], c[0]);
				if (c[0] && c[0] !== lastN && BLOCK.has(c[0].type)) checkNode(c[0], lastN, c[1]);
				walk(n.fallback?.nodes ?? [], prev, next);
				break;
			}
			case 'KeyBlock':
			case 'AwaitBlock':
				for (const part of branches(n)) {
					edges(part, prev, next, n.start);
					walk(part, prev, next);
				}
				break;
			case 'RegularElement':
				if (INLINE.has(n.name)) {
					edges(n.fragment?.nodes, prev, next, n.start);
					walk(n.fragment?.nodes ?? [], prev, next);
				} else walk(n.fragment?.nodes ?? []); // a block element starts a fresh line
				break;
			default:
				if (n.fragment?.nodes) walk(n.fragment.nodes); // components, svelte:* elements
		}
	}

	walk(root.fragment.nodes);
	return [...new Set(hits)];
}

describe('inline text at the edge of a block or element', () => {
	it('found the sources', () => {
		expect(Object.keys(sources).length).toBeGreaterThan(30);
	});

	it('catches the shapes that shipped, and passes their fixes', () => {
		const bad = [
			'<p>kg{#if x} · y{/if}</p>',
			'<p>kg{#if x}\n\t· <span>y</span>{/if}</p>',
			'<p>kg{#if x} {n}-day{/if}</p>',
			'<p>{n} set{#if w} + {w} warm-up{/if}</p>',
			'<p>restored.{#if t} This device{/if}</p>',
			'<p>a{#if x}b{:else} c{/if}</p>',
			'<p>a{#if x}b{:else if y} c{/if}</p>',
			'<p>{#if x}a {/if}b</p>',
			'<p>a<b> c</b></p>',
			'<p><b>c </b>d</p>',
			'<p>{#each xs as v} {v}{/each}</p>',
			'<p>{#each xs as v}{v}, {/each}</p>',
			'<p>\n\t{#each xs as v}\n\t\t{v},\n\t{/each}\n</p>',
			'<p>{#each xs as v} {v} {/each}</p>',
			'<p>{#each xs as v, i}{v}{#if i < xs.length - 1}, {/if}{/each}</p>',
			'<p>\n\t{#each xs as v, i}\n\t\t{v}{#if i < xs.length - 1}, {/if}\n\t{/each}\n</p>',
			'<p>\n\t{#each xs as v}\n\t\t{#if w}★{/if}{v},\n\t{/each}\n</p>',
			'<p>{#each xs as v}{#if w} ★{/if} {v}, {/each}</p>',
			'<th>kg{#if perSide}<span class="col-x2"> ×2</span>{/if}</th>',
			'<span>{label}{#if w}{#if per}<small> · each side</small>{/if}{/if}</span>',
			'<p>{#if a}{w} kg{/if}{#if r} × {r}{/if}</p>',
			'<p>kg{#if x}{@const y = 1} · {y}{/if}</p>'
		];
		const good = [
			"<p>kg{#if x}{' '}· y{/if}</p>",
			'<p>kg {#if x}· y{/if}</p>',
			'<p>{v}{:else}—{/if}</p>'.replace('<p>', '<p>{#if v}'),
			'<div>a<div> c</div></div>',
			'<p>\n\t{#if x}\n\t\tSome text\n\t{/if}\n</p>',
			'<p>a{#if x}<span>b</span>{/if}</p>',
			'<p>a{#if x}&nbsp;· b{/if}</p>',
			'<p>{#each xs as v}{v}{/each}</p>',
			'<div>\n\t{#each xs as v}\n\t\t<span>{v}</span>\n\t{/each}\n</div>',
			"<p>{#each xs as v}{v}{' '}{/each}</p>",
			// the multi-line forms of the two fixes this file's header recommends
			"<p>\n\t{#each xs as v}\n\t\t{v}{' '}\n\t{/each}\n</p>",
			'<p>\n\t{#each xs as v}\n\t\t{v},&nbsp;\n\t{/each}\n</p>',
			'<p>\n\t{#each xs as v}\n\t\t{v}&nbsp;\n\t{/each}\n</p>',
			"<p>{#each xs as v, i}{v}{#if i < xs.length - 1}{', '}{/if}{/each}</p>",
			"<p>\n\t{#each xs as v, i}\n\t\t{v}{i < xs.length - 1 ? ', ' : ''}\n\t{/each}\n</p>",
			'<p>\n\t{#each xs as v}\n\t\t{`${v}, `}\n\t{/each}\n</p>',
			'<div class="chips">\n\t{#each xs as v}\n\t\t<span class="chip">\n\t\t\t{v}\n\t\t</span>\n\t{/each}\n</div>'
		];
		for (const src of bad) expect(scan(src), src).not.toEqual([]);
		for (const src of good) expect(scan(src), src).toEqual([]);
	});

	it('no .svelte file relies on a space Svelte drops', () => {
		const hits: string[] = [];
		for (const [file, text] of Object.entries(sources)) {
			for (const line of scan(text)) hits.push(`${file}:${line}: ${text.split('\n')[line - 1].trim().slice(0, 120)}`);
		}
		expect(hits).toEqual([]);
	});
});
