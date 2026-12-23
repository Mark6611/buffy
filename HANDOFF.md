# Buffy / BuffUp — engineering handoff

Everything a new engineer (or a fresh Claude session) needs to be productive without
re-deriving it. Written 2026-09-07 at commit `da6f768`; the size figures were
re-counted on 2026-11-05 (branch `duo-sdk-27-2`). Every figure below was checked
against the repo, not estimated.

| | |
|---|---|
| **Local path** | `~/Desktop/buffy` (`/Users/kornkrankeeratitejakarn/Desktop/buffy`) |
| **GitHub** | https://github.com/Mark6611/buffy (public, `main`) |
| **App Store** | https://apps.apple.com/th/app/id6785999682 — listing **BuffUp**, home-screen name **Buffy**. The storefront-less URL 404s; the app is on the TH storefront. |
| **Web** | https://buffy-six.vercel.app (also hosts the Whoop OAuth functions in `api/`) |
| **Bundle / Team** | `com.mark.buffy` / `ZCS5Y23P62` · ASC app id `6785999682` |
| **Live now** | **1.4 (build 20)**, `READY_FOR_SALE` as of 2026-10-18. The next App Store version must be **1.5** |
| **Size** | `src/` is 15.3k lines / 101 files (13.7k of it in `routes` + `lib`) · 282 unit tests · 3 E2E specs, 12 cases |

What this app is: a **single-user, local-first** gym workout logger. The canonical
database is on-device IndexedDB; CloudKit is an opt-in mirror, not a backend. There is no
server, no account, no analytics.

---

## 1. Repository directory

```
~/Desktop/buffy
├── src/                               101 files, 15.3k lines
│   ├── routes/                        20 files, 3.7k lines — every screen
│   │   ├── +layout.svelte             app shell; on COLD LAUNCH from `/` only, redirects
│   │   │                              to /workout when one is live (deep links survive)
│   │   ├── +page.svelte               HOME: template cards, usage stats, one-tap start
│   │   ├── workout/                   THE screen — live logging, rest timer, spread chip
│   │   ├── picker/                    exercise picker (search + equipment chips)
│   │   ├── exercise/new/              custom exercise creation
│   │   ├── template/[id]/             view · edit/ · progression/
│   │   ├── history/                   list · [id]/ detail (+ lazy intensity backfill)
│   │   ├── trends/                    charts · backup/ · muscles/ · progression/
│   │   ├── quick/  settings/  privacy/  whoop/callback/
│   │
│   ├── lib/                           77 files, 10.0k lines
│   │   ├── db/                        >> THE BOUNDARY
│   │   │   ├── repository.ts          the ONLY storage interface (26 methods)
│   │   │   ├── dexie.ts               the IndexedDB implementation (schema v4)
│   │   │   ├── index.ts               singleton accessor — how callers get the repo
│   │   │   └── seed.ts                default catalog + templates
│   │   ├── stores/                    Svelte 5 runes state
│   │   │   ├── workout.svelte.ts      active-workout state machine (the big one)
│   │   │   ├── editor.svelte.ts       template draft editor
│   │   │   ├── settings.svelte.ts  recovery.svelte.ts  whoop.svelte.ts
│   │   ├── components/                13 components + charts/
│   │   ├── native.ts                  >> THE OTHER BOUNDARY — Capacitor access
│   │   │                              (one live exception, see section 2)
│   │   ├── hinge.ts                   iPhone Duo hinge → html[data-foldable] (trap 8)
│   │   ├── types.ts                   the data model (see section 3)
│   │   ├── progression.ts             double-progression + topCompletedLoad anchor
│   │   ├── exerciseSearch.ts          picker matching + filterCatalog (see section 5)
│   │   ├── templateSync.ts            push finished weights back to the template
│   │   ├── analytics.ts  compute.ts  templateStats.ts  widgetSync.ts  cloudSync.ts
│   │   ├── calories.ts  intensity.ts  sessionIntensity.ts  readiness.ts
│   │   ├── whoopMatch.ts  healthPrivacy.ts  plates.ts  format.ts  charts.ts
│   │   └── data.ts  historyFormat.ts  math.ts  id.ts  icons.ts  index.ts
│   ├── app.css                        the entire design system (tokens, Dynamic Type) — 1.5k lines
│   └── service-worker.ts  app.html  app.d.ts
│
├── ios/App/                           Capacitor shell (Xcode project)
│   ├── App/                           5 Capacitor plugins — CloudSync, Health,
│   │                                  RestActivity, WidgetData, Hinge (iPhone Duo)
│   │                                  — plus AppDelegate, SceneDelegate and
│   │                                  ViewController (which registers them)
│   ├── RestWidget/                    home-screen widget + Live Activity
│   ├── Shared/                        app-to-widget shared code (App Group)
│   ├── CapApp-SPM/                    Capacitor's Swift package shim
│   └── App.xcodeproj                  >> MARKETING_VERSION appears 4x (see section 5)
│
├── native-pilot/                      standalone SwiftUI pilot — NOT shipped (section 7)
├── api/whoop/                         Vercel functions: config.ts, token.ts (OAuth)
├── e2e/                               fresh.ts (shared preamble) + workout.spec + picker.spec + layout-a11y.spec
├── scripts/                           see section 4
├── static/                            PWA manifest, icon, robots.txt
├── assets/                            Capacitor icon + splash sources
├── docs/screenshots/                  README images
├── .github/workflows/ci.yml           CI (see section 4)
├── appstore-screenshots-6.5/          1242x2688 — the submitted iPhone set (gitignored)
├── appstore-screenshots-ipad13/       2048x2732 — the submitted iPad set (gitignored)
├── appstore-screenshots/              STALE 6.9-inch set, unreferenced (section 7)
└── CLAUDE.md  README.md  HANDOFF.md  UAT-*.md  APP-STORE-SUBMISSION.md
```

