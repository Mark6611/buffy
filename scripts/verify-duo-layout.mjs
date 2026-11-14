// Verifies the layout at the iPhone Duo's logical viewports against the PRODUCTION
// build, including the live resize that folding produces. The WebView is the whole
// UI, so most of these are the exact sizes and insets iOS hands it — MEASURED on the
// iOS 27.2 iPhone Duo simulator (Xcode 27.2, poses driven from Device Hub) with an
// app built against the 27.2 SDK, by logging innerWidth/innerHeight and env() from
// inside the WKWebView. The simulator is slow and manual; this runs in seconds, and
// scripts/ship.sh runs it before every archive.
//
//   node scripts/verify-duo-layout.mjs      (after `npm run build:ios`)
//   DUO_OUT=/some/dir  … to keep the screenshots somewhere other than a temp dir
//
// Measured (pt, all @3x): closed — outer display 466×678. Open, or partially open
// past the swap angle — inner display 951×669 LANDSCAPE, hinge down the middle.
// Safe areas: 84 right + 34 bottom on both displays; on the outer display the status
// area was also seen at the top instead (82 top, 0 right). NOT measured, kept as
// stress cases: the turned pose (669×951, inferred from the inner display's
// framebuffer) and Split View (334pt, half of that).
// On any device with a hinge the native shell sets html[data-foldable] (HingePlugin
// .swift → src/lib/hinge.ts); Chromium has no hinge, so this script sets it itself —
// which also means it cannot reproduce the native timing (the attribute arriving
// after first paint, or the hinge status and the resize landing a beat apart).
// That contract is pinned by src/lib/hinge.test.ts and the on-device check.
// 320pt (iPhone SE) is the floor the app already has to survive; 440pt, 1280pt and
// a hinge-less 951pt are controls for the floating side of the band.
//
// What a failure means: a horizontal scrollbar on the Duo, a column that leaves
// gutters on one display or floats like a phone on the other, an iPad or desktop
// that suddenly stops floating, content or buttons inside a safe-area inset, an
// input small enough to trigger iOS focus-zoom, or a set table that no longer fits.
import { chromium } from '@playwright/test';
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const BUILD = resolve('build');
const PORT = 4360;
const OUT = process.env.DUO_OUT ?? join(tmpdir(), 'buffy-duo-verify');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

if (!existsSync(join(BUILD, 'index.html'))) {
	console.error('build/ is missing — run `npm run build:ios` first');
	process.exit(2);
}

const server = await new Promise((res) => {
	const s = http.createServer(async (rq, rs) => {
		try {
			const p = decodeURIComponent((rq.url || '/').split('?')[0]);
			let f = join(BUILD, p);
			if (p.endsWith('/')) f = join(f, 'index.html');
			if (!(extname(f) && existsSync(f))) f = existsSync(f + '.html') ? f + '.html' : join(BUILD, 'index.html');
			rs.writeHead(200, { 'Content-Type': MIME[extname(f)] ?? 'application/octet-stream' });
			rs.end(await readFile(f));
		} catch {
			rs.writeHead(404);
			rs.end();
		}
	});
	s.listen(PORT, () => res(s));
});
const base = `http://localhost:${PORT}`;

// The width band from app.css: at or below this the column fills the viewport.
const FILL_MAX = 700;
const COLUMN = 440;
// "DUO SPLIT" in app.css: on a hinged device at or above this width a .screen-split
// screen takes the RIGHT half (the one you touch, under the right thumb) and
// .split-aside the left, meeting at the fold.
const SPLIT_MIN = 860;
// the narrowest box the set table is known to fit (the Split View stress case below)
const SET_TABLE_MIN = 334;

