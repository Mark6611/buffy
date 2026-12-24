# Buffy — project conventions

Personal single-user workout tracker. SvelteKit 5 (runes) + Capacitor iOS (TestFlight
listing "BuffUp", bundle `com.mark.buffy`, team `ZCS5Y23P62`) + Vercel web deploy
(buffy-six.vercel.app — the `api/` dir there also hosts the Whoop OAuth functions).
Local-first: the canonical database is on-device IndexedDB; CloudKit is an opt-in mirror.

## Architecture boundaries
- ALL storage access goes through `src/lib/db/repository.ts`. Components/stores never
  import Dexie directly. The Dexie implementation is `src/lib/db/dexie.ts`.
- ALL native access goes through `src/lib/native.ts` (thin wrappers, `isNative` guards,
  web fallbacks). Swift plugins live in `ios/App/App/*.swift` and MUST be registered in
  `ViewController.swift` (SPM setup doesn't auto-discover them).
- Pure logic lives in framework-free `src/lib/*.ts` modules with colocated `*.test.ts`
  (vitest). If it can be a pure function, it must be — that's what makes it testable.

## Data model rules
- Timestamps are ISO strings, never `Date` objects. Weight is kg, fixed.
- Computed values are derived at read time, never stored — EXCEPT externally-measured
  data (session `intensity`, `whoop`, `calories`), which can't be re-derived and is
  stored with provenance.
- Deletes are TOMBSTONES (`deletedAt`), never row removals — hard deletes resurrect
  through CloudKit sync. Lists filter tombstones; only `listXForSync` sees them.
- `updatedAt` is stamped centrally by the repository on every `upsertX`. Records pulled
  from sync go through `applySyncedX` (preserves stamps, write-if-strictly-newer).
- Dexie schema: NEVER edit an existing `.version()` block — append a new one with
  `.upgrade()` for backfills.

## Auto-progression (the "next target")
- A template exercise gets one target PER SET (`Suggestion.nextSets`, `progression.ts`);
  only an exercise added mid-workout still gets the exercise-wide `nextWeight` /
  `nextReps` / `nextDurationSec`. Any reader of a `Suggestion` must handle both —
  `nextTargetLabel` read only the old fields and the history tile silently vanished.
- Each set builds on what was LIFTED at its own index, with the plan as the floor
  (plan 80, lifted 85 for every rep → 87.5). The plan wins outright only when its
  targets were edited by hand after that session: the template editor stamps
  `TemplateExercise.targetsEditedAt` on save, and a later stamp means "new plan, taken
  as written, nothing added". The post-workout template syncs do not stamp it.
- **The step comes from `weightStepFor(ex, settings.current.increments)`** (`$lib/weightStep`)
  and nowhere else: barbell, dumbbell and machine take the step in Settings, every other
  kind its own `weightStep`. Every caller of `computeSuggestion`, `warmupLadder` and
  `withWarmupLadder` passes the increments. A set's weight is shown with `exactKg`
  (41.25), never `kg()`, which keeps one decimal and is for body weight and the like.
- `workout.suggestions` is an ARRAY parallel to `session.exercises` (like `meta` and
  `plannedRest`), not a map by exercise id: a template can hold an exercise twice.
- Finished sessions hold only completed sets, each keeping its `set.index` (finish()
  prunes, the history editor drops what was unticked). Pair logged sets to planned
  sets by index (`loggedSetAt`), never by array position.

## Warm-up sets
- A planned or logged set can be `kind: 'warmup'` (`$lib/setKind.ts`). It is shown where
  the workout is shown (marked "W") and takes its time, but it is not TRAINING: anything
  that measures training must go through `workSets()` / `isWarmup()` — progression,
  volume, set counts, records and estimated max, the exercise history. A new reader of
  `LoggedSet` that filters on `completed` alone is counting warm-ups.
- Working sets are numbered among themselves (`setNames`): with two warm-ups, the first
  real set is still "Set 1" in what is shown AND in every aria-label. A list with no
  warm-ups is numbered exactly as before.
- A planned warm-up is a row in `Suggestion.nextSets` like any other (flagged
  `warmup: true`) so its cell is filled, but it never takes part in "hit", never gets the
  step, and is left out of the target labels. One exercise-wide weight (`nextWeight`,
  `primeFromLast`, typed-weight propagation) is never written onto a warm-up row.
- `kind` is absent — not `undefined` — on a working set (`setWarmup` deletes the key),
  and it is a union so a drop set or a set to failure can join it later.
- Pair logged sets with planned rows ONLY through `pairWithPlan` (setKind.ts): by
  `set.index` for a workout run against this layout (so a skipped middle set leaves its
  row empty instead of shifting the next one up), in order within each kind when it was
  not — a template that has since gained a ladder, a row removed mid-workout, a session
  from another template. A warm-up never pairs with a working row. Raw `sets[i]` or
  `find(index === i)` against a plan reads warm-ups as working sets.
- Adding or changing warm-ups is not "a new plan": `targetsEditedAt` is stamped from the
  WORKING rows only, or a new ladder would throw away the step the last workout earned.
- "Update weights only" never changes which sets are warm-ups; that is structure, and
  "Update whole template" carries it. A planned warm-up that was skipped is not a
  difference worth a sync sheet.
- The ladder (`warmupLadder`) is offered in the TEMPLATE editor only. Mid-workout a set
  can be marked, but not inserted.
- A warm-up is SKIPPED once a working set after it in the same exercise is done
  (`isSkippedWarmup`, setKind.ts): `nextUp` / `firstIncomplete`, `nextOpenSet` and
  `upcomingSets` step over it, so the row highlight, the Lock Screen's Done and the
  status-column timer agree (a Done after skipped warm-ups used to log the warm-up).

## Gyms
- A gym is a NAME on a template and on a session (`gym?: string`) — no gym table, no
  id, nothing new in iCloud sync. `$lib/gyms.ts` is the whole model: `gymKey` compares
  names without regard to case or spacing, `knownGyms` derives the list at read time,
  and a rename is a rewrite of the records that carry the name (`repository.renameGym`).
- Only LOADED machine and cable exercises are tied to a gym (`isGymScoped`: machine or
  cable, weight × reps, not bodyweight): their "last time", next target and history
  come from sessions at the workout's gym. Free weights, bodyweight, holds and cardio
  keep one history everywhere. A workout with no gym behaves exactly as before gyms
  existed — never make the gym a requirement.
- A session that names NO gym is "unknown", not "elsewhere": it counts at whatever gym
  the workout is at (the repository's `{ gym }` lookup and the history pane's "This
  gym" both include it). Only a session naming a DIFFERENT gym is another gym's.
  Treating untagged as elsewhere made targets stale the moment one template was tagged.
- Always get "last time" through `lastTimeFor` (gyms.ts), not by calling
  `repo.lastSessionForExercise` directly: it applies the per-gym rule and reports
  `elsewhere` (only ever done at another gym: its numbers are where to START and
  nothing is added).
- A template's planned WEIGHTS belong to the template's own gym. At another gym they
  are not a floor for the suggestion and are never overwritten by a sync
  (`planWeightsApply`, `weightsAreForeign` in templateSync.ts). Reps, holds and rest are
  the routine and apply everywhere.
- `workout.setGym()` re-reads only gym-scoped exercises and re-fills their rows the way
  the workout was STARTED: no step after a plain Start (the step is only offered), the
  step after "Accept all & Start". It never touches a logged set, an exercise that
  already has one, a cell the user typed in (`autoWeight` tracks what the store wrote),
  or the same exercise appearing twice (the plan pairing is not certain). A quick log
  starts with no gym — an inherited one silently mis-files a session.
- A template's FIRST gym tags its untagged past sessions (`tagTemplateSessions`). Moving
  a template from one gym to another does not, and by default clears its gym-scoped
  planned weights and re-primes them from the new gym (`editor.resetGymWeights`).

## Supersets: rest after each round
- A superset runs in rounds (A1 → B1 → A2 → B2; warm-ups first) and RESTS AFTER EACH
  ROUND, not between its exercises — how the user trains (asked for 2026-12-06). Nothing
  to set up: grouping is enough. All of it lives in `$lib/workoutOrder.ts`:
  - `restSource` — the rest after a round is the one planned on the round's LAST
    exercise WITH A REST FIELD (`holdsRest`: not cardio — a lift + rower superset rests
    as planned on the lift), whichever member finishes the round. Every caller passes
    that predicate from its own exercise records. The others' planned rests are unused:
    the editor and the logger show "—" there (`restsMidRound`), the duration estimate
    counts none, and the template page says "rest X after each round".
  - "Replace template with this workout" writes no rest TAKEN, in a superset or out of
    one — see "A template keeps PLANNED rests" under Production polish rules.
  - An exercise the catalog no longer has is skipped by the workout, so the estimate
    and the template page leave it out of the rounds too.
  - `continuesRound` — no timer when a partner still owes this round AND no earlier
    round is open. The second half is what keeps straight sets (A1, A2, A3 before any
    B) resting: only A1 goes straight on. Build 12 dropped mid-round silence entirely
    because straight sets used to get no rest at all — don't drop that condition.
  - The store (`completeSetAt`) and the Lock Screen queue (`upcomingSets`) both ask
    these two, so a Done on the Lock Screen times exactly what the app would.
- `SupersetGroup.restSec` is stored (and syncs) but nothing reads it. A superset can
  only be made in the template editor, not mid-workout.

## The workout on the Lock Screen (Live Activity: Done / +30 s / Skip)
- ONE activity lasts the whole workout (start → finish or cancel), not one per rest.
  `workout.restLiveSync()` is the only thing that shows or refreshes it. Call it after
  anything that changes what comes next, the running rest, or how a set is named or
  targeted; it also runs when the page goes hidden, because a typed cell changes a
  target without passing through any method.
- The web layer is SUSPENDED while the Lock Screen is up, so Done cannot ask the store
  what comes next. Each sync hands native the rest of the workout in logging order (the
  queue: `upcomingSets` in `$lib/workoutOrder.ts`). `nextUp` in that file is the
  one definition of logging order, used by the store's own pointer and by the queue —
  never work the order out anywhere else, or a tap logs a different set than the app
  would have.
- **The order stays with the exercise you are on** (the user's choice, 2026-12-23): what
  is left of the exercise, or superset, a set was last logged in comes first, then the
  first set still open anywhere (`firstIncomplete`), which is how a machine skipped because
  it was busy comes back. The store keeps that exercise by OBJECT (`onRow`; `onEx` in the
  resume snapshot): it moves with the list, a swap keeps its place, removing it falls back
  to its superset partner or the plain order. Until 1.6 the order went back to the skipped
  exercise after every set.
- **No rest after the last set of a template's workout** (`restAfterLast`): both
  `completeSetAt` and the queue's last item. A set or exercise added after it gives that rest
  back, counted from the last set (`restAfterAll`); taking the last open one away ends it
  (`noRestIfOver`). A quick log rests all along. Whatever can open the banner from a tap
  on the list (a tick, Add set) goes through `keepingPlace`, or the rows jump under it.
- **Unticking the set ticked last takes the whole tick back** (`TickUndo`, in memory only):
  the rest it ended runs on, the `restTakenSec` it stamped goes, and so do `lastSetAtMs`
  and the exercise you are on. Another tick, or a skipped rest, ends that. Its rows are held
  by object, so moves and deletions need nothing.
- Taps are an append-only event log in the App Group (`ios/App/Shared/WorkoutLiveStore.swift`):
  one file per tap, written by the intents, read and deleted by the app
  (`RestActivity.consumeEvents`). The queue file is written only by the app. Which set
  Done logs is WORKED OUT each time (`openItems`: the queue minus the sets pending
  `done` events name) — never kept as a counter or cursor: the app rewrites the queue
  whenever it wakes, possibly while a tap is still in the log. `consume` trims the queue
  of what it hands over BEFORE deleting the files, or a Done in between logs a set
  twice. The plugin's `sync` shows the card from `openItems` too, and keeps the card's
  own rest while JS has taps it has not seen — never put the card back on a tap.
- Every tap is ANNOUNCED (Darwin notification → `RestActivityPlugin.load` → JS
  `onWorkoutLiveEvents` → `reconcileLiveEvents`). A tap on the card in the pulled-down
  Notification Centre (or from a watch) never hides the page, so without it the tap sat
  in the log until the next lock — while the user went on in the app.
- Replay (`workout.applyLiveEvents`) applies every event AS OF its tap time
  (`completeSetAt(ex, set, atMs)`): the previous set gets the rest it really had and the
  new rest began at the tap, however long ago that was. What no longer fits is dropped,
  not guessed at: another workout's event, a set that is gone or already logged, a
  `done` whose `exerciseId` no longer sits at its position, and a +30 s / Skip that
  followed a dropped Done (its rest only ever ran on the card). A tap OLDER than the
  rest running in the app (something was ticked in the app after it) logs its set but
  leaves that rest alone. The resume rule "a rest over an hour stale is dropped" runs
  after replay as well (`dropStaleRest`), or finish() records a three-hour rest.
- Until `restore()` has run, "no session" means "not read yet": `restLiveSync` must not
  end the activity and `reconcileLiveEvents` must not take the taps (`restored`). A
  storage read that THROWS is not "no workout" either.
- The intents (`ios/App/RestWidget/RestActivityIntents.swift`) are `LiveActivityIntent`s
  compiled into BOTH targets, and the system runs them in the APP's process — launching
  the app in the background if iOS had killed it (seen in the simulator: process up
  ~8 s after the tap, web layer restored 2 s later). So `workout.restore()` can run out
  of sight. Anything there that assumes "the user is back" must check `outOfSight`
  first; cancelling the rest alert unconditionally dropped the one the tap had just set.
- The "rest complete" notification has one id (1001) on both sides: `scheduleRestEndAlert`
  in native.ts and `RestEndAlert` in Swift replace each other's. In JS only
  `syncRestEndAlert()` decides: scheduled while hidden and resting, cancelled otherwise.
- Everything native that touches the activity or the log runs through `LiveSerial.run`,
  one at a time: each intent's whole perform, and the plugin's sync / end / consume. Run
  side by side, two syncs 100 ms apart at startup each saw "no activity" and each
  started one, and a +30 s performed together with a Done put the card back a set.
  Never await `LiveSerial.run(...).value` from inside a run (it waits on itself) —
  inside, use `WorkoutLiveActivity.apply`, not anything that schedules another run.
- The rest alert's JS calls go through one promise chain (`inTurn` in native.ts): a
  cancel issued while a schedule was mid-flight used to land first.
- `RestActivityAttributes.ContentState` decodes with defaults (`decodeIfPresent`): an
  activity started by the previous build is still on the Lock Screen after an update.
- Widget layout: `Text(timerInterval:)` takes all the width it is offered. Controls
  beside it need `.fixedSize()`, or "Done" wraps one letter per line.
- Done is debounced in the intent (two within 2 s are one set — the last Done's time is
  kept in App Group defaults, since the app may already have emptied the log) and logs
  the set AS PLANNED; different reps or weight are corrected in the app.
- The store also syncs 400 ms after any persisted change (in the persist effect), so a
  typed weight or an async-filled target reaches the card before the screen locks.
- Buttons need iOS 17. On 16.2–16.x the card shows with no buttons.
- To test on a simulator: `xcrun simctl get_app_container <udid> com.mark.buffy groups`
  gives the App Group folder (`workout-queue.json`, `workout-events/`). The first tap on
  a dimmed Lock Screen only wakes it, and the countdown reads `1:--` until it does.
  `simctl terminate` leaves the activity up (the killed-app path); a reinstall ends it.
  Notification Centre over the app: a `touch_path` from y=1 down (a plain swipe is not
  slow enough); a tap on the card can take ~10 s to reach the intent in the simulator.
- AppIntents and ActivityKit must stay WEAK-linked in the App target (deployment 15.0):
  `otool -l` on the binary must show `LC_LOAD_WEAK_DYLIB` for both.

## Backup and restore
- **One rule for every copy: the newer `updatedAt` wins** (`restore.ts` `planRestore`, pure;
  the same rule as iCloud sync). A restore keeps the FILE's dates. The exception is a
  Replace on a phone that syncs or ever has (`buffy:lastCloudSync`): dated now, in the same
  order, or iCloud's newer copies undo it. Merge used to skip any id already present, so
  after a reinstall edits to the four starter templates (fixed ids) never came back.
- `repository.restore()` reads, plans and writes in ONE Dexie transaction. Await nothing in
  it but the database (Safari commits an idle transaction), and catch nothing inside it.
- Old files: `e2e/fixtures/backup-build{4,14,23,32}.json` are one per format, made by hand with
  made-up workouts and checked against that build's own `types.ts`. A new field or table goes
  in a new fixture, never into an old one. A restore goes past Dexie's `upgrade()`s, so a repair made there has to be made in `planRestore` too
  (`shouldBeRepsOnly`). A starter exercise added later is put back by a Replace.
- **The automatic backup follows every repository write** (`onWrite` in `db/index.ts`, timing
  in `autoBackup.ts`, which files in `backupFiles.ts`): do not call it by hand. The write
  proxy goes by name, so a new READ method must start with list / get / last, or each backup
  makes the next one due. "Due" is kept in localStorage: iOS may stop the one made on leaving.
- The automatic backups are written to the cache and moved in (`writeDocument`): the plugin
  writes in place, and one cut short is half a file under a good name. An export
  (`saveTextFile`) is still written in place.
- They are on the SAME phone and go with the app. Say "on this phone", never just "backed up".
- `e2e/phone.ts` is the pretend iPhone (Preferences, Whoop's HTTP, Filesystem, Share). It is
  the only place the native-only screens are seen by a test: no `verify-*.mjs` gate sees them.

## Layout (phones, iPad, and the iPhone Duo)
- `.app` has two width bands, split at 700px (`src/app.css`): at or below it the
  column FILLS the viewport — every iPhone portrait, and the smallest iPhones in
  landscape; above it a centred 440px column floats (desktop, iPad, most iPhones in
  landscape). Never reintroduce a fixed column width
  below the band — on the Duo that recreates the "compatibility mode" look in CSS.
- **The iPhone Duo fills in every pose, via `html[data-foldable]`.** Measured on the
  iOS 27.2 Duo simulator (2026-11-05): closed = outer display 466×678pt; open (and
  partially open past the swap angle) = inner display **951×669pt LANDSCAPE, hinge
  down the middle** — not 669×951, which would be the open-and-TURNED pose (inferred
  from the inner framebuffer; that pose has not been run). 951pt is above
  the band, so by width alone the Duo floats the iPad column across its hinge. CSS
  cannot tell it from an iPad: WKWebView on 27.2 exposes neither viewport-segments
  media features nor `navigator.devicePosture` (both measured absent). So
  `ios/App/App/HingePlugin.swift` (UIHingeInteraction, iOS 27.1+) reports the hinge,
  `src/lib/hinge.ts` sets `data-foldable` on `<html>`, and app.css applies the
  fill-band rules under it. The attribute means "has a hinge", NOT "is open", and is
  never cleared: hinge status and the window resize land a beat apart while folding,
  and keying the layout to open/closed flashed the 440px column mid-fold.
- Safe areas: handle `env(safe-area-inset-left)` and `-right` SEPARATELY. Measured on
  the Duo: the status column takes **84pt right + 34pt bottom**, folded and unfolded,
  and on the outer display it was also seen at the top (82pt top, 0 right) — while a
  system alert was showing; the cause is a guess. Backgrounds reach the screen edge;
  content moves inside the insets — `.screen` does it for its content, and `.sheet`
  and `.actionbar` (positioned outside `.screen`'s content box, so its padding never
  reaches them) each add their own. Any new edge-anchored overlay needs the same, or
  its buttons sit under the Duo's status column. Apply the side insets ONLY where the
  column fills (≤700px, or `data-foldable`): a centred column already clears any
  inset, and applying them there squeezed it to ~322px in iPhone landscape. Chromium
  reports every inset as 0, so `verify-duo-layout.mjs` rewrites `env()` in the
  served CSS to test this — keep that check.
- **The status-column rail** (`$lib/statusRail`, `StatusRail.svelte`; ported from Brew
  Log's 1.10 rail, the user's request 2026-12-17): on the Duo the app's sections —
  Workouts, Trends, History, Settings — sit as a glass pill in the 84pt right column,
  low where the right thumb rests. It is **the one thing allowed INSIDE an inset**.
  - Decided from the INSETS, never the hinge (its first report lands after first
    paint): native or `data-foldable`, right ≥ 60, left < 1 (`railFits`, plain `.ts` —
    the paren-drop rule). Buffy allows landscape, so the insets are read from two
    hidden one-sided probes (`.inset-probe-left/-right`, each as wide as its inset):
    one box padded both sides would miss the column flipping sides at the same size.
    The `env()` stays in app.css, never inline — the gate rewrites served CSS.
  - Hidden in the live workout and on every form (`NO_RAIL`), and while a text field
    has focus (`<html data-typing>`, set by the same watcher): on the Duo simulator a
    tapped field's keyboard never set `[data-kb]` (why: "Keyboard over sheets" below)
    and the pill rode the page up over the clock. Focus is the keyboard signal for the
    rail; `[data-kb]` also hides it where it does arrive.
    WebKit sends no focusout when the focused field is REMOVED (Return in the rest
    banner's exact time), so a MutationObserver re-reads focus while a field has it.
    Home drops its three header icons while it shows, and nothing else. Lives outside `.app-stage` (it
    does not slide), z 40: over the action bar, under every sheet. While it shows,
    `<html data-rail-on>` stops `.actionbar` at the column (no glass under the pill).
  - Pinned by `verify-duo-layout.mjs` ("status-column rail": geometry, ≥234pt clear
    of the clock, current section per route, forms, confirm sheet, action bar, Reduce
    Transparency, live swaps — mutation-checked) and `e2e/status-rail.spec.ts`
    (`withInsets` + `asDuo` in e2e/fresh.ts; block the service worker).
  - Where the status items really end, from the user's own Duo (2026-12-22): **147pt, and
    232pt with a Live Activity in the vertical Dynamic Island** — another app's (heart
    rate), up for every workout; Buffy's own hides while Buffy is in front, and the
    simulator shows none, so neither will ever show you this. `STATUS_CLEAR` is 234.
    Their centre line is x = 418 of 466, 6pt LEFT of the 84pt column's centre.
  - **On its side, folded (678×466, column on the right), it is the other way up:** no
    clock, and the camera at the BOTTOM of the column, 399–437pt. Builds 28 and 29 put the
    rail's Settings (and the timer's Skip) under it, and the gate passed them, because its
    side pose was assumed, not measured. Rail and timer now hang at 100pt there. Turned the
    other way the column is on the left: no rail, no timer. **Look at both turns on the
    simulator (`rotate`) before trusting any rule about this column.**
  - Dark mode, when it lands: `.glass` is hard-coded white, and the current-section
    tint needs its own dark check, as Brew Log's did.
- **The workout timer in the status column** (`WorkoutTimer.svelte`, rules in
  `$lib/workoutTimer`, plain `.ts`): where the rail steps aside on /workout, the FOLDED
  Duo's column carries a glass pill with the workout clock + set tally, the rest, and
  timed holds. It is NEVER a link and never navigates — its read-out only scrolls the
  list (to the current set, or the rest banner).
  - **Redesigned 2026-12-22** after the user saw build 29 on their Duo: "very small and
    awkward and at the bottom". It hangs from the status items (top 252pt, and 100pt on its side; never anchored to the bottom, or every button moves as the pill
    grows), centred on the clock, 72pt wide, 24.5pt digits, buttons 64 × 58–80pt. A rest
    is a solid tile in the banner's colours. Digits are sized to the 64pt tile and do NOT
    follow Dynamic Type (the gate measures the longest, "1:02:03"); the small type does.
  - **Buttons keep their places** (`pillButtons`): main = Done / Start / Stop, side = +15 /
    Resume / Cancel, end = Skip / Undo. Done is there in every state, a running rest
    included, so sets can be logged one after another without Skip. It ticks through the page's
    `ondone` (`logFromPill`: the row's own `toggleKeepingPlace`, then the next set's row
    is brought on screen) — never by itself, so the list and the pill cannot
    disagree; Stop logs in the store (`stopHold`) and tells the page after (`onlogged`),
    which then does the same. While a rest runs only its tile is solid (Done goes quiet);
    over, the tile is red and Done solid again; paused, neither.
  - **On the way to a new exercise** (`DetourTimer.svelte` on /picker and /exercise/new,
    not with `?to=tpl`) the same pill, minus what needs the set list: the read-out is
    plain text (a tap must not throw the form away), no Done, no Start. NO_RAIL screens
    reached from a live workout must mount it, or the column goes blank mid-workout.
  - Shown only when `statusRail.on`, the hinge reports `closed` (`<html data-hinge>`,
    followed live by a MutationObserver — rules out the open display turned upright, Split
    View, and the moment before the first hinge report), not the split (`watchSplit`,
    live), no reference pane on screen (`isShown(paneEl)` via a ResizeObserver — that is
    what rules out tabletop), a live session, and not finishing (`timerPillShown`). Hidden under `[data-typing]` /
    `[data-kb]` like the rail; inert (and under the z 49+ scrims at z 40) while any sheet
    or ConfirmSheet is up. Its own markup: `<section class="workout-timer"
    aria-label="Timer">` — never a `<nav>`, never `.status-rail`, never "Sections" (gates
    assert there is no Sections nav on /workout). `<html data-timer-pill>` (never
    `data-rail-on`) hides the top bar's `.topbar-rest` digits only while the pill is the
    thing showing the rest (`pillHasTheRest`: not under a sheet, not showing a hold).
  - Double taps: a tap can leave other work under the same finger (Done → the next set's
    Done, Start → Stop, Stop → Start/Done, Undo → +15, Resume → +15). A tap within 500 ms
    (`LOG_GRACE_MS`, 1 s, on the main button) on the same spot as the pill tap before it is ignored
    (`tapIgnored`); a change from anywhere else (a list tick, Undo running out) disarms
    it. +15 never arms it (+15 twice is meant).
  - **The rest shows once.** While the pill counts it, the rest banner in the list is ONE row
    (`RestBanner compact`: the exact length, 1:00 / 1:30, −15, pause; the rest of it hidden
    by CSS so a field being typed in keeps focus). It stays one row while typing hides the
    pill (the top bar then counts) and is whole again when the pill goes or shows a hold.
  - Skip in the whole banner has the same Undo, in a message at the bottom of the screen
    (`.undo-toast`, no height of its own so the list never moves); with the pill up, Undo is
    the pill's alone (while it shows a hold, once the hold ends).
  - Skip's Undo is `workout.skipRestUndoable()` / `undoSkipRest(token)`: restores the
    exact pre-skip rest (and the `restTakenSec` Skip stamped, or its absence); every other
    change (tick, rest, replay, remove/move, Finish…) calls `dropSkipUndo`. A new
    mutating store method must too.
  - A timed hold (`workout.hold`, `startHold` / `stopHold` / `cancelHold`) is IN MEMORY
    ONLY — not in the resume snapshot, no Dexie/types change; a cold relaunch drops it.
    It remembers its set by object AND position; anything else touching that set cancels
    it unlogged (`checkHold`). Unfolding, a pane appearing, the hinge opening
    (`holdPoseLost`) or leaving /workout cancels a running hold, unlogged — never on the
    rail flag, which flickers while the folded Duo turns on its side. Stop writes the
    floor of the seconds held into `set.durationSec` (what a Hold-cell edit writes) from
    ONE clock reading that also moves `nowMs`, ticks via `toggleSet`, and returns that
    number (null if nothing was written) — the announcement says exactly what was stored. Target
    buzz: one `haptic('heavy')` under `hapticAtRestEnd`; out of sight it is a JS-scheduled
    LocalNotification with its OWN id 1002 (`scheduleHoldTargetAlert`) — never 1001, which
    Swift's RestEndAlert owns.
  - Pinned by `verify-duo-layout.mjs` ("workout timer pill": present only on duo-outer and
    duo-outer-side, absent unfolded/tabletop/turned/Split View/iPhone/column top or left; top 252 upright and 100 on its side in every state, the main button never moving, centred on the clock, ≥ 16pt from the set table,
    44pt buttons, every text within its tile at the largest text size, Done in every
    logging state, in place on /picker and /exercise/new, hidden with a
    field focused, under the confirm scrim + inert, opaque under Reduce Transparency, live
    unfold — mutation-checked) and `e2e/workout-timer.spec.ts`. The scrim hit tests take
    `inert` off for the measurement: Chromium skips inert nodes in `elementFromPoint`, and
    iOS 15.0–15.4 has no inert, so the z-order is what they must prove.
- **Custom exercises:** Bodyweight + reps is saved `loadType: 'bodyweight'` = reps only, no
  kg anywhere. The form's wording, its Per-side row and what it saves all come from
  `$lib/customExercise` — it once SAID "logs weight + reps" while saving reps only, and a
  Per-side switch left on brought the kg column back. Dexie v9 repairs the ones saved
  that way (no screen edits a custom exercise), but only those that never carried a kg in
  any session, template or the live snapshot: weighted pull-ups are a real thing. It
  keeps `updatedAt`, so a device that has not pulled yet cannot sync a wrong guess.
- **Time and number fields:** never an inline `width:64px` on an `.inp` — "01:30" needs
  48px at the 16px input floor and got 46 ("01:3(" on the user's phone). `type="text"`
  time fields and `.inp-kg` numbers are sized in `ch` (app.css) and fit every text size.
- Two buttons side by side in an action bar: use `.actionbar-pair` (a content-aware
  1.1 : 1.3 grid), never inline `flex:` ratios. A ratio from a zero basis starved the
  long label — "Auto-Progression" ran past its pill on every iPhone ≤402pt at large
  Dynamic Type, and on a 320pt iPhone even at the default. `e2e/layout-a11y.spec.ts`
  sweeps 320–440pt × every reachable `--dt-base` step.
- Order matters for overrides of equal specificity: the Reduce Transparency fallback
  (`prefers-reduced-transparency`) must come AFTER `.glass`, `.actionbar` and `.sheet`
  — it once sat above two of them and did nothing for either. The same E2E spec pins it.
- The CSS build is pinned to the iOS 15 floor (`build.cssTarget` in vite.config.ts).
  Without it Vite's Lightning CSS minifier rewrites `(max-width: 700px)` into range
  syntax `(width<=700px)`, which Safari < 16.4 drops along with every rule inside.
  It must be `build.cssTarget`, not `css.lightningcss.targets` (silently ignored).
  `scripts/verify-bundle-css.mjs` gates the built bundle in the ship script and CI.
- The Duo resizes the window continuously while folding: never cache
  `innerWidth`, never branch on orientation; let CSS reflow. Charts are
  `viewBox` + `width=100%` for this reason.
- Verify with `node scripts/verify-duo-layout.mjs` after `npm run build:ios`.
- **The unfolded Duo splits the workout screen** ("DUO SPLIT" in app.css): a
  `.screen.screen-split` takes the RIGHT half — the half you touch, under the right
  thumb (the user's call; build 22 had it on the left) — and its sibling `.split-aside`
  the left, meeting at 50% of the VIEWPORT — the fold. Keyed on `data-foldable` +
  `min-width: 860px`, never on open/closed. The screen keeps the 84pt right inset and
  swaps its LEFT one for a 12px gutter at the fold; the aside pays the left inset.
  860 = 2 × (334pt set table + 84 + 12). Anything shown in the aside must also be
  reachable without it (Apple: do not tie a feature to one pose) — the exercise
  history is a sheet everywhere else. `verify-duo-layout.mjs` pins the geometry
  (mutation-tested: both a moved pane and an un-halved screen fail it).
- **Three more screens use the split, and one pose rearranges** (all in "DUO SPLIT" in
  app.css). Home and History are list + detail: in the split a tap PICKS the item into
  the pane (`TemplatePreview` / `SessionPreview`, previews with an "Open" button — the
  full screens keep edit/delete/Auto-Progression), elsewhere it navigates as before.
  The words and `aria-current` follow a live flag (`watchSplit` in `$lib/split`), focus
  moves to the pane's heading on pick, and the pick survives Open → Back (SvelteKit
  `snapshot`). Trends is one scroller in two columns (`.split-cols` / `.split-col`):
  column 1 ends 12pt short of 50vw, and the phone's reading order is the source
  order. The workout's pane leads with `WorkoutNow` (rest countdown + next set).
  **Tabletop** (`.tabletop-ok`, workout only): `data-hinge="partial"` + tall portrait
  puts the pane on the raised half and the screen on the flat half. `data-hinge` is
  published by `createHingeTracker` (`$lib/hinge`), 'partial' only after 700ms there,
  because every open and close passes through it. **The tabletop pose has never been
  run on a simulator or device** — its viewport (669×951) is an inference; verify it
  the first time Device Hub is available. A pane asks "am I on screen" with
  `isShown(el)`, a list asks `isSplitLayout()`; never re-derive either from width.
- **Screen changes animate** (`$lib/navMotion`, started from `+layout.svelte`): a
  240ms Web Animation on `.app-stage`, the wrapper inside `.app` that holds the route
  (never `.app` itself — it is the viewport box, and moving it leaked horizontal
  overflow into the document). Not the View Transitions API — its overlay takes
  every pointer event while it runs — and not CSS on `.screen`, which replays when a
  route swaps one `.screen` for another. Consequence for tests and scripts: anything
  that MEASURES a box or uses raw `page.mouse` right after a navigation must wait for
  motion to end first — `settled(page)` in `e2e/fresh.ts`, called once the new screen
  has rendered (a URL assertion passes before it has). Without it a set-row swipe
  test failed 12 runs in 25.
- **Duo simulator (Xcode 27.2):** the Duo device type needs a simulator runtime of
  iOS 27.1 or later — 27.2 was used (`xcodebuild -downloadPlatform iOS`, ~8 GB).
  There is no Simulator.app any more — Xcode 27.2 ships **Device Hub**, whose
  device window has Closed / Partially Open / Open pose buttons (`simctl` has no
  fold). Claude Code's iOS-simulator tool can fold it too (`set_posture` closed /
  half_open / open, `posture` to read it) — its own screenshots of the newly lit
  display can stay black or stale, so capture with `simctl io <udid> screenshot
  --display=3` (inner) / `--display=1` (outer) instead (2026-12-17). Gotchas met: `simctl io` display UUIDs change on every
  boot (re-run `simctl io <udid> enumerate`; inner = 2007×2853, outer = 1398×2034);
  while the device screen is asleep `simctl launch` hangs ("waiting for app
  availability") — press Home in Device Hub first; `simctl io … screenConfig power`
  does NOT fold the device and left the outer display black until a reboot.
- Built with the 27.2 SDK, the app runs natively on both Duo displays — no
  compatibility window. (Apple's tech talk says an SDK-26 build gets a phone-sized
  compatibility window on the Duo; not observed here.)

## iOS 27 SDK: the scene lifecycle is mandatory (shipped a launch crash in testing)
- An app built with the iOS 27 SDK that has no `UIApplicationSceneManifest` is killed
  by UIKit ~6s after launch on iOS 27 (SIGTRAP in
  `UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption`). It is a
  linked-on-SDK gate: the same binary runs fine on iOS 26, and SDK-26 builds run fine
  on iOS 27 — so it only appears the first time you build with Xcode 27.
- Buffy adopted it with Capacitor 8.5 (`npx cap migrate` → `migrateToUIScene`):
  `ios/App/App/SceneDelegate.swift` forwards scene connection, URL opens and universal
  links to `SceneDelegateProxy`; `AppDelegate`'s only
  scene-related job is `configurationForConnecting` (it keeps `didFinishLaunching` and
  `applicationWillTerminate`, which iOS still calls). iOS no longer calls the
  AppDelegate `open url` / `continue userActivity` / foreground-background callbacks.
- **The window comes from `Main.storyboard`, not from code.** The scene manifest names
  the storyboard (`UISceneStoryboardFile`), so UIKit builds the window — rooted at the
  storyboard's `ViewController`, where the five app-local plugins (RestActivity,
  WidgetData, Health, CloudSync, Hinge) are registered — BEFORE `scene(_:willConnectTo:)` runs
  (measured 2026-10-18: `window` was already set, root `ViewController`). The delegate
  uses that window; a code fallback builds `ViewController()` only if the storyboard
  key is ever removed. Do NOT adopt Capacitor's template body here: it builds a second
  window with a plain `CAPBridgeViewController()`, which (a) silently drops all five
  plugins and (b) leaves a discarded storyboard `ViewController` per launch — the
  first version of this migration did (b).
- Verify a native change on BOTH an iOS 27 and an iOS 26 simulator, polling the
  process for >10s — "compiles" and "launches" are different claims here.

## Production polish rules (the 2026-12 pass: every process and animation)
- **Sheets** are one pattern, `$lib/sheet.ts` (read its header): `out:backdropOut` on
  `.sheet-backdrop`; `out:sheetOut`, `use:dialogFocus={close}` (focus in, Tab trap,
  Escape, focus back to the opener — only if focus is still the sheet's to give) and
  `use:sheetDrag={close}` (the grabber drags it down) on `.sheet`. Entry is a CSS
  animation in app.css. A busy sheet passes a close fn that refuses while busy.
- **Motion** reaches Reduce Motion in two places: CSS (the reduced-motion block in
  app.css) and JS for anything Svelte or WAAPI animates (navMotion, sheet.ts, the set-row
  delete). A new animation needs both thought about.
- **The shell never scrolls.** `.screen-body` is `position: relative` so what is positioned
  inside it (every `.sr-only`) scrolls and clips with it. Without that, hidden text low in
  a list made `.app` taller than the phone, and scrolling to an item slid the header away.
- **A field focused by script gets no lift from iOS**, only a tapped one does. So do not
  swap a field in and focus it: make the value a field in place (the set cells, the rest
  banner's "/ 1:30"). iOS then lifts the page and puts it back, and nothing changes size
  under a finger. Scrolling it up by script was tried and had a new fault every time.
- **Scroll position** on Back is the layout's job (`$lib/scrollMemory`, per history
  entry, saved under the key recorded on ARRIVAL — on popstate history.state is already
  the destination's; a restore is cancelled by the next navigation or any input). A
  screen with something to show at its top on return calls `skipNextRestore()` first
  (the workout editor's "Workout updated."). Screens scroll in `.screen-body`, never
  the window.
- **Loading** never fails silently: a screen that reads in onMount catches and renders
  `<LoadFailed noun="…" onretry={load} />`. Unknown routes AND a component that throws
  while rendering land on `src/routes/+error.svelte` (logged by `src/hooks.client.ts`)
  — the second only because `kit.experimental.handleRenderingErrors` is on in
  svelte.config.js; without it a render throw left the screen half-swapped.
- **iOS 15.0 floor** is a test: `src/lib/iosFloor.test.ts` fails on `.at(`, `findLast`,
  `structuredClone`, `randomUUID(` (outside `$lib/id`) or `color-mix(` in app code. Use
  `a[a.length - 1]`, `$lib/clone`, `$lib/id`, `rgb(var(--x-rgb) / a)`.
- **Inputs** that hold up to five characters (a rest like 02:00; a weight field takes six,
  101.25) are sized in `ch` (`input.inp[type=text]`, `.inp-kg`); weight fields carry
  `inputmode="decimal"`, reps `inputmode="numeric"` (type=number alone opens the small
  punctuation keyboard on iOS). The workout's Rest, Hold and cardio Time cells are
  `inputmode="numeric"` (no ":" key) with `enterkeyhint="done"`, and parse with
  `parsePadTime` — digits are seconds ("90" = 1:30, "180" = 3:00), the same as
  `parseMmss` in every other time field (one entry never means two things in one app);
  it also reads a pasted "1.30" / "1,30". Incline and speed are `decimal`.
- **Repository writes are counted** (`writeCount()` in `$lib/db`): Home paints its last
  read on return only when nothing was written since.
- **Finish** asks about working sets left unticked in started exercises, and offers to
  end at the last set when the workout was left running >2 h (`$lib/finishCheck`
  `endQuestion`, `workout.lastSetAtMs`, `finish(endedAtMs)`). A snapshot from build ≤26
  has no `lastSetAtMs`: restore falls back to a running rest's start, and with no time at
  all Finish still warns before saving a workout open >6 h ("Save a N-hour workout?" —
  End now / Keep going). After saving, navigations REPLACE the spent /workout entry.
- **Finish says "Workout saved"**: once saved, /workout shows `SessionSummary` (the block
  that also opens the workout's own page, so nothing moves between the two) with the
  template question over it. Every way on to /history/<id> goes through `openSaved`,
  which leaves a one-shot flag (`$lib/justSaved`) so that page says it once more — a
  plain `goto` there would lose the line. `e2e/finish.spec.ts` compares the positions.
- **A template keeps PLANNED rests** (the user's choice, 2026-12-23), never the rest that
  happened to be taken: finishing 4 s after the last set used to plan 4 s. For each set,
  `plannedRestFor` (`$lib/templateSync`): a rest typed in the workout's list, else the
  planned set it was STARTED FROM (`planRow` in the store, by set object, as "2nd working
  set": a row number points at a warm-up once a ladder is added to the template meanwhile),
  else what the workout gave a set it added. Counting (planRowOf) is only for sets that do
  not know theirs (History, a swapped-in exercise, an older snapshot): it lands on another
  set's row after a skip, a move or a deletion. Last, the exercise's default. "Typed" is
  `typedRest` in the store — −15/+15 and the presets change one countdown, not the plan —
  and both are in the resume snapshot, so they survive a relaunch. `finish()` hands the
  rests over parallel to the sets it kept.
- **Keyboard over sheets**: WKWebView never resizes the page for the keyboard. A tap on a
  field makes WebKit pan the whole page up to it, but a sheet that opens straight onto
  its field (focused by the app) is left wholly behind the keyboard. `+layout.svelte`
  publishes the visual viewport's keyboard overlap as `--kb-inset` (0 when WebKit has
  panned) and `[data-kb]` on `<html>` while a keyboard is up; `.sheet` sits at
  `bottom: var(--kb-inset)` and drops its home-indicator padding under `[data-kb]`. A new
  fixed bottom surface with a text field needs the same.
  Measured on the folded Duo simulator (iOS 27.2, 2026-12-24; ROADMAP Phase 5):
  - Panned, `window.innerHeight` shrinks by `offsetTop` (678 → 327) while
    `documentElement.clientHeight` stays 678. `keyboardInset` still counts from
    `innerHeight`, so after a tap `[data-kb]` stays off and a half-panned inset comes out
    short. The tapped sheets look right as they are; changing the base moves them, so look
    at each one on the simulator when it is changed.
  - The form bar (^ v ✓, 68px) floats over the page, and now and then iOS leaves it out of
    the visual viewport's height (374 instead of 306): the page cannot tell, and the bar
    then lies over a sheet's lowest 68px. So a sheet's field must save on Enter.
  - A sheet that opens on its field has 306px for everything: no icon over that step.
- **Cold-launch resume** asks `landsOnHomeCold` (`$lib/coldResume`): the iOS app's first
  URL is `capacitor://localhost` with an EMPTY path, not "/", which is why "reopen
  mid-workout → straight back into it" never worked on a phone through build 26 while its
  browser test passed. `e2e/finish.spec.ts` now also reopens with an empty path.
- **Spaces at the edge of a block or inline element** are dropped by Svelte 5 (leading
  and trailing ASCII whitespace of `{#if}`/`{:else}`/`{#each}` content and of `<span>`
  etc.): `kg{#if x} · y{/if}` renders "kg· y" (it shipped in eight places). Write
  `{#if x}{' '}· y{/if}` (or `&nbsp;`, which is kept); `src/lib/templateWhitespace.test.ts`
  walks the parsed markup and fails on a dropped space between inline pieces. Counts use
  `countOf(n, 'set')` and mid-sentence days `relativeDayInline` (`$lib/format`).
- **Finish's end question** also covers the forgotten last set ticked on the way out:
  `completeSetAt` records `idleFromMs`/`resumedAtMs` when a set lands >2 h after the one
  before, and Finish within 15 min of that tick offers to end at the last set before the
  break. A rest gone stale (>1 h past plan) or begun after the chosen end is never
  recorded as `restTakenSec` (`restTakenAt`).
- **The tick animates inside its circle** (`button.setcheck > svg`, app.css), which never
  changes size: `toggleKeepingPlace` measures it. In the live list the svg is always there,
  so it moves on a change and not for every done set when the screen opens.
- **A field whose number gets replaced takes `onfocus={selectAll}`** (`$lib/selectAll`): Safari
  places the caret after the focus event, so a plain `select()` there is undone.
- **The end of a rest is `haptic('double')`**, two heavy taps; one `heavy` is a hold's target
  and one `medium` a logged set. +15 after the rest has run out counts from now
  (`restSeedAfter`), as the Lock Screen's +30 does.
- **Ticking keeps the row under the thumb** (`toggleKeepingPlace`): the scroller absorbs
  the shift, and when it can't (list at its top — scrollTop can't go negative) a spacer
  above the list (`keepPlaceTop`) holds it; the next touch hands it back invisibly
  (spacer and scrollTop shrink together — SET scrollTop from the value read first: a
  shorter list clamps it). What is left glides away 800 ms after the thumb lifts — and
  the release first absorbs whatever a scroll has since put off screen, is pushed back
  by every scroll event (nothing glides mid-fling), and waits while a finger is down
  (`keepTouching`, ended by touchend/pointerup on the window — NOT by pointercancel,
  which iOS fires when it turns a touch into a pan with the finger still down). Pinned in e2e/polish.spec.ts;
  a test of anything that changes size ABOVE the viewport needs
  `overflow-anchor: none` (Chromium's scroll anchoring hides the jump; iOS WebKit has
  none) and a list long enough that scrollTop doesn't clamp.
- **The rest-over buzz** is the OS alert's job once it has been handed off (out of
  sight, `syncRestEndAlert` records `restAlertAtMs`): the interval never buzzes while
  one is outstanding (the resumed timer can tick before visibilitychange runs), and
  coming back after its time marks the rest as buzzed. A stall in the foreground (a
  `confirm()` dialog) hands nothing off, so it still buzzes. Not tick spacing — that
  swallowed the foreground case. Visibility handling is `workout.visibilityChanged()`.
- **Music** is one Spotify link (Settings → Music, `settings.spotifyUrl`, `$lib/spotify`),
  opened by "Play on Spotify" on the workout screen as a plain `<a target="_blank">`:
  Capacitor hands any off-app navigation to `UIApplication.open`, and an
  open.spotify.com link opens the Spotify app (Safari when it isn't installed). No
  sign-in, no Web API (Dev Mode caps it at 5 allow-listed users and playback control
  needs Premium), and never `Browser.open` (an in-app Safari sheet). The workout screen
  re-validates the stored link through `spotifyLink` — the setting also arrives from
  backup files. Spotify content is never an alert tone (Spotify Developer Terms).
- **"Are you sure?" is `confirmSheet.ask({ title, message, confirm, destructive })`**
  (`$lib/stores/confirm.svelte`, rendered once by `ConfirmSheet` in the root layout), never
  `window.confirm` — in the app that is a system alert reading "Cancel / OK". The confirm
  button names the action ("Delete set", "Discard workout"); every other way out answers
  no. After the await, act on the same thing found again BY IDENTITY (the list can move
  while the sheet is up). `src/lib/nativeDialogs.test.ts` fails on confirm/alert/prompt;
  e2e answers it with `answerConfirm(page, title, button)` from e2e/fresh.ts.
- **A control that removes itself** (Settings → Music's Remove) hands focus to its
  container first (`tabindex="-1"`, no ring) — never to a text field, which would open
  the keyboard — and says what happened in a `role="status"` line.
- **`kit.paths.relative = false`** (svelte.config.js): the web service worker serves the
  cached "/" shell for every navigation, and with page-relative asset paths a reload or
  deep link into any nested route (/trends/backup, /history/<id>) went blank once the
  worker was active. The native fallback page was always absolute. Pinned in
  e2e/polish.spec.ts (waits for an ACTIVE worker — `navigator.serviceWorker.ready`
  alone did not reproduce it).
- **Native date fields** take `appearance:none` to obey `width:100%`: iOS sizes them to
  their text, and a Buddhist-calendar locale ("5 Dec BE 2569 at 21:56") ran past the card.

## Svelte gotchas (both have shipped real crashes)
- `$state` objects are Proxies: `$state.snapshot()` before ANY IndexedDB write,
  structured clone, or native bridge call. That includes a value kept for an Undo —
  assigning a snapshot to a `$state` variable proxies it again; use `$state.raw`.
- **Dropped parentheses (fixed 2026-12-23, keep the test):** `(a || b) && c` in a `.svelte`
  or `.svelte.ts` file shipped as `a || (b && c)`, four times. The cause was esrap 2.2.10,
  the printer inside Svelte's compiler, not Rolldown as this file used to say. The lock file
  holds esrap at **2.2.11, the only version that works with svelte 5.56.1**: 2.2.12 and later
  leave TypeScript's `?` in the JavaScript and the build fails (svelte 5.63 with esrap 2.4.2
  gets both right). `src/lib/compilerParens.test.ts` compiles the real shapes and runs them:
  if it fails after an `npm update`, do not ship that update. Rules worth testing
  still belong in a plain `.ts` module.

## Editing hygiene
- The `.svelte` files here are large. After a context compaction, Edit's read-state is
  lost — re-Read a file before Edit-ing it, or the edit fails "File has not been read yet"
  / "String not found." Prefer several small precise edits over one giant replacement.

## Shipping (TestFlight)
- Use `scripts/ship.sh` — never hand-roll the pipeline. It gates on tests, uses the
  MANUAL signing setup (profiles "Buffy App Store" / "Buffy RestWidget App Store";
  automatic signing cannot archive headlessly — no registered devices), verifies the
  entitlements inside the signed binary, uploads, waits for processing, and ASSIGNS THE
  BUILD TO THE TESTER GROUP — uploads are invisible on the phone without that step.
- **Commit first.** The script refuses to start with a changed tracked file or a new file
  that is not a top-level `*.md` note, and checks again before the archive: what is on
  TestFlight is a commit. A dry run only warns. When a check fails, the project file is
  put back as it was FOUND (a copy, not `git checkout`), so a version number changed by
  hand survives.
- Release notes live in `docs/release-notes/<version>.txt`. For an App Store submission,
  once the version on App Store Connect has its build, notes, screenshots and age-rating
  answers, `node scripts/asc-preflight.mjs --strict` must say "Clear to submit": it fails
  on empty release notes, missing screenshots, no build attached, and age-rating questions
  Apple has added since (rules and tests: `scripts/listing-checks.mjs`). Screenshots: `npm run build:ios &&
  node scripts/gen-shots.mjs`, and LOOK at them; mark what only the web version shows
  with `data-web-only` and they leave it out.
- Gating commands are never piped (`test | tail` reads tail's exit code — this shipped
  a broken build once). `set -o pipefail` everywhere.
- Run the adversarial pre-ship review for any substantive feature; it has caught
  double-digit real defects per feature.
- After enabling any new capability on the App ID, regenerate the App Store profiles
  (they snapshot capabilities at creation).

## Testing
- `npm test` (vitest), `npm run check` (svelte-check must be 0 errors / 0 warnings),
  `npm run test:e2e` (Playwright; gesture tests use real mouse simulation — synthetic
  PointerEvent dispatch is unreliable). Every spec runs twice: Chromium, and WebKit at
  iPhone size, the engine the app really runs in (`--project=chromium` for a quick pass).
  A test of "within a second" stops the page's clock first (`stopTheClock`,
  e2e/fresh.ts): on a busy Mac the click itself has taken longer than that.
- The accessibility gates (`verify-hit-targets`, `-dynamic-type`, `-contrast`,
  `-a11y-phase1`, `-a11y-semantics`) read `build/`, so `npm run build:ios` first. ship.sh
  runs all five before every archive.
- The Health texts (the two permission strings in `Info.plist`, the privacy page) must
  name every type `HealthPlugin.swift` asks for: `src/lib/healthText.test.ts`. A change to
  the privacy page reaches people only when the WEBSITE is deployed too.
- Layout at the iPhone Duo's viewports + the fold transition:
  `npm run build:ios && node scripts/verify-duo-layout.mjs` — the fast check (ship.sh
  runs it before every archive), using the sizes and insets measured on the simulator
  plus two unmeasured stress poses (turned, Split View). It sets data-foldable itself,
  so it cannot see the native timing; the sticky contract is pinned by
  src/lib/hinge.test.ts. For a native change (HingePlugin, the scene/window path) also
  run the real thing: the iPhone Duo simulator on iOS 27.2, folded and unfolded from
  Device Hub (see Layout above).
- iOS compile check without signing:
  `xcodebuild ... CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO archive`.

## External services
- App Store Connect API key: `~/.appstoreconnect/private_keys/AuthKey_DUPV266J6S.p8`
  (issuer b0021702-5324-4cc1-9ddd-66a5a1535fe6, Admin). App id 6785999682; internal
  tester group 6e20b93c-fccb-46bd-be23-aaed076ea271. The API can manage capabilities,
  certs, profiles, builds, groups — but NOT app-group/CloudKit-container resources
  (Xcode only) and NOT `hasAccessToAllBuilds` (creation-time only).
- **"Today" is the phone's local day** (`$lib/today`, the `today` store, which notices the
  day turning while the app stays in memory). `whoop.today` and `recovery.current` answer
  nothing on any later day, and what was read before 04:00 is dropped in the morning
  (`nightIsOver`). Anything that waits for recovery on a tap uses `recovery.inTime()`.
  Whoop reads are given up after 20 s; the token exchange is only no longer WAITED for,
  because its answer holds the one live refresh token.
- Whoop: OAuth secret lives ONLY in Vercel env (`WHOOP_CLIENT_ID/SECRET`); no PKCE;
  refresh tokens rotate with no grace (single-flight + persist-before-use; tokens in
  Capacitor Preferences, not localStorage). API has no CORS → CapacitorHttp.
- CloudKit: zone-per-type + `CKFetchRecordZoneChangesOperation` (no queryable-index
  Dashboard step). Schema record types live in Dev + deployed to Production.

## Deliverables
- When generating any artifact for the user (backup, export, report), always print the
  absolute path and open/reveal it — never leave outputs to be hunted for.