---

## 2. Two architectural boundaries

1. **All storage goes through `src/lib/db/repository.ts`** (26 methods). Components and
   stores never import Dexie; they get the singleton from `db/index.ts`. This boundary
   is clean — verified, no direct Dexie imports outside `db/`.

2. **Native access goes through `src/lib/native.ts`** — with **one live exception you
   need to know about**: `src/lib/stores/whoop.svelte.ts` imports Capacitor directly at
   two sites, `@capacitor/preferences` (line 61) and `CapacitorHttp` from
   `@capacitor/core` (line 194). Note `native.ts` already exports a `nativeHttpGet`
   wrapper, so the second one is duplicated rather than necessary. Treat this as a
   cleanup candidate, not a pattern to copy.

Swift plugins live in `ios/App/App/*.swift` and must be registered in `ViewController`.

Consequence worth knowing: `npm run dev` gives you the whole app in a browser. You only
need Xcode for the widget, Live Activity, HealthKit and CloudKit paths.

---

## 3. Data model (`src/lib/types.ts`)

`Exercise` produces `Template` (`TemplateExercise` + `PlannedSet` + `SupersetGroup`),
which produces `WorkoutSession` (`LoggedExercise` + `LoggedSet`), plus `Settings` and
`BodyWeightEntry`.

Rules that are load-bearing:

- **A completed set is a record, not a plan.** Nothing rewrites a set with `completed:
  true` — the spread chip, the mid-workout primer and template sync all skip them.
- Sessions reach the repository **only on finish()**. An in-progress workout lives in
  `localStorage` under `buffy:activeWorkout` so a killed WebView resumes exactly.
- The rest timer is **wall-clock derived** (`restStartedAtMs` + `nowMs`), never
  tick-accumulated — iOS freezes JS timers when suspended.
- **Dexie is at schema v4.** Any field rename in `types.ts` needs a `version(n).stores()`
  **plus an `upgrade()` in the same commit** — shipped sync has broken twice without it.
- Body weight is **local-only** health data: never synced, hard-deleted (5.1.3(ii)).

---

## 4. Commands and tooling

```bash
npm run dev          # browser, full app
npm run check        # svelte-check — 467 files, must be 0 errors
npm test             # vitest — 282 unit tests
npm run test:e2e     # Playwright, Chromium + WebKit; CI=1 runs it against the PRODUCTION build
npm run build:ios    # BUILD_TARGET=capacitor vite build -> build/
npm run ios:open     # Xcode
```

`scripts/`:

| Script | What it does |
|---|---|
| `ship.sh` | **The** TestFlight pipeline: refuses uncommitted work, then unit tests, type check, E2E in both engines, preflight, CSS, Duo and accessibility gates, signed archive, entitlement check, upload, tester group, commit the bump. Run it **unpiped** (see section 5). |
| `asc-preflight.mjs [build] [--strict]` | Answers "can I ship right now?" *before* the 15-minute archive. `--strict` for App Store runs: also release notes, screenshots, attached build and age-rating answers (`listing-checks.mjs`). |
| `asc-api.mjs` | Minimal ASC REST client (ES256 JWT). `GET/POST/PATCH <path> [json]`. |
| `asc-screenshots.mjs <locId> [--replace]` | Uploads the two screenshot sets. `--replace` is required for a new version, because ASC carries the old images forward. |
| `gen-shots.mjs` | Regenerates all 12 App Store screenshots from a seeded production build. |
| `verify-bundle-css.mjs` | Gates the BUILT CSS: no media range syntax, paired `backdrop-filter`, guarded `color-mix()`. Runs before every archive and in CI. |
| `verify-*.mjs` | Accessibility gates: contrast, hit targets, semantics, Dynamic Type, bottom-bar spacing. `ship.sh` runs all of them. `verify-duo-layout.mjs` drives the iPhone Duo's viewports and the fold transition (needs `npm run build:ios` first). |

CI (`.github/workflows/ci.yml`) runs check + unit + build, and E2E in a second job.

---

## 5. Traps that have already cost real time

1. **Mixed OR/AND logic is unsafe in `.svelte` and `.svelte.ts` files.** The production
   bundle strips the grouping parentheses, so `(a || b) && c` ships as `a || (b && c)`.
   Verified 2026-09-05 to be **Rolldown's handling of vite-plugin-svelte output** — not
   Svelte's compiler, not the minifier; identical shapes in plain `.ts` keep their
   parens. Has shipped four bugs, most recently a picker search that silently did
   nothing. **Put such logic in a plain `.ts` module or write it as statements.** Sweep
   with a grep over `src` limited to `*.svelte` and `*.svelte.ts`, looking for a
   parenthesised OR adjacent to an AND. Unit tests cannot see this — only a
   production-bundle E2E can.
2. **Never gate a ship on a piped command.** A pipeline reports the *last* command's exit
   code; that shipped a bricked build once. Redirect to a log and echo `$?` instead.
3. **A LIVE marketing version blocks even TestFlight uploads** (Apple error 90062).
   Bumping only the build number is not enough. `asc-preflight.mjs` now blocks this
   before the archive.
4. **`MARKETING_VERSION` appears 4x in the pbxproj** — App and RestWidget, Debug and
   Release. Xcode's General tab bumps only two of them.
5. **ASC carries screenshots forward silently.** Filenames repeat, so the only proof you
   shipped the right images is comparing `sourceFileChecksum` against the local files.
6. **Confirm TestFlight state via `buildBetaDetail`**, not the build's `betaGroups`
   relationship — the latter reads "(none)" even for builds that are demonstrably
   distributed.
7. **Pinch-zoom is disabled app-wide** by Capacitor (`zoomingEnabled` defaults to NO), so
   never claim it works. Re-enabling it is a real WCAG 1.4.4 question and a
   `capacitor.config.ts` change.
8. **iPhone Duo is two displays and a continuous resize — and it opens LANDSCAPE.**
   Measured on the iOS 27.2 Duo simulator (Xcode 27.2, 2026-11-05) with a 27.2-SDK
   build: closed = outer 466x678pt; open, or partially open past the swap angle =
   inner **951x669pt with the hinge down the middle**; 669x951 would be the
   open-and-turned pose (inferred, not run). The October layout work assumed the
   reverse, so unfolded the
   app floated its 440px iPad column across the hinge. Fixed with
   `ios/App/App/HingePlugin.swift` (UIHingeInteraction, iOS 27.1+) → `src/lib/hinge.ts`
   → `html[data-foldable]`, under which app.css applies the fill-band rules: the Duo
   fills in every pose, iPad/desktop/iPhone landscape still float. CSS alone cannot do
   it — WKWebView on 27.2 has no viewport-segments or `navigator.devicePosture`
   (measured). The attribute is "has a hinge", never "is open": status and resize land
   a beat apart mid-fold, and an open/closed switch flashed the 440px column. Safe
   areas measured: 84pt right + 34pt bottom (the status column), and on the outer
   display sometimes 82pt top + 0 right instead. `.screen`, `.sheet` and `.actionbar`
   each inset left and right **independently** and **only where the column fills** —
   a centred column clears any inset, and insetting there squeezed iPhone landscape
   to ~322px. (`.actionbar` was missed at first: the pre-ship review found its buttons
   68pt inside the status column on both Duo displays.) Nothing caches the viewport,
   so folding just reflows (seen live on the simulator: no reload, process alive).
   `scripts/verify-duo-layout.mjs` is the fast check and `scripts/ship.sh` runs it:
   the measured numbers plus two unmeasured stress poses (turned, Split View); it
   simulates insets by rewriting `env()` in the served CSS, because Chromium reports
   them all as 0, and sets data-foldable itself, so the native timing is pinned only
   by `src/lib/hinge.test.ts` and the on-device check. Running the real simulator:
   CLAUDE.md, Layout section (Device Hub poses, the 27.2 runtime, `simctl io` gotchas).