const VIEWPORTS = [
	{ name: 'duo-outer', width: 466, height: 678, foldable: true, note: 'closed' },
	// The default unfolded pose. 951pt is above the fill band, so this only fills
	// because of data-foldable — the case the hinge plugin exists for.
	{ name: 'duo-inner', width: 951, height: 669, foldable: true, note: 'open — landscape, hinge down the middle' },
	// NOT measured: inferred from the inner display's 2007×2853 framebuffer.
	{ name: 'duo-inner-turned', width: 669, height: 951, foldable: true, note: 'open, turned portrait (unmeasured)' },
	// Split View sizes are NOT measured yet (they need a second app on the simulator);
	// 334pt is the half of the turned pose, kept as the narrow-column stress case.
	{ name: 'duo-split', width: 334, height: 951, foldable: true, note: 'open + turned, Split View half (unmeasured)' },
	// NOT measured: half-folded and standing on a surface. Assumed to hand the web view
	// the turned inner display with the hinge reporting 'partial' (see $lib/hinge).
	{ name: 'duo-tabletop', width: 669, height: 951, foldable: true, hinge: 'partial', note: 'tabletop — half-folded, hinge across (unmeasured)' },
	// MEASURED size for a half-fold past the swap angle held like a book: the hinge is
	// vertical, so this is the ordinary side-by-side split — tabletop must stay out of it.
	{ name: 'duo-inner-partial', width: 951, height: 669, foldable: true, hinge: 'partial', note: 'partially open, landscape — still side by side' },
	{ name: 'wide-no-hinge', width: 951, height: 669, note: 'control: the same width with no hinge (iPad-like) floats' },
	{ name: 'se-floor', width: 320, height: 568, note: 'control: narrowest iPhone' },
	{ name: 'pro-max', width: 440, height: 956, note: 'control: widest flat iPhone' },
	{ name: 'desktop', width: 1280, height: 900, note: 'control: floating column' }
];

/** What the native shell does on the Duo: data-foldable on <html>, in every pose.
 *  Runs as an init script, which can fire before <html> exists — wait for it. */
const markFoldable = (hinge) => {
	const set = () => {
		document.documentElement.dataset.foldable = '';
		// the settled pose, which the native shell publishes for the tabletop layout
		if (hinge) document.documentElement.dataset.hinge = hinge;
	};
	if (document.documentElement) return set();
	new MutationObserver((_, obs) => {
		if (!document.documentElement) return;
		obs.disconnect();
		set();
	}).observe(document, { childList: true });
};

const ROUTES = ['/', '/picker?to=workout', '/trends', '/history', '/settings', '/workout'];
// screens that carry a detail pane for the unfolded Duo
const SPLIT_ROUTES = ['/', '/history', '/workout'];
// the one screen that also rearranges for the tabletop pose (.tabletop-ok)
const TABLETOP_ROUTES = ['/workout'];

const failures = [];
const fail = (where, what) => {
	failures.push(`${where}: ${what}`);
	console.log(`  ✗ ${where}: ${what}`);
};

/** Everything that can overflow horizontally, measured where the OS would show a bar.
 *  A real function, not a string: page.evaluate() of an argument-less string that
 *  happens to be an arrow function returns the function object, serialised as
 *  undefined — which is how the first run of this script died. */
const measure = () => {
	const de = document.documentElement;
	const app = document.querySelector('.app');
	const bodies = [...document.querySelectorAll('.screen-body')];
	const tables = [...document.querySelectorAll('.settable')];
	const fields = [...document.querySelectorAll('input, textarea, select')];
	const splitScreen = document.querySelector('.screen.screen-split');
	const aside = document.querySelector('.split-aside');
	return {
		// only screens that opt into the split (the workout screen) carry these
		split: splitScreen && aside
			? {
					screenLeft: splitScreen.getBoundingClientRect().left,
					screenRight: splitScreen.getBoundingClientRect().right,
					screenTop: splitScreen.getBoundingClientRect().top,
					asideLeft: aside.getBoundingClientRect().left,
					asideTop: aside.getBoundingClientRect().top,
					asideRight: aside.getBoundingClientRect().right,
					asideBottom: aside.getBoundingClientRect().bottom,
					asideShown: getComputedStyle(aside).display !== 'none'
				}
			: null,
		vw: window.innerWidth,
		vh: window.innerHeight,
		hinge: de.dataset.hinge ?? null,
		foldable: 'foldable' in de.dataset,
		docOverflow: de.scrollWidth - de.clientWidth,
		appWidth: app ? app.getBoundingClientRect().width : null,
		appShadow: app ? getComputedStyle(app).boxShadow : null,
		// smallest form-control font: below 16px iOS zooms the page on focus
		minFieldFont: fields.length ? Math.min(...fields.map((f) => parseFloat(getComputedStyle(f).fontSize))) : null,
		bodyOverflow: bodies.map((b) => b.scrollWidth - b.clientWidth),
		tableOverflow: tables.map((t) => {
			const host = t.parentElement;
			return t.getBoundingClientRect().width - host.getBoundingClientRect().width;
		})
	};
};

