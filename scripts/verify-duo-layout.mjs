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
	// own 16px wherever the column fills (≤700px or data-foldable), else 16/16 — EXCEPT
	// where the status-column rail is up (these load /settings, where it shows): there
	// the bar ends at the column (wantBarEnd, its CSS `right`) so the pill never sits on
	// its glass, and keeps only its own 16px on that side.
	const INSET_CASES = [
		// floating column: margins already clear the notch, so NO side padding
		{ name: 'iphone-landscape', w: 932, h: 430, inset: { top: 0, right: 59, bottom: 21, left: 59 }, wantSide: { left: 0, right: 0 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 } },
		// measured, closed: the status column down the right edge
		{ name: 'duo-outer', w: 466, h: 678, foldable: true, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 104 }, wantBar: { left: 16, right: 16 }, wantBarEnd: 84 },
		// measured, closed: the status area at the top instead (seen while a system
		// alert was showing — the cause is a guess)
		{ name: 'duo-outer-top', w: 466, h: 678, foldable: true, inset: { top: 82, right: 0, bottom: 34, left: 0 }, wantSide: { left: 0, right: 0 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 } },
		// measured, open: fills via data-foldable, so the right inset must apply
		{ name: 'duo-inner', w: 951, h: 669, foldable: true, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 }, wantBarEnd: 84 },
		// the split's floor, with the Duo's measured insets: the narrowest width at which
		// the right-hand screen still holds the set table beside the status column
		{ name: 'duo-split-floor', w: 860, h: 669, foldable: true, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 }, wantBarEnd: 84 },
		// control: the same width and inset with no hinge floats, and the column clears it
		{ name: 'wide-no-hinge', w: 951, h: 669, inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 0 }, wantSheet: { left: 20, right: 20 }, wantBar: { left: 16, right: 16 } },
		// tabletop (unmeasured pose, the Duo's measured insets): one column in the ≤700px
		// band, so the ordinary rules apply — and the raised half must clear the status
		// column on its own, since it sits outside .screen
		{ name: 'duo-tabletop', w: 669, h: 951, foldable: true, hinge: 'partial', inset: { top: 0, right: 84, bottom: 34, left: 0 }, wantSide: { left: 0, right: 84 }, wantSheet: { left: 20, right: 104 }, wantBar: { left: 16, right: 16 }, wantBarEnd: 84, wantTabletopAside: { left: 0, right: 84 } },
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
				barEnd: (() => {
					const probe = document.createElement('div');
					probe.className = 'actionbar';
					document.body.appendChild(probe);
					const end = px(getComputedStyle(probe).right);
					probe.remove();
					return end;
				})(),
				// …and the same bar where the rail is NOT up (the template editor hides it):
				// the inset back in its padding, reaching the screen edge
				barNoRail: (() => {
					const root = document.documentElement;
					const had = root.hasAttribute('data-rail-on');
					root.removeAttribute('data-rail-on');
					const probe = document.createElement('div');
					probe.className = 'actionbar';
					document.body.appendChild(probe);
					const p = getComputedStyle(probe);
					const got = { right: px(p.paddingRight), end: px(p.right) };
					probe.remove();
					if (had) root.setAttribute('data-rail-on', '');
					return got;
				})(),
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
			if (got.barEnd !== (c.wantBarEnd ?? 0))
				fail(where, `.actionbar ends ${got.barEnd}px from the right edge, expected ${c.wantBarEnd ?? 0}px`);
			if (c.wantBarEnd) {
				const want = 16 + c.inset.right;
				if (got.barNoRail.right !== want || got.barNoRail.end !== 0)
					fail(where, `.actionbar without the rail: padding-right ${got.barNoRail.right}px, end ${got.barNoRail.end}px — expected ${want}px reaching the edge`);
			}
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

	// ── The status-column rail ($lib/statusRail, StatusRail.svelte) ─────────────────
	// On the Duo, the app's sections (Workouts, Trends, History, Settings) live in the
	// status column the way Teams' tab bar (and the sibling Brew Log's rail) does:
	// INSIDE the right inset — the one thing allowed there — centred in it, low (the
	// right thumb), clear of the clock, battery and camera above, with 44pt targets,
	// the section you are in marked, gone in the live workout and on every form, under
	// every sheet, clear of the action bar, and Home without the header icons it
	// replaces. Where the column is not on the right, or there is none, there is no
	// rail and Home keeps all three. Insets simulated as above (the rail's probes read
	// env() from the served CSS).
	console.log('\n── status-column rail');
	// Where the status items end, on the user's own Duo: 147pt down the column, and 232pt
	// with a Live Activity in the vertical Dynamic Island, which pushes the clock and the
	// battery down (their screenshots, 2026-12-22 — a heart-rate app's, up for every
	// workout). Everything in the column must start below the longer one.
	const STATUS_CLEAR = 234;
	// On its side the folded Duo shows no status items, and the camera is at the BOTTOM of
	// the column: 399–437pt of 466 (the simulator, 2026-12-22 — it covered the rail's
	// Settings and the timer's Skip, both of which this gate had passed). A Live Activity
	// adds the same 85pt to it as it does upright.
	const CAMERA_CLEAR_SIDE = 314;
	const onSide = (c) => c.h <= 560;
	/** what of the right column is free, top to bottom */
	const columnFree = (c) => (onSide(c) ? [0, CAMERA_CLEAR_SIDE] : [STATUS_CLEAR, c.h - c.inset.bottom]);
	const HANGS_ON_SIDE = 100;
	/** the status items' own centre line: 418 of 466pt, 6pt left of the column's centre */
	const STATUS_CENTRE_OFFSET = 6;
	const railBox = () => {
		const nav = document.querySelector('nav.status-rail');
		if (!nav) return null;
		const r = nav.querySelector('.status-rail-pill').getBoundingClientRect();
		const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		const stage = document.querySelector('.app-stage');
		return {
			pill: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
			links: [...nav.querySelectorAll('a')].map((a) => ({
				label: a.getAttribute('aria-label'),
				current: a.getAttribute('aria-current'),
				w: a.getBoundingClientRect().width,
				h: a.getBoundingClientRect().height
			})),
			onTop: nav.contains(hit),
			// after the screen in reading order, and outside the stage that slides
			afterStage: !!stage && !stage.contains(nav) && !!(stage.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING)
		};
	};
	const homeTrio = () =>
		['Trends', 'History', 'Settings'].filter((n) => document.querySelector(`.screen-body .icon-btn[aria-label="${n}"]`)).length;
	const DUO_RIGHT = { top: 0, right: 84, bottom: 34, left: 0 };
	const RAIL_CASES = [
		// measured
		{ name: 'duo-outer', w: 466, h: 678, foldable: true, inset: DUO_RIGHT, rail: true },
		{ name: 'duo-inner', w: 951, h: 669, foldable: true, inset: DUO_RIGHT, rail: true },
		// unmeasured stress poses: the turned inner display, Split View, the folded Duo on its side
		{ name: 'duo-turned', w: 669, h: 951, foldable: true, inset: DUO_RIGHT, rail: true },
		{ name: 'duo-split', w: 334, h: 951, foldable: true, inset: DUO_RIGHT, rail: true },
		{ name: 'duo-outer-side', w: 678, h: 466, foldable: true, inset: DUO_RIGHT, rail: true },
		// no rail: the status area on top (measured), the column on the LEFT, landscape
		// notch insets on both sides, no hinge, a plain phone
		{ name: 'duo-outer-top', w: 466, h: 678, foldable: true, inset: { top: 82, right: 0, bottom: 34, left: 0 }, rail: false },
		{ name: 'duo-column-left', w: 678, h: 466, foldable: true, inset: { top: 0, right: 0, bottom: 34, left: 84 }, rail: false },
		{ name: 'foldable-62-62', w: 932, h: 430, foldable: true, inset: { top: 0, right: 62, bottom: 21, left: 62 }, rail: false },
		{ name: 'wide-no-hinge', w: 951, h: 669, foldable: false, inset: DUO_RIGHT, rail: false },
		{ name: 'iphone-393', w: 393, h: 852, foldable: false, inset: { top: 59, right: 0, bottom: 34, left: 0 }, rail: false }
	];
	const STRESS = new Set(['duo-turned', 'duo-split', 'duo-outer-side']);
	for (const c of RAIL_CASES) {
		const ctx = await browser.newContext({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 2, colorScheme: 'light', serviceWorkers: 'block' });
		if (c.foldable) await ctx.addInitScript(markFoldable, null);
		await ctx.route('**/*.css', async (route) => {
			const res = await route.fetch();
			const css = (await res.text()).replace(
				/env\(\s*safe-area-inset-(top|right|bottom|left)\s*(?:,[^)]*)?\)/g,
				(_, side) => `${c.inset[side]}px`
			);
			await route.fulfill({ response: res, body: css });
		});
		const page = await ctx.newPage();
		page.on('pageerror', (e) => fail(`rail ${c.name} pageerror`, e.message));
		const where = `rail ${c.name}`;
		const go = async (route) => {
			await page.goto(base + route, { waitUntil: 'networkidle' });
			await page.waitForTimeout(350);
		};
		await go('/');
		await page.getByRole('button', { name: /Quick log a workout/ }).waitFor({ timeout: 10000 });
		const home = await page.evaluate(railBox);
		const trio = await page.evaluate(homeTrio);
		if (!c.rail) {
			if (home) fail(where, 'a rail where the status column is not on the right');
			if (trio !== 3) fail(where, `Home shows ${trio} of its 3 header icons with no rail`);
			console.log(`   ${c.name.padEnd(16)} no rail, Home keeps its ${trio} header icons`);
			await ctx.close();
			continue;
		}
		if (!home) {
			fail(where, 'no rail on Home');
			await ctx.close();
			continue;
		}
		if (trio !== 0) fail(where, `Home still shows ${trio} header icons beside the rail`);
		const p = home.pill;
		const colLeft = c.w - c.inset.right;
		if (p.left < colLeft - 0.5 || p.right > c.w + 0.5) fail(where, `pill ${p.left}–${p.right} outside the status column ${colLeft}–${c.w}`);
		if (Math.abs((p.left + p.right) / 2 - (colLeft + c.w) / 2) > 0.5) fail(where, `pill centred at ${(p.left + p.right) / 2}, want ${(colLeft + c.w) / 2}`);
		if (onSide(c)) {
			if (Math.abs(p.top - HANGS_ON_SIDE) > 0.5) fail(where, `pill top at ${p.top}, want ${HANGS_ON_SIDE}`);
		} else if (Math.abs(c.h - p.bottom - (c.inset.bottom + 8)) > 0.5) fail(where, `pill ${c.h - p.bottom}px from the bottom, want ${c.inset.bottom + 8}`);
		const [freeTop, freeBottom] = columnFree(c);
		if (p.top < freeTop || p.bottom > freeBottom) fail(where, `pill ${p.top}–${p.bottom}, over the clock or the camera (free: ${freeTop}–${freeBottom})`);
		const labels = home.links.map((l) => l.label).join(', ');
		if (labels !== 'Workouts, Trends, History, Settings') fail(where, `rail holds ${labels}`);
		for (const l of home.links) if (l.w < 43.5 || l.h < 43.5) fail(where, `${l.label} is ${l.w}×${l.h}, want 44pt`);
		if (!home.onTop) fail(where, 'something is drawn over the rail');
		if (!home.afterStage) fail(where, 'the rail is not after (and outside) the sliding stage');
		await page.screenshot({ path: join(OUT, `rail-${c.name}--home.png`) });
		const tpl = await page.evaluate(async () => {
			const db = await new Promise((res, rej) => { const r = indexedDB.open('buffy'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
			const all = await new Promise((res) => { const g = db.transaction('templates').objectStore('templates').getAll(); g.onsuccess = () => res(g.result); });
			db.close();
			return all.find((t) => !t.deletedAt)?.id ?? null;
		});
		if (!tpl) fail(where, 'no template to open');
		if (STRESS.has(c.name)) {
			console.log(`   ${c.name.padEnd(16)} rail ${p.left}–${p.right} × ${p.top}–${p.bottom} (stress pose: Home only)`);
			await ctx.close();
			continue;
		}
		const SECTIONS = [
			['/', 'Workouts'],
			[`/template/${tpl}`, 'Workouts'],
			[`/template/${tpl}/progression`, 'Workouts'],
			['/trends', 'Trends'],
			['/trends/muscles', 'Trends'],
			['/history', 'History'],
			['/settings', 'Settings'],
			['/trends/backup', 'Settings'],
			['/privacy', 'Settings']
		];
		for (const [route, want] of SECTIONS) {
			await go(route);
			const r = await page.evaluate(railBox);
			if (!r) {
				fail(`${where} ${route}`, 'no rail');
				continue;
			}
			const cur = r.links.filter((l) => l.current === 'page').map((l) => l.label);
			if (JSON.stringify(cur) !== JSON.stringify([want])) fail(`${where} ${route}`, `marked ${JSON.stringify(cur)}, want ${want}`);
			if (Math.abs(r.pill.top - p.top) > 0.5 || Math.abs(r.pill.left - p.left) > 0.5)
				fail(`${where} ${route}`, `pill at ${r.pill.left},${r.pill.top}, on Home ${p.left},${p.top}`);
			if (!r.onTop) fail(`${where} ${route}`, 'something is drawn over the rail');
			// the action bar (template detail, progression) ends at the column, clear of the pill
			const bar = await page.evaluate(() => {
				const b = document.querySelector('.screen .actionbar');
				if (!b) return null;
				const x = b.getBoundingClientRect();
				return { left: x.left, right: x.right, top: x.top, bottom: x.bottom };
			});
			if (bar) {
				if (Math.abs(bar.right - colLeft) > 0.5) fail(`${where} ${route}`, `action bar ends at ${bar.right}, want the column's edge ${colLeft}`);
				const apart = bar.right <= r.pill.left || bar.left >= r.pill.right || bar.bottom <= r.pill.top || bar.top >= r.pill.bottom;
				if (!apart) fail(`${where} ${route}`, 'the action bar runs under the rail');
			}
		}
		await go(`/template/${tpl}`);
		await page.screenshot({ path: join(OUT, `rail-${c.name}--template.png`) });
		// Gone on every form, and in the live workout.
		for (const route of ['/picker?to=workout', `/template/${tpl}/edit`, '/exercise/new']) {
			await go(route);
			if (await page.evaluate(railBox)) fail(`${where} ${route}`, 'rail showing on a form');
			if (await page.evaluate(() => document.documentElement.hasAttribute('data-rail-on'))) fail(`${where} ${route}`, 'data-rail-on left set without the rail');
		}
		// Under the confirm sheet's scrim, like every other control.
		await go(`/template/${tpl}`);
		await page.getByRole('button', { name: 'Delete', exact: true }).click();
		const dlg = page.locator('[role="alertdialog"]');
		await dlg.waitFor({ state: 'visible', timeout: 3000 });
		await page.waitForTimeout(300);
		if ((await page.evaluate(railBox))?.onTop) fail(where, 'the rail is above the confirm sheet');
		await page.keyboard.press('Escape');
		await dlg.waitFor({ state: 'detached', timeout: 3000 });
		// Reduce Transparency: the pill goes opaque with every other glass surface. The
		// alpha is parsed (rgb() is opaque, rgba() must say 1), and the pill must be
		// translucent glass to begin with, or this proves nothing.
		const pillLook = () =>
			page.evaluate(() => {
				const pill = document.querySelector('.status-rail-pill');
				if (!pill) return null;
				const s = getComputedStyle(pill);
				const parts = /rgba?\(([^)]+)\)/.exec(s.backgroundColor)?.[1].split(/[ ,/]+/).filter(Boolean) ?? [];
				return {
					bg: s.backgroundColor,
					alpha: parts.length > 3 ? Number(parts[3]) : parts.length === 3 ? 1 : null,
					blur: s.backdropFilter || s.webkitBackdropFilter || 'none',
					rt: matchMedia('(prefers-reduced-transparency: reduce)').matches
				};
			});
		const glassy = await pillLook();
		if (!glassy || !(glassy.alpha < 1)) fail(where, `the pill is not translucent glass to begin with (${glassy?.bg})`);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
		const rt = await pillLook();
		if (!rt) fail(where, 'no pill to check under Reduce Transparency');
		else if (!rt.rt) fail(where, 'the browser did not take the Reduce Transparency emulation');
		else if (rt.alpha !== 1 || (rt.blur && rt.blur !== 'none'))
			fail(where, `pill under Reduce Transparency: background ${rt.bg}, backdrop ${rt.blur} — want opaque, no blur`);
		await cdp.send('Emulation.setEmulatedMedia', { features: [] });
		// With a keyboard up the rail stays behind it. A field in focus is the signal that
		// works on the Duo (its keyboard fired no visualViewport event in the simulator);
		// data-kb, set from the visual viewport where it does fire, also hides it.
		const railVisible = () => page.evaluate(() => { const n = document.querySelector('nav.status-rail'); return !!n && n.getBoundingClientRect().height > 0; });
		await page.evaluate(() => document.documentElement.setAttribute('data-kb', ''));
		if (await railVisible()) fail(where, 'the rail is showing over the keyboard (data-kb)');
		await page.evaluate(() => document.documentElement.removeAttribute('data-kb'));
		await go('/settings');
		await page.getByLabel('Default rest, minutes and seconds').focus();
		await page.waitForTimeout(100);
		if (await railVisible()) fail(where, 'the rail is showing with a field in focus (the keyboard)');
		await page.getByLabel('Default rest, minutes and seconds').blur();
		await page.waitForTimeout(100);
		if (!(await railVisible())) fail(where, 'the rail did not come back after the field lost focus');
		// A tap goes where it says, and the pill does not ride the screen-change slide.
		await go('/');
		await page.click('nav.status-rail a[aria-label="Trends"]');
		await page.waitForTimeout(60);
		const mid = await page.evaluate(railBox);
		if (!mid || Math.abs(mid.pill.left - p.left) > 0.5) fail(where, `pill moved during the screen change (${mid?.pill.left} vs ${p.left})`);
		await page.waitForURL('**/trends', { timeout: 5000 }).catch(() => {});
		if (!new URL(page.url()).pathname.endsWith('/trends')) fail(where, `Trends in the rail led to ${page.url()}`);
		// Live, with Home already open — every case above loads the page fresh, so this is
		// the only place the swap itself runs. The probes ARE the insets
		// ($lib/statusRail.svelte.ts), so an inline width stands in for an inset moving:
		// the column going to the top, flipping to the LEFT at the same size (a folded Duo
		// turned over — the reason there are two one-sided probes), and the fold widening
		// the window under the same page.
		if (c.name === 'duo-outer') {
			await go('/');
			const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
			const widths = (l, r) =>
				page.evaluate(([lw, rw]) => {
					document.querySelector('.inset-probe-left').style.width = lw;
					document.querySelector('.inset-probe-right').style.width = rw;
				}, [l, r]);
			const said = (r) => (r ? `rail at ${r.pill.left}–${r.pill.right}` : 'no rail');
			const steps = [];
			for (const [label, l, r, want] of [
				['column on top', '0px', '0px', false],
				['back on the right', '', '', true],
				['column flipped left', '84px', '0px', false],
				['back on the right', '', '', true]
			]) {
				await widths(l, r);
				await frames();
				const box = await page.evaluate(railBox);
				const t = await page.evaluate(homeTrio);
				if (!!box !== want) fail(`${where} live`, `${label}: ${said(box)}, want ${want ? 'the rail' : 'none'}`);
				if (t !== (want ? 0 : 3)) fail(`${where} live`, `${label}: Home shows ${t} header icons, want ${want ? 0 : 3}`);
				if (want && box && (Math.abs(box.pill.top - p.top) > 0.5 || Math.abs(box.pill.left - p.left) > 0.5))
					fail(`${where} live`, `${label}: rail at ${box.pill.left},${box.pill.top}, want ${p.left},${p.top}`);
				steps.push(`${label} → ${said(box)}, ${t} icons`);
			}
			await page.setViewportSize({ width: 951, height: 669 });
			await frames();
			const open = await page.evaluate(railBox);
			if (!open) fail(`${where} live`, 'the rail went away when the window unfolded');
			else if (Math.abs((open.pill.left + open.pill.right) / 2 - (951 - c.inset.right / 2)) > 0.5)
				fail(`${where} live`, `unfolded rail centred at ${(open.pill.left + open.pill.right) / 2}, want ${951 - c.inset.right / 2}`);
			steps.push(`unfolded → ${said(open)}`);
			console.log(`   ${c.name.padEnd(16)} live: ${steps.join('; ')}`);
		}
		// Last: no rail in the live workout (startWorkout clears and starts a quick log).
		await page.setViewportSize({ width: c.w, height: c.h });
		await startWorkout(page);
		if (await page.evaluate(railBox)) fail(`${where} /workout`, 'rail showing in the live workout');
		console.log(`   ${c.name.padEnd(16)} rail ${p.left}–${p.right} × ${p.top}–${p.bottom}, Home header icons ${trio}`);
		await ctx.close();
	}
	// ── The workout timer pill (WorkoutTimer.svelte, $lib/workoutTimer) ──────────────
	// The rail steps aside in the live workout; on the FOLDED Duo its column carries the
	// workout's timer instead: the clock and tally, the rest (+15, Skip → Undo), a timed
	// hold (Start, Cancel, Stop), and Done under the read-out in every state. It hangs
	// from the status items: inside the column, centred on the clock (not on the column),
	// its top at 252pt upright and 100pt on its side (678×466: the compact variant) in
	// every state — so nothing in it moves as it grows. It is clear of the clock and the
	// camera (columnFree) in EVERY state, including the tallest (a rest), and every text fits its tile at the largest text size. Clear of the
	// set table by ≥ 16pt, nothing drawn over it, hidden with a field in focus (the
	// keyboard), under the confirm sheet's scrim, opaque under Reduce Transparency.
	// Absent unfolded (the split), in the tabletop pose (its raised half has the rest),
	// on the open display turned upright and in Split View (the hinge is not 'closed'),
	// on a plain iPhone, and wherever the status column is not on the right. Folded is
	// the hinge's own report: <html data-hinge="closed"> ($lib/hinge).
	console.log('\n── workout timer pill');
	const TIMER_CASES = [
		{ name: 'duo-outer', w: 466, h: 678, foldable: true, hinge: 'closed', inset: DUO_RIGHT, pill: true },
		{ name: 'duo-outer-side', w: 678, h: 466, foldable: true, hinge: 'closed', inset: DUO_RIGHT, pill: true },
		{ name: 'duo-inner', w: 951, h: 669, foldable: true, hinge: 'open', inset: DUO_RIGHT, pill: false },
		{ name: 'duo-tabletop', w: 669, h: 951, foldable: true, hinge: 'partial', inset: DUO_RIGHT, pill: false },
		{ name: 'iphone-393', w: 393, h: 852, foldable: false, inset: { top: 59, right: 0, bottom: 34, left: 0 }, pill: false },
		{ name: 'duo-outer-top', w: 466, h: 678, foldable: true, hinge: 'closed', inset: { top: 82, right: 0, bottom: 34, left: 0 }, pill: false },
		{ name: 'duo-column-left', w: 678, h: 466, foldable: true, hinge: 'closed', inset: { top: 0, right: 0, bottom: 34, left: 84 }, pill: false },
		// open poses narrower than the split (unmeasured sizes): not folded, so no pill
		{ name: 'duo-turned', w: 669, h: 951, foldable: true, hinge: 'open', inset: DUO_RIGHT, pill: false },
		{ name: 'duo-split', w: 334, h: 951, foldable: true, hinge: 'open', inset: DUO_RIGHT, pill: false }
	];
	const timerBox = () => {
		const sec = document.querySelector('section.workout-timer');
		if (!sec) return null;
		const pill = sec.querySelector('.workout-timer-pill');
		const r = pill.getBoundingClientRect();
		// the stacking order itself: Chromium skips inert nodes when hit-testing, so inert
		// comes off for the measurement (iOS before 15.5 has no inert: z-order is all there is)
		const wasInert = sec.inert;
		sec.inert = false;
		const hit = r.height > 0 ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
		sec.inert = wasInert;
		const tables = [...document.querySelectorAll('.screen-split .settable')].map((t) => t.getBoundingClientRect().right);
		const s = getComputedStyle(pill);
		const parts = /rgba?\(([^)]+)\)/.exec(s.backgroundColor)?.[1].split(/[ ,/]+/).filter(Boolean) ?? [];
		return {
			nav: sec.tagName,
			label: sec.getAttribute('aria-label'),
			mode: pill.getAttribute('data-mode'),
			pill: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: r.height },
			buttons: [...pill.querySelectorAll('.workout-timer-btn')].map((b) => ({ label: b.getAttribute('aria-label'), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height })),
			mainTop: pill.querySelector('.workout-timer-main')?.getBoundingClientRect().top ?? null,
			gapLeft: pill.querySelector('.workout-timer-readout').getBoundingClientRect().left - r.left,
			gapRight: r.right - pill.querySelector('.workout-timer-readout').getBoundingClientRect().right,
			links: sec.querySelectorAll('a').length,
			onTop: !!hit && sec.contains(hit),
			tableRight: tables.length ? Math.max(...tables) : null,
			alpha: parts.length > 3 ? Number(parts[3]) : parts.length === 3 ? 1 : null,
			blur: s.backdropFilter || s.webkitBackdropFilter || 'none',
			marked: document.documentElement.hasAttribute('data-timer-pill')
		};
	};
	/** A quick log of a lift then a timed hold, so every state can be reached in order. */
	async function startTimerWorkout(page) {
		await page.goto(base + '/', { waitUntil: 'networkidle' });
		await page.getByRole('button', { name: /Shoulder Core/ }).first().waitFor({ timeout: 20000 });
		await page.evaluate(() => localStorage.removeItem('buffy:activeWorkout'));
		await page.reload({ waitUntil: 'networkidle' });
		await page.getByRole('button', { name: /Quick log a workout/ }).click();
		for (const name of [/Dumbbell Bicep Curl/, /Plank/]) {
			await page.getByRole('button', { name: /Add exercise/ }).click();
			await page.getByRole('button', { name }).first().click();
			await page.waitForURL(/\/workout$/);
		}
		await page.waitForTimeout(500);
	}
	for (const c of TIMER_CASES) {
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
		page.on('pageerror', (e) => fail(`timer ${c.name} pageerror`, e.message));
		const where = `timer ${c.name}`;
		await startTimerWorkout(page);
		const first = await page.evaluate(timerBox);
		if (!c.pill) {
			if (first) fail(where, 'a timer pill where there must be none');
			if (await page.evaluate(() => document.documentElement.hasAttribute('data-timer-pill'))) fail(where, 'data-timer-pill set with no pill');
			console.log(`   ${c.name.padEnd(16)} no pill`);
			await ctx.close();
			continue;
		}
		if (!first) {
			fail(where, 'no timer pill on the folded Duo');
			await ctx.close();
			continue;
		}
		if (first.nav !== 'SECTION' || first.label !== 'Timer') fail(where, `the pill is a <${first.nav}> labelled ${first.label}, want <section aria-label="Timer">`);
		if (first.links) fail(where, `${first.links} link(s) in the pill — it must never navigate`);
		if (!first.marked) fail(where, 'data-timer-pill missing while the pill shows');
		if (await page.evaluate(() => !!document.querySelector('nav.status-rail'))) fail(where, 'the rail is up in the live workout');
		const colLeft = c.w - c.inset.right;
		const heights = [];
		let mainTop = null;
		const checkGeometry = async (state) => {
			const b = await page.evaluate(timerBox);
			const at = `${where} [${state}]`;
			if (!b) return fail(at, 'no pill');
			const p = b.pill;
			heights.push(`${state} ${Math.round(p.h)}`);
			await page.screenshot({ path: join(OUT, `timer-${c.name}-${heights.length}-${state}.png`) });
			if (p.left < colLeft - 0.5 || p.right > c.w + 0.5) fail(at, `pill ${p.left}–${p.right} outside the status column ${colLeft}–${c.w}`);
			const centre = (colLeft + c.w) / 2 - STATUS_CENTRE_OFFSET;
			if (Math.abs((p.left + p.right) / 2 - centre) > 0.5) fail(at, `pill centred at ${(p.left + p.right) / 2}, want the clock's centre ${centre}`);
			const hangs = onSide(c) ? HANGS_ON_SIDE : 252;
			const [freeTop, freeBottom] = columnFree(c);
			if (Math.abs(p.top - hangs) > 0.5) fail(at, `pill top at ${p.top}, want ${hangs} in every state`);
			if (p.top < freeTop || p.bottom > freeBottom) fail(at, `pill ${p.top}–${p.bottom}, over the clock, the camera or the home indicator (free: ${freeTop}–${freeBottom})`);
			// …and so does the main button (Done / Start / Stop): the thumb's one spot
			if (b.mainTop != null) {
				mainTop ??= b.mainTop;
				if (Math.abs(b.mainTop - mainTop) > 0.5) fail(at, `the main button moved to ${b.mainTop}, was at ${mainTop}`);
			}
			// the tiles sit centred in the pill, not hanging out of its padding
			if (Math.abs(b.gapLeft - b.gapRight) > 0.5) fail(at, `tiles off centre: ${b.gapLeft}pt left, ${b.gapRight}pt right`);
			// the text fits, at the usual size and at the largest: this state's words, and the
			// longest digits there can be
			const tight = await page.evaluate(() => {
				const root = document.documentElement;
				const was = root.style.getPropertyValue('--dt-table');
				const out = [];
				for (const dt of [was, '20px']) {
					if (dt) root.style.setProperty('--dt-table', dt);
					const pill = document.querySelector('.workout-timer-pill');
					const check = (el, tag) => {
						const r = document.createRange();
						r.selectNodeContents(el);
						const w = r.getBoundingClientRect().width;
						if (w > 60) out.push(`${tag} ${w.toFixed(1)}pt wide at --dt-table ${dt || 'default'}`);
					};
					for (const el of pill.querySelectorAll('.wt-cap, .wt-digits, .wt-sub, .wt-btn-text, .wt-btn-num, .wt-btn-sub')) check(el, `“${el.textContent}”`);
					const probe = pill.querySelector('.wt-digits').cloneNode();
					pill.querySelector('.workout-timer-readout').appendChild(probe);
					for (const [text, cls] of [['0:48', 'wt-digits'], ['12:04', 'wt-digits is-mid'], ['1:02:03', 'wt-digits is-long'], ['911 h', 'wt-digits is-mid'], ['24/24', 'wt-sub wt-tally']]) {
						probe.className = cls;
						probe.textContent = text;
						check(probe, `“${text}”`);
					}
					probe.remove();
					const h = pill.getBoundingClientRect();
					out.push({ top: h.top, bottom: h.bottom });
				}
				if (was) root.style.setProperty('--dt-table', was);
				else root.style.removeProperty('--dt-table');
				return out;
			});
			for (const t of tight) {
				if (typeof t === 'string') fail(at, `text too wide for the tile: ${t}`);
				else if (t.top < freeTop || t.bottom > freeBottom) fail(at, `at the largest text the pill runs ${t.top}–${t.bottom}`);
			}
			if (b.tableRight == null) fail(at, 'no set table to measure against');
			else if (p.left - b.tableRight < 16) fail(at, `pill ${(p.left - b.tableRight).toFixed(1)}pt from the set table (want ≥ 16)`);
			for (const btn of b.buttons) if (btn.w < 43.5 || btn.h < 43.5) fail(at, `${btn.label} is ${btn.w}×${btn.h}, want 44pt`);
			if (!b.onTop) fail(at, 'something is drawn over the pill');
			if (b.mode !== state) fail(at, `pill in mode ${b.mode}, want ${state}`);
			return b;
		};
		const pillBtn = (name) => page.locator('section.workout-timer').getByRole('button', { name });
		const lifting = await checkGeometry('lifting');
		const hasDone = (b) => !!b && b.buttons.some((x) => /^Done, /.test(x.label));
		if (!hasDone(lifting)) fail(`${where} [lifting]`, 'no Done button');
		// a rest: the read-out, Done for the next set, +15 and Skip
		await page.locator('tr.row-active .setcheck').click();
		await page.waitForTimeout(150);
		if (!hasDone(await checkGeometry('resting'))) fail(`${where} [resting]`, 'no Done while a rest runs');
		// …paused: Resume in +15's place
		await page.locator('.rest-banner').getByRole('button', { name: 'Pause rest timer' }).click();
		await page.waitForTimeout(150);
		await checkGeometry('resting');
		await pillBtn('Resume rest').click();
		await pillBtn('Skip rest').click();
		await page.waitForTimeout(150);
		await checkGeometry('lifting'); // with Undo
		// the rest of the curls, rests skipped: the plank is next — Start, and Skip's Undo
		for (let i = 0; i < 2; i++) {
			await page.locator('tr.row-active .setcheck').click();
			await pillBtn('Skip rest').click();
		}
		await page.waitForTimeout(150);
		const waiting = await checkGeometry('hold-ready');
		if (waiting && !waiting.buttons.some((b) => b.label === 'Undo skip')) fail(`${where} [hold-ready]`, 'Undo was not up');
		await pillBtn(/^Start hold, Plank/).click();
		await page.waitForTimeout(150);
		await checkGeometry('holding');
		// Hidden with a field in focus — the keyboard (data-typing; on the Duo the only signal).
		const pillVisible = () => page.evaluate(() => { const s = document.querySelector('section.workout-timer'); return !!s && s.getBoundingClientRect().height > 0; });
		await page.getByLabel('Set 1 reps').focus();
		await page.waitForTimeout(100);
		if (await pillVisible()) fail(where, 'the pill is showing with a field in focus (the keyboard)');
		await page.getByLabel('Set 1 reps').blur();
		await page.waitForTimeout(100);
		if (!(await pillVisible())) fail(where, 'the pill did not come back after the field lost focus');
		await pillBtn('Cancel hold').click();
		// Under the confirm sheet's scrim, and inert.
		await page.getByRole('button', { name: 'Discard workout' }).click();
		const dlg = page.locator('[role="alertdialog"]');
		await dlg.waitFor({ state: 'visible', timeout: 3000 });
		await page.waitForTimeout(400);
		const under = await page.evaluate(timerBox);
		if (under?.onTop) fail(where, 'the pill is above the confirm sheet');
		if (!(await page.evaluate(() => document.querySelector('section.workout-timer')?.hasAttribute('inert')))) fail(where, 'the pill is not inert under the confirm sheet');
		await page.keyboard.press('Escape');
		await dlg.waitFor({ state: 'detached', timeout: 3000 });
		// Reduce Transparency: opaque with every other glass surface — and glass to begin with.
		const glassy = await page.evaluate(timerBox);
		if (!glassy || !(glassy.alpha < 1)) fail(where, 'the pill is not translucent glass to begin with');
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
		const rt = await page.evaluate(timerBox);
		if (!rt) fail(where, 'no pill to check under Reduce Transparency');
		else if (rt.alpha !== 1 || (rt.blur && rt.blur !== 'none')) fail(where, `pill under Reduce Transparency: alpha ${rt.alpha}, backdrop ${rt.blur} — want opaque, no blur`);
		await cdp.send('Emulation.setEmulatedMedia', { features: [] });
		await page.screenshot({ path: join(OUT, `timer-${c.name}.png`) });
		// On the way to a new exercise (Add Exercise, Custom Exercise) it stays, in place:
		// the column went blank there on the user's Duo.
		for (const [route, go] of [
			['/picker', () => page.getByRole('button', { name: /Add exercise/ }).click()],
			['/exercise/new', () => page.getByRole('button', { name: /Create custom exercise/ }).click()]
		]) {
			await go();
			await page.waitForURL((u) => u.pathname.startsWith(route));
			await page.waitForTimeout(500);
			const b = await page.evaluate(timerBox);
			if (!b) fail(`${where} ${route}`, 'no timer on the way to a new exercise');
			else {
				if (Math.abs(b.pill.top - first.pill.top) > 0.5) fail(`${where} ${route}`, `pill top at ${b.pill.top}, on /workout ${first.pill.top}`);
				if (Math.abs(b.pill.left - first.pill.left) > 0.5) fail(`${where} ${route}`, `pill at ${b.pill.left}, on /workout ${first.pill.left}`);
				if (b.links) fail(`${where} ${route}`, 'a link in the pill');
				if (!b.onTop) fail(`${where} ${route}`, 'something is drawn over the pill');
				const past = await page.evaluate((left) => [...document.querySelectorAll('.screen-body .pad > *')].filter((e) => e.getBoundingClientRect().right > left).length, b.pill.left);
				if (past) fail(`${where} ${route}`, `${past} block(s) of the form run under the pill`);
			}
			await page.screenshot({ path: join(OUT, `timer-${c.name}-${route.replaceAll('/', '')}.png`) });
		}
		await page.goBack();
		await page.waitForURL(/picker/);
		await page.goBack();
		await page.waitForURL(/workout$/);
		await page.waitForTimeout(400);
		// Live: unfolding takes it away (the split), folding brings it back — no reload.
		if (c.name === 'duo-outer') {
			await page.setViewportSize({ width: 951, height: 669 });
			await page.waitForTimeout(300);
			if (await page.evaluate(timerBox)) fail(`${where} live`, 'the pill stayed up when the window unfolded into the split');
			await page.setViewportSize({ width: c.w, height: c.h });
			await page.waitForTimeout(300);
			if (!(await page.evaluate(timerBox))) fail(`${where} live`, 'the pill did not come back on folding');
		}
		console.log(`   ${c.name.padEnd(16)} pill ${first.pill.left}–${first.pill.right}, bottom ${first.pill.bottom}; heights ${heights.join(', ')}`);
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
console.log('\nduo layout: all viewports, the fold transition, the safe-area insets, the rail and the workout timer pill pass');