10. **The minifier silently broke iOS 15–16.3.** Vite's Lightning CSS pass rewrote
   `(max-width: …)` into range syntax `(width<=…)`, which Safari < 16.4 cannot parse —
   so the input focus-zoom guard was off there in every build through 1.4, and the
   `oklch()` colour tokens were invalid on iOS 15.0–15.3. Fixed by pinning
   `build.cssTarget` to the iOS 15 floor (1.5 onward): range syntax is lowered and the
   tokens gain hex fallbacks plus an `@supports` `lab()` layer, pixel-identical on
   current iOS. `scripts/verify-bundle-css.mjs` gates every ship and CI run.
9. **Building with Xcode 27 crashed the app at launch on iOS 27 — the fix is in, keep
   it.** UIKit requires the UIScene lifecycle for apps built with the iOS 27 SDK and
   traps otherwise (~6s in, SIGTRAP). Apple gates it on the SDK the app was built
   with, so the shipped SDK-26 builds (19, 20) should be unaffected on iOS 27 — that is
   inferred from Apple's wording plus the SDK-27 binary running fine on iOS 26.5, NOT
   re-run on an iOS 27 simulator (no SDK-26 build exists on disk any more). Every
   Xcode 27 build, by contrast, was dead on arrival. Adopted via Capacitor 8.5. The
   window comes from `Main.storyboard` (UIKit builds it before the scene delegate runs,
   rooted at `ViewController`, where the five app-local plugins are registered — the
   same path every shipped build used); `SceneDelegate` only builds one in code as a
   fallback. **Never adopt Capacitor's template body** there: it builds a second window
   with a plain `CAPBridgeViewController()`, dropping all five plugins and orphaning the
   storyboard's instance. Verified by measuring which path runs (a temporary probe:
   window already set, root `ViewController`) and by polling the final build's process
   well past the ~6s trap window on iOS 27.0 and 26.5, with the home screen rendered.

---

## 6. Shipping

**TestFlight:** commit everything (it refuses to start otherwise), then run
`scripts/ship.sh` unpiped. It computes the next build number, hard-fails on any gate, and
commits the bump itself.

**App Store:** run `node scripts/asc-preflight.mjs` (plain) first: it says what is missing.
Then via `asc-api.mjs`: create the `appStoreVersion`, `PATCH .../relationships/build`, set
`whatsNew` on the en-US localization (the text is in `docs/release-notes/<version>.txt`),
answer any new age-rating question, handle screenshots (carry forward only if no
screenshotted screen changed, and verify checksums). Now `asc-preflight.mjs --strict` must
say "Clear to submit"; before the version exists it cannot. Only then create a
`reviewSubmission`, add a `reviewSubmissionItem` and PATCH `submitted: true`. If the first
attempt errors it can leave an **empty stuck draft submission** — delete it before retrying.

---

## 7. State of play

**Done and live:** 1.0 through 1.4 on the App Store (1.4 confirmed `READY_FOR_SALE`
2026-10-18). 1.4 fixed the picker search 1.3 shipped broken, plus two other paren-drop
sites, and prefills a mid-workout exercise's weight from your last session.

**Built but not shipped:** the iPhone Duo work — the web layer (`fb1d047`), the iOS 27
scene-lifecycle fix (trap 9), and (branch `duo-sdk-27-2`, 2026-11-05) the 27.2-SDK
pass: verified on the real Duo simulator folded and unfolded, the HingePlugin fill
for the unfolded pose (trap 8), and the status-bar glyph fix. Built with Xcode 27.2.
The next build containing them must be **1.5**: 1.4 is
approved, so Apple rejects any further 1.4 upload (trap 3). **Ship it from a clean
checkout, not `~/Desktop/buffy`:** that checkout carries uncommitted work-in-progress
from September (session-edit conflict handling, backup-replace safety, ~18 files), and
`scripts/ship.sh` built whatever was in the working tree (it refuses uncommitted work since
2026-12-23). Commit or stash it first, or ship from a fresh worktree of `main`.

