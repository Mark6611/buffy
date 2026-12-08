import { test, expect, type Page } from '@playwright/test';
import { freshHome, settled } from './fresh';

// Two layout contracts that unit tests and svelte-check cannot see, both found by
// the iPhone Duo pre-ship review (2026-11-05) and both silently broken before it:
//
// 1. The template screen's two-button bar ("Start" + "Auto-Progression") must fit
//    at every Dynamic Type size on every phone width. Split by a flex ratio from a
//    zero basis, the long label ran past its pill on every iPhone ≤402pt at the
//    larger sizes, and on a 320pt iPhone even at the default.
// 2. Reduce Transparency must turn the action bar and sheets opaque. The fallback
//    sat above their rules in app.css and lost on source order, so only .glass
//    ever changed.

// --dt-base values the app can actually reach: iOS body sizes 14/15/16 clamp to
// 16, then 17 (default), 19, 21, 23, and every accessibility size caps at 26.
const TEXT_SIZES = [16, 17, 19, 21, 23, 26];
// iPhone widths from the 320pt floor up; 382 = the folded iPhone Duo's 466pt minus
// its 84pt status-column inset (the bar adds the inset to its own padding there,
// which Chromium cannot simulate here — scripts/verify-duo-layout.mjs pins that).
const WIDTHS = [320, 375, 393, 402, 414, 440, 382];

async function openTemplate(page: Page): Promise<void> {
	await freshHome(page);
	await page.locator('button.tpl-open').first().click();
	await page.waitForURL(/\/template\/[^/]+$/);
	await expect(page.locator('.actionbar .btn')).toHaveCount(2);
	await settled(page); // everything below measures boxes: not while the screen eases in
}

/** px by which any bar button's label runs past its pill, or a button past the
 *  bar's padding edge or the viewport; 0 when everything fits. */
const barSpill = () => {
	const bar = document.querySelector('.actionbar');
	if (!bar) return -1;
	const bcs = getComputedStyle(bar);
	const innerRight = bar.getBoundingClientRect().right - parseFloat(bcs.paddingRight);
	let worst = 0;
	for (const b of bar.querySelectorAll('.btn')) {
		const r = document.createRange();
		r.selectNodeContents(b);
		const label = r.getBoundingClientRect();
		const pill = b.getBoundingClientRect();
		worst = Math.max(worst, label.width - pill.width, pill.right - innerRight, pill.right - window.innerWidth);
	}
	return Math.round(worst * 10) / 10;
};

test('the template action bar fits at every width and text size', async ({ page }) => {
	await openTemplate(page);
	const bad: string[] = [];
	for (const width of WIDTHS) {
		await page.setViewportSize({ width, height: 800 });
		for (const size of TEXT_SIZES) {
			// one live style element, as iOS changes text size live without a reload
			await page.evaluate(async (px) => {
				let tag = document.getElementById('dt-override');
				if (!tag) {
					tag = document.createElement('style');
					tag.id = 'dt-override';
					document.head.appendChild(tag);
				}
				tag.textContent = `:root { --dt-base: ${px}px !important; }`;
				await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			}, size);
			const spill = await page.evaluate(barSpill);
			if (spill > 0.5) bad.push(`${width}pt @ --dt-base ${size}px: ${spill}px over`);
		}
	}
	expect(bad, 'action bar labels or buttons that do not fit').toEqual([]);
});

test('Reduce Transparency makes the action bar, sheets and glass opaque', async ({ page, browserName }) => {
	// prefers-reduced-transparency can only be emulated over the DevTools protocol, which
	// only Chromium speaks — in a WebKit run this would fail without testing anything
	test.skip(browserName !== 'chromium', 'emulated over CDP: Chromium only');
	await openTemplate(page);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Emulation.setEmulatedMedia', {
		features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }]
	});
	// guard: if the browser stopped honouring the feature, this test must fail, not pass
	expect(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(true);

	const surfaces = await page.evaluate(() => {
		const read = (el: Element) => {
			const cs = getComputedStyle(el);
			return { bg: cs.backgroundColor, backdrop: cs.backdropFilter };
		};
		// the sheet and a bare .glass only exist on demand; detached probes read the same rules
		const probe = (cls: string) => {
			const el = document.createElement('div');
			el.className = cls;
			document.body.appendChild(el);
			const got = read(el);
			el.remove();
			return got;
		};
		return {
			actionbar: read(document.querySelector('.actionbar')!),
			sheet: probe('sheet'),
			glass: probe('glass')
		};
	});
	for (const [name, s] of Object.entries(surfaces)) {
		// opaque: rgb(...) or an alpha of exactly 1 — never the translucent glass tint
		const alpha = /rgba?\(([^)]+)\)/.exec(s.bg)?.[1].split(/[ ,/]+/).filter(Boolean)[3];
		expect(alpha === undefined || Number(alpha) === 1, `${name} background ${s.bg}`).toBe(true);
		expect(s.backdrop, `${name} backdrop-filter`).toBe('none');
	}
});