/** `foldable` is what the CASE says the device is — never read back from the page,
 *  or a lost data-foldable would quietly turn "must fill" into "may float" and pass. */
function check(where, m, foldable, expectSplitMarkup = false, pose = { hinge: null, tabletopRoute: false }) {
	if (m.foldable !== foldable)
		fail(where, foldable ? 'data-foldable is missing (never set, or something cleared it)' : 'data-foldable is set on a hinge-less case');
	if (m.docOverflow > 0) fail(where, `page scrolls horizontally by ${m.docOverflow}px`);
	m.bodyOverflow.forEach((o, i) => { if (o > 0) fail(where, `.screen-body[${i}] overflows by ${o}px`); });
	m.tableOverflow.forEach((o, i) => { if (o > 0.5) fail(where, `set table[${i}] wider than its card by ${o.toFixed(1)}px`); });
	if (m.appWidth == null) return fail(where, 'no .app element');
	const fills = foldable || m.vw <= FILL_MAX;
	const want = fills ? m.vw : COLUMN;
	if (Math.abs(m.appWidth - want) > 0.5) {
		fail(where, `.app is ${m.appWidth}px wide, expected ${want}px (${fills ? 'fill the viewport' : 'floating column'})`);
	}
	// the floating column wears a device frame; a filling one must not
	if (fills !== (m.appShadow === 'none')) fail(where, `.app box-shadow is ${m.appShadow} while ${fills ? 'filling' : 'floating'}`);
	if (fills && m.minFieldFont != null && m.minFieldFont < 16)
		fail(where, `a form control is ${m.minFieldFont}px — iOS zooms on focus below 16px`);
	// The two panes meet at the fold — the middle of the VIEWPORT — and only on a
	// hinged device wide enough for both. Anywhere else the aside must be gone and
	// the screen must have the whole column back (a stuck `left: 50%` would leave
	// half an iPhone blank).
	// …and a screen that is supposed to split must still be built to: without this the
	// checks below were simply skipped when the pair went missing, and a workout screen
	// back in one 951pt column passed.
	if (expectSplitMarkup && !m.split) fail(where, 'no .screen.screen-split + .split-aside pair on a screen that must have one');
	if (m.hinge !== pose.hinge) fail(where, `data-hinge is ${m.hinge}, the case says ${pose.hinge}`);
	if (m.split) {
		const wantSplit = foldable && m.vw >= SPLIT_MIN;
		// Tabletop: a settled half-fold on a tall portrait viewport, on a screen that
		// opted in. The raised half is the aside, the flat half the screen, and they
		// meet at the fold — the middle of the viewport's HEIGHT.
		const wantTabletop = foldable && pose.hinge === 'partial' && pose.tabletopRoute && m.vh > m.vw && m.vh >= 840;
		const mid = m.vw / 2;
		if (wantTabletop) {
			const midY = m.vh / 2;
			if (!m.split.asideShown) fail(where, 'the pane is hidden in the tabletop pose');
			if (Math.abs(m.split.asideBottom - midY) > 0.5) fail(where, `the raised half ends at ${m.split.asideBottom}px, expected the fold at ${midY}px`);
			if (Math.abs(m.split.asideTop) > 0.5 || Math.abs(m.split.asideLeft) > 0.5 || Math.abs(m.split.asideRight - m.vw) > 0.5)
				fail(where, `the raised half is ${m.split.asideLeft},${m.split.asideTop}–${m.split.asideRight}px, expected the whole top half from 0,0 to ${m.vw}px`);
			if (Math.abs(m.split.screenTop - midY) > 0.5) fail(where, `the flat half starts at ${m.split.screenTop}px, expected the fold at ${midY}px`);
			if (Math.abs(m.split.screenLeft) > 0.5 || Math.abs(m.split.screenRight - m.vw) > 0.5)
				fail(where, `the flat half is ${m.split.screenLeft}–${m.split.screenRight}px, expected the full width from 0 to ${m.vw}px`);
		} else if (wantSplit) {
			if (!m.split.asideShown) fail(where, 'the history pane is hidden on the unfolded Duo');
			// the screen is the RIGHT half, the pane the left
			if (Math.abs(m.split.screenLeft - mid) > 0.5) fail(where, `the screen starts at ${m.split.screenLeft}px, expected the fold at ${mid}px`);
			if (Math.abs(m.split.screenRight - m.vw) > 0.5) fail(where, `the screen ends at ${m.split.screenRight}px, expected the screen edge at ${m.vw}px`);
			if (Math.abs(m.split.asideLeft) > 0.5) fail(where, `the history pane starts at ${m.split.asideLeft}px, expected the screen edge at 0px`);
			if (Math.abs(m.split.asideRight - mid) > 0.5) fail(where, `the history pane ends at ${m.split.asideRight}px, expected the fold at ${mid}px`);
		} else {
			if (m.split.asideShown) fail(where, 'the history pane is showing where there is no room or no hinge for it');
			const appLeft = (m.vw - m.appWidth) / 2;
			const appRight = (m.vw + m.appWidth) / 2;
			if (Math.abs(m.split.screenLeft - appLeft) > 0.5) fail(where, `the screen starts at ${m.split.screenLeft}px, expected the column edge at ${appLeft}px`);
			if (Math.abs(m.split.screenRight - appRight) > 0.5) fail(where, `the screen ends at ${m.split.screenRight}px, expected the column edge at ${appRight}px`);
		}
	}
}