**Open items:**

- **iPhone Duo — verified on the simulator, including a hinge-less iOS 27.2 iPhone;
  ready to ship as 1.5.** Built
  with Xcode 27.2 / the iOS 27.2 SDK and run on the iPhone Duo simulator (iOS 27.2
  runtime): launches and stays up on both displays, runs natively (no compatibility
  window), fills the outer display (466pt) and — via HingePlugin, trap 8 — the
  unfolded inner one (951pt), and reflows live through closed → open → partially
  open → closed without a reload. The same build launches and stays up on an iOS 26.5
  iPhone 17 Pro (where the plugin is a no-op: no UIHingeInteraction before 27.1). The
  status-bar fix (below) is confirmed on both Duo displays and that iPhone. On a
  hinge-less iPhone 18 Pro on the generic iOS 27.2 runtime (2026-11-06, build of
  `97c9cfa`) — the one configuration where UIHingeInteraction installs with no hinge —
  native answered `getState` with `{"state":"none"}`, `data-foldable` was never set
  (0 of 29 probe readings), the column filled the 402pt portrait viewport, the status
  bar was dark, and the app stayed up 9+ minutes with no crash report. (Simulator
  notes: the first iOS 27.2 iPhone device could not install apps after its first
  boot — a fresh device worked; and with two simulators booted the Mac's load average
  hit ~600, so WebKit's processes took 20–30s to launch and the first page load took
  ~8 minutes. Slow, not broken.) iOS 27.0 was not run: the hinge API needs 27.1, so
  the plugin returns early there, the same path as the iOS 26.5 run. **Not yet
  checked on the simulator:** iPhone landscape (gate only), Split View
  sizes on the unfolded display (they need a second app; the gate uses 334pt), the
  open-and-turned pose (669x951 — gate only), and a `buffy://` URL-scheme open on iOS
  27 (Whoop's OAuth return; the scene path is Capacitor's own `SceneDelegateProxy`).
  **Screenshots:** `appstore-screenshots-duo-inner/` was generated at 2007x2853, the
  TURNED pose; the default unfolded pose is 2853x2007 landscape — regenerate if Apple's
  Duo display types turn out to want landscape, and set data-foldable when you do
  (`gen-shots.mjs` has the note): a 951-wide render without it captures the floating
  440px column. ASC does not accept Duo screenshot
  uploads yet ("later this year") — `asc-screenshots.mjs` has the note.
- **Status bar glyphs: fixed on `duo-sdk-27-2`** (`Style.Dark` → `Style.Light` in
  `setupNativeChrome()`; Capacitor names the style after the background, so `Dark`
  meant white glyphs on the #faf8f4 paper since June). Confirmed by screenshot: the
  status column on both Duo displays, and the status bar of the iOS 26.5 iPhone 17
  Pro. The edit is on line ~38 of `src/lib/native.ts`,
  clear of the uncommitted WIP hunks in that file on the main checkout.
- **If App Store Connect ever returns 403 `FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED`,**
  Apple has updated the Developer Program License Agreement (it happened Oct 2026 and
  blocked all shipping for ~2 weeks). It is accepted at developer.apple.com/account →
  "Review agreement" → **Agree** — not in App Store Connect's Agreements page, which only
  shows a banner. Only the Account Holder can do it; an agent should not click a legal
  agreement.

- **Dynamic Type has never had its on-device XXXL/AX pass**, though it is now live in
  1.3. If a version is ever rejected on layout, look there first.
- The `whoop.svelte.ts` Capacitor imports bypass the `native.ts` boundary (section 2).
  One of the two duplicates an existing wrapper.
- `native-pilot/` is a **2-screen SwiftUI experiment, not a product direction.** It
  proved the double-tap-zoom fix did not need a rewrite (one CSS line did it). Its own
  README has the honest cost list. Delete it freely if it stops earning its keep.
- **Both UAT docs are stale.** `UAT-NATIVE.md`'s header still says build 6 / 52 tests
  though its body runs through build 13; `UAT-REPORT.md` is a 2026-06-03 browser-only
  pass against a dev server. Read both as history, not status.
- `appstore-screenshots/` in the repo root is a **stale 6.9-inch set** (1320x2868) that
  nothing references — the live sets are `-6.5` and `-ipad13`. Untracked; safe to delete.

**Conventions:** plain commit messages, no AI attribution. Comments explain *why*,
especially where the code looks odd on purpose — most of those comments are load-bearing
records of a bug that already shipped once.