/** Put the heaviest set table on screen: a per-side exercise (kg ×2 column) with RPE on. */
async function startWorkout(page) {
	await page.goto(base + '/', { waitUntil: 'networkidle' });
	await page.getByRole('button', { name: /Shoulder Core/ }).first().waitFor({ timeout: 20000 });
	await page.evaluate(async () => {
		const db = await new Promise((res, rej) => { const r = indexedDB.open('buffy'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
		await new Promise((res, rej) => {
			const tx = db.transaction('settings', 'readwrite');
			const st = tx.objectStore('settings');
			const g = st.get('singleton');
			g.onsuccess = () => { st.put({ ...(g.result ?? { id: 'singleton' }), trackRpe: true }); };
			tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
		});
		db.close();
		localStorage.removeItem('buffy:activeWorkout');
	});
	await page.reload({ waitUntil: 'networkidle' });
	await page.getByRole('button', { name: /Quick log a workout/ }).click();
	for (const name of [/Dumbbell Bicep Curl/, /Incline Bench Press/]) {
		await page.getByRole('button', { name: /Add exercise/ }).click();
		await page.getByRole('button', { name }).click();
		await page.waitForURL(/\/workout/);
	}
	await page.waitForTimeout(400);
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
try {
	for (const vp of VIEWPORTS) {
		console.log(`\n── ${vp.name}  ${vp.width}×${vp.height}  (${vp.note})`);
		const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 2, colorScheme: 'light', serviceWorkers: 'block' });
		if (vp.foldable) await ctx.addInitScript(markFoldable, vp.hinge ?? null);
		const page = await ctx.newPage();
		page.on('pageerror', (e) => fail(`${vp.name} pageerror`, e.message));

		for (const route of ROUTES) {
			if (route === '/workout') await startWorkout(page);
			else await page.goto(base + route, { waitUntil: 'networkidle' });
			await page.waitForTimeout(500);
			const m = await page.evaluate(measure);
			check(`${vp.name} ${route}`, m, !!vp.foldable, SPLIT_ROUTES.includes(route), { hinge: vp.hinge ?? null, tabletopRoute: TABLETOP_ROUTES.includes(route) });
			const file = join(OUT, `${vp.name}${route.replace(/[^a-z]+/gi, '-').replace(/-$/, '') || '-home'}.png`);
			await page.screenshot({ path: file });
		}

		// The fold: iOS resizes the window continuously between poses (data-foldable
		// stays put — that is the point of it). Stay on the workout screen (the
		// densest one). The simulator produced closed → open → partially open → closed;
		// partially open hands the WebView the same 951×669 as open, so it is one step
		// here, followed by the two UNMEASURED poses before closing again.
		if (vp.name === 'duo-outer') {
			const poses = [
				{ w: 951, h: 669, label: 'open' },
				{ w: 669, h: 951, label: 'open turned' },
				{ w: 334, h: 951, label: 'split view' },
				{ w: 466, h: 678, label: 'closed again' }
			];
			console.log('   fold transition on /workout:');
			for (const p of poses) {
				await page.setViewportSize({ width: p.w, height: p.h });
				await page.waitForTimeout(350);
				const m = await page.evaluate(measure);
				check(`fold→${p.label} ${p.w}×${p.h}`, m, true, true, { hinge: null, tabletopRoute: true }); // the fold walk stays on /workout
				await page.screenshot({ path: join(OUT, `fold-${p.label.replace(/\s+/g, '-')}.png`) });
				console.log(`   ${p.label.padEnd(16)} .app=${m.appWidth}px docOverflow=${m.docOverflow} tableOverflow=${m.tableOverflow.map((n) => n.toFixed(0)).join(',') || '-'}`);
			}
		}
		await ctx.close();
	}

	// ── Safe-area insets ────────────────────────────────────────────────────────
	// Chromium reports every env(safe-area-inset-*) as 0, so nothing above can see
	// how the side insets behave — which is how a regression slipped through: the
	// insets were applied unconditionally, squeezing the centred 440pt column by
	// ~118pt in iPhone landscape, where that column already clears the notch.
	// Simulate real insets by rewriting env() in the built CSS as it is served,
	// then read the computed padding the browser actually resolves.
	console.log('\n── safe-area insets (env() rewritten in the served CSS)');
	// wantSheet: in the ≤700px band the full-width sheet adds the inset to its 20px
	// gutter; above it (Duo unfolded included) it is a centred 480px panel, 20/20.
	// wantBar: the action bar spans .screen's padding box, so it adds the inset to its
	// own 16px wherever the column fills (≤700px or data-foldable), else 16/16.
	const INSET_CASES = [
		// floating column: margins already clear the notch, so NO side padding
		{ name: 'iphone-landscape', w: 932, h: 430, inset: { top: 0, right: 59, bottom: 21, left: 59 }, wantSide: { left: 0, right: 0 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 } },
		// measured, closed: the status column down the right edge
		{ name: 'duo-outer', w: 466, h: 678, foldable: true, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 104 }, wantBar: { left: 16, right: 100 } },
		// measured, closed: the status area at the top instead (seen while a system
		// alert was showing — the cause is a guess)
		{ name: 'duo-outer-top', w: 466, h: 678, foldable: true, inset: { top: 82, right: 0, bottom: 34, left: 0 }, wantSide: { left: 0, right: 0 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 } },
		// measured, open: fills via data-foldable, so the right inset must apply
		{ name: 'duo-inner', w: 951, h: 669, foldable: true, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 100 } },
		// the split's floor, with the Duo's measured insets: the narrowest width at which
		// the right-hand screen still holds the set table beside the status column
		{ name: 'duo-split-floor', w: 860, h: 669, foldable: true, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 100 } },
		// control: the same width and inset with no hinge floats, and the column clears it
		{ name: 'wide-no-hinge', w: 951, h: 669, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 0 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 } },
		// tabletop (unmeasured pose, the Duo's measured insets): one column in the ≤700px
		// band, so the ordinary rules apply — and the raised half must clear the status
		// column on its own, since it sits outside .screen
		{ name: 'duo-tabletop', w: 669, h: 951, foldable: true, hinge: 'partial', inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 104 }, wantBar: { left: 16, right: 100 }, wantTabletopAside: { left: 0, right: 84 } },
		// simulated, not measured: an inset on the LEFT must not be mirrored to the right
		{ name: 'duo-split-asym', w: 334, h: 951, foldable: true, inset: { top: 48, right: 0, bottom: 21, left: 24 }, wantSide: { left: 24, right: 0 }, wantSheet: { left: 44, right: 20 }, wantBar: { left: 40, right: 16 } }
	];
	for (const c of INSET_CASES) {
		const ctx = await browser.newContext({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 2, colorScheme: 'light', serviceWorkers: 'block' });
		if (c.foldable) await ctx.addInitScript(markFoldable, c.hinge ?? null);
		await ctx.route('**/*.css', async (route) => {
			const res = await route.fetch();
			const css = (await res.text()).replace(
				/env\(\s*safe-area-inset-(top|right|bottom|left)\s*(?:,[^)]*)?\)/g,
				(_, side) => `${c.inset[side]}px`
			);
			await route.fulfill({ response: res, body: css });
		});
		const page = await ctx.newPage();
		// /settings, not /: Home is a .screen-split now and hands its right inset to the
		// detail pane on the unfolded Duo — this block pins the ORDINARY screen's insets
		// (the split's own are probed below)
		await page.goto(base + '/settings', { waitUntil: 'networkidle' });
		await page.waitForTimeout(400);
		const got = await page.evaluate(() => {
			const px = (v) => parseFloat(v) || 0;
			const screen = document.querySelector('.screen');
			const s = screen ? getComputedStyle(screen) : null;
			// the sheet only exists while open, and the action bar only on template
			// screens; detached probes read the same rules
			const sides = (cls) => {
				const probe = document.createElement('div');
				probe.className = cls;
				document.body.appendChild(probe);
				const p = getComputedStyle(probe);
				const got = { left: px(p.paddingLeft), right: px(p.paddingRight) };
				probe.remove();
				return got;
			};
			return {
				screen: s ? { left: px(s.paddingLeft), right: px(s.paddingRight), width: screen.getBoundingClientRect().width } : null,
				sheet: sides('sheet'),
				bar: sides('actionbar'),
				// the split panes: the same detached-probe trick, since / has neither
				splitScreen: sides('screen screen-split'),
				aside: sides('split-aside'),
				tabletopAside: sides('split-aside tabletop-ok')
			};
		});
		const where = `insets ${c.name} ${c.w}×${c.h}`;
		if (!got.screen) fail(where, 'no .screen on /settings');
		else {
			if (got.screen.left !== c.wantSide.left || got.screen.right !== c.wantSide.right)
				fail(where, `.screen side padding ${got.screen.left}/${got.screen.right}px, expected ${c.wantSide.left}/${c.wantSide.right}px`);
			const wantSheet = c.wantSheet;
			if (got.sheet.left !== wantSheet.left || got.sheet.right !== wantSheet.right)
				fail(where, `.sheet side padding ${got.sheet.left}/${got.sheet.right}px, expected ${wantSheet.left}/${wantSheet.right}px`);
			if (got.bar.left !== c.wantBar.left || got.bar.right !== c.wantBar.right)
				fail(where, `.actionbar side padding ${got.bar.left}/${got.bar.right}px, expected ${c.wantBar.left}/${c.wantBar.right}px`);
			// Split (hinge + ≥860px): the screen is the RIGHT pane, under the status column,
			// so it keeps the right inset and swaps its LEFT one for a 12px gutter at the
			// fold; the aside, at the display's left edge, pays the left inset. Not split:
			// a .screen-split screen is an ordinary screen.
			const split = !!c.foldable && c.w >= SPLIT_MIN;
			const wantSplitScreen = split ? { left: 12, right: c.inset.right } : c.wantSide;
			if (got.splitScreen.left !== wantSplitScreen.left || got.splitScreen.right !== wantSplitScreen.right)
				fail(where, `.screen-split side padding ${got.splitScreen.left}/${got.splitScreen.right}px, expected ${wantSplitScreen.left}/${wantSplitScreen.right}px`);
			if (split) {
				// what is left of the right half for content — the reason for the 860px floor
				const room = c.w / 2 - got.splitScreen.left - got.splitScreen.right;
				if (room < SET_TABLE_MIN)
					fail(where, `the split screen has ${room}px for content, below the set table's ${SET_TABLE_MIN}px`);
			}
			if (c.wantTabletopAside && (got.tabletopAside.left !== c.wantTabletopAside.left || got.tabletopAside.right !== c.wantTabletopAside.right))
				fail(where, `the tabletop pane's side padding is ${got.tabletopAside.left}/${got.tabletopAside.right}px, expected ${c.wantTabletopAside.left}/${c.wantTabletopAside.right}px`);
			if (split && (got.aside.left !== c.inset.left || got.aside.right !== 0))
				fail(where, `.split-aside side padding ${got.aside.left}/${got.aside.right}px, expected ${c.inset.left}/0px (the left inset only — the status column is over the screen)`);
		}
		console.log(`   ${c.name.padEnd(17)} .screen L/R=${got.screen?.left}/${got.screen?.right} width=${got.screen?.width}  .sheet L/R=${got.sheet.left}/${got.sheet.right}  .actionbar L/R=${got.bar.left}/${got.bar.right}`);
		await page.screenshot({ path: join(OUT, `insets-${c.name}.png`) });
		await ctx.close();
	}
} finally {
	await browser.close();
	server.close();
}

console.log(`\nscreenshots: ${OUT}`);
if (failures.length) {
	console.log(`\n${failures.length} failure(s)`);
	process.exit(1);
}
console.log('\nduo layout: all viewports, the fold transition and the safe-area insets pass');
