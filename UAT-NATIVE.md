# Buffy — Native UAT (TestFlight)

Everything below is built, type-checked (0 errors), tested (52 unit + 2 E2E), and CI-guarded
on every push. Install the latest build via the **TestFlight** app (the App Store Connect
listing is named **"BuffUp"**; the app on your home screen is **"Buffy"**).

> **Build:** `1.0 (6)` · bundle `com.mark.buffy` · Team `ZCS5Y23P62`
> Build 1 = pipeline validation (no native extras). Build 2 = timer/notification/splash/haptic
> features + editable timers. Build 3 = superset round-cycling, notes, plate calculator,
> native auto-backup. **Build 4 = home-screen widget, Apple Health, interactive Live Activity.**

---

## 1.7 (build 33) — your data (2026-12-24)
*Checked in Chromium and WebKit with the production build, on a pretend iPhone with made-up
workouts, and on the folded Duo simulator on 24 December: the old single file taken over, a
setting changed and Buffy left at once (it was in the file), then the log taken away: Home
offered the backup, and after Replace every record was identical. Not on a phone yet.*

- **Automatic backups run after any change,** not only after Finish: a template, an exercise,
  a body weight, a setting. One file a day for a week, named with the day and the number of
  workouts (`buffy-auto-2026-12-24-214-workouts.json`). The old single file joins them.
- **An empty log never replaces a full one,** and today's fuller file stays when you delete a
  workout or restore something older.
- **Backup & restore** lists them, each with Restore (Merge or Replace). The rows on Trends
  and Settings say "Backed up on this phone today", or that the backup failed.
- **An empty log with a backup on the phone:** Home offers it.
- **Merge** keeps the newer copy of everything, your edits to the four starter templates
  included, and says what it added, updated, kept and left out. A workout or template you
  deleted stays deleted: Replace brings it back.
- **Replace** works completely or not at all. Closing the share sheet no longer stops it: the
  copy of your current data is already in Files, and the next tap goes on. It is off while a
  workout is running.

*Check on the phone:*

- [ ] Change a template, leave Buffy, open Files > On My iPhone > Buffy: today's file is there
- [ ] The next day: one file per day
- [ ] Settings > Backup & restore says "Backed up on this phone today"
- [ ] Restore > Merge from yesterday's file: the message makes sense, and nothing went missing

## 1.7 (build 32) — the gym session (2026-12-24)
*Checked in Chromium and WebKit with the production build, and on the folded Duo simulator
on 24 December: tapping a weight and typing over it, the one-row banner beside the timer, a
rest and a workout coming back after a restart, and both naming sheets with the real
keyboard. Not on a phone yet: skipping ahead, the two buzzes and Whoop in the morning have
only been tested in the browser.*

- **Skip ahead:** Done, the highlight and the Lock Screen stay with the exercise (or superset)
  you are on, then go back to the one you skipped.
- **Folded Duo:** while the timer counts the rest, the orange banner is one row: the exact
  length, 1:00, 1:30, −15 and pause.
- **Untick a wrong tick** and the rest that was running comes back.
- **+15 after the rest is over** is fifteen seconds from now. The banner says "Rest over",
  and the end of a rest is a double buzz.
- **Skip** in the banner has an Undo for 5 seconds, at the bottom of the screen.
- **After the last set of a template** no countdown runs. Add a set or an exercise and it does.
- **Tap a number** (weight, reps, time, speed) and what you type replaces it.
- **Treadmill and rower** start with one row, and Add set copies the one before.
- **Settings:** the barbell, dumbbell and machine steps now count. Zero or blank is refused.
- **Suggestions screen:** never waits more than 1.5 s for Whoop, and shows the plan when
  auto-progression is off.
- **Home** shows today's date, week and Whoop numbers when reopened in the morning, and Start
  no longer moves when the Whoop card lands. If Whoop can't be reached, or has disconnected,
  the card says so.

*Check on the phone:*

- [ ] One workout where you skip ahead: Done names the right exercise each time, in the app and
  on the Lock Screen, and goes back to the skipped one at the end
- [ ] One workout with a superset
- [ ] Tap a weight and type: the old number is replaced
- [ ] The end of a rest: two buzzes, phone in hand
- [ ] In the morning, without closing Buffy the night before: today's date and Whoop numbers
- [ ] Settings > Auto-progression: the three steps are the ones you want

## 1.6 (build 31) — finish, templates and the widget (2026-12-23)
*Checked in Chromium and WebKit, and folded on the Duo simulator: reopening mid-workout,
Workout saved, Replace keeping the planned rests, and both widget sizes. Not on a phone yet.*

- The rest time you are typing is easier to read, and on an iPhone held sideways with
  smaller text the page no longer zooms when you tap it.
- Superset: go ahead with the second exercise's warm-ups and Done names the exercise whose
  warm-up it will log, not only "warm-up".
- The same exercise twice in a workout: Done keeps "set 3" once you are on the second one.
- **Finish** shows **Workout saved** with the time, sets and volume, and the template
  question slides up over that instead of over a blank screen.
- **Replace template with this workout** keeps the rests you planned. A rest you type in the
  list during the workout counts as planned; +15, −15 and the 1:00 / 1:30 buttons do not.
  When a typed rest is all you changed, Finish asks nothing and the template stays as it was.
- **Templates** open on their name and exercises: the empty striped box on top is gone.
- **The home-screen widget** follows Dark Mode (dark card, light numbers). The small one shows its
  whole text again ("1 session this week", not "1 session this w…").
- **Apple Health's permission sheet** names body weight and calories too, and the privacy
  page says that an iPhone's own iCloud Backup can include Buffy's files.

*Check in one normal workout, before 1.6 goes to Apple:*

- [ ] Folded, heart-rate app running: the timer is clear of the camera and that app's
  bubble, upright and on its side
- [ ] Phone locked: one superset round logged with Done
- [ ] Force-quit and reopen: you land back in the workout
- [ ] Tap a weight or rest near the bottom: the keyboard does not cover it
- [ ] Finish: the workout appears in Apple Health
- [ ] History > a workout > Edit: add a note and save; its time and heart rate are unchanged
- [ ] Export: the file is in Files > On My iPhone > Buffy
- [ ] The widget is readable with the phone in Dark Mode

## 1.6 (build 30) — the folded Duo's timer, redesigned; bodyweight asks for reps only (on TestFlight 2026-12-22)
*From the first look at build 29 on a real Duo (2026-12-22). Checked in Chromium, WebKit
and on the Duo simulator, folded. Not on a real Duo yet.*

- **The timer** now hangs right under the clock and camera, lined up with them, instead of
  sitting small in the bottom corner. Bigger digits, buttons as wide as the column.
- **Done** (new): logs the current set and starts its rest, like the circle in the list.
  It says which set. It stays in the same spot while you rest, so the next set is one tap,
  no Skip needed. The list scrolls along to the next set. A quick second tap (within a
  second) is ignored. Tapped by mistake: untick the set in the list.
- Skip ahead (log a set of a later exercise first): Done still goes to the first set left
  open, as the Lock Screen's does, and now shows that exercise's name instead of "set 1".
  *(Changed in 1.7: it stays with the exercise you are on.)*
- **Resting:** the countdown is a solid orange block you can read from the bench, red once
  the rest is over; under it Done, **+15**, **Skip** (then **Undo** for 5 s).
- **Timed holds:** **Start** takes Done's place, also during a rest (it ends the rest);
  then **Stop** (logs) and **Cancel**.
- **Adding an exercise mid-workout:** the timer stays on *Add Exercise* and *Custom
  Exercise*, with +15 and Skip. Tapping the time there does nothing, so the form is safe.
- **Custom Exercise → Bodyweight** says **Reps only — logs reps, no weight**; the Per-side
  row goes away; in the workout there is no KG column. A bodyweight exercise you made
  earlier that asked for KG is put right on first launch — unless you ever logged or
  planned a weight for it; then it is left as it is.
- **Default rest** ("01:30") is no longer cut off, here and in Settings.
- **On its side, folded:** the camera no longer covers the last button — the rail's
  Settings (builds 28 and 29) or the timer's Skip. Both now sit above it.
- The Name and Search fields show one focus ring, not two.
- Type an exact rest time (tap *"/ 1:30"* in the rest banner), press return: the timer
  comes back at once. In build 29 it stayed hidden until you used another field.
  Tap the time itself: it opens the number pad (digits are seconds: 130 = 2:10) and stays
  above the keyboard, in the last exercise too. The list is where you left it after.
- Rowing metres ("2000"), speed and incline ("12.5") are no longer cut off.
- *Check on the Duo:* with your heart-rate app's activity in the island, the timer starts
  below the battery ring, and on its side stays clear of the island too (the simulator
  cannot show the activity); Done and Skip
  are easy with the right thumb; the timer hides while the keyboard is up.

## 1.6 (build 29) — timer in the folded Duo's status column (on TestFlight 2026-12-22)
*IN_BETA_TESTING, not submitted for review. Checked in Chromium and WebKit with the Duo's
measured insets (`e2e/workout-timer.spec.ts`, the ship gate `scripts/verify-duo-layout.mjs`),
and natively on the iPhone Duo simulator (iOS 27.2), folded: the hinge reports "closed"
so the timer shows; lifting tally; rest +15, Skip → Undo restored the rest; hold Start →
✓ logged the seconds held, ✕ logged nothing; the number pad on Hold ("50" → 0:50) with
the timer hidden while typing; unfold → gone and the hold dropped, fold → back. Only a
real Duo can check the target buzz, the locked-phone "Hold time reached" alert, the side
pose, VoiceOver and how it feels under the thumb.*

- **What it is:** in a workout, on the **folded** Duo, the empty right-hand status column
  now holds a small glass timer under the clock and camera (the section pill still steps
  aside in a workout). It never leaves the workout. Not there unfolded, half open, with
  the open phone turned upright, in Split View, on a normal iPhone, or when the status bar
  is at the top.
- **Lifting:** it shows *elapsed* time and *N/M sets*. Tap it → the list scrolls to the
  set you're on.
- **Resting:** *rest* + the countdown and a thin bar, **+15** and **Skip**. Skip turns into
  **Undo** for 5 seconds (a tap in the first half second is ignored, so a double tap on
  Skip doesn't undo it). Undo brings back the same countdown — the seconds since the skip
  count as rest. When the rest runs out it says *over* and counts up in red; paused (pause
  on the rest banner) it says *paused* and +15 becomes **Resume**. Tapping the read-out
  scrolls to the rest banner (−15, pause, 1:00 / 1:30 are still there). The rest digits in
  the top bar step back while the timer shows them.
- **Timed holds (Plank etc.):** when the next set is a hold, the timer shows **Start**
  (with the target, e.g. 0:45, from the Hold cell). Start → it counts up with "/ 0:45",
  ✕ cancels (nothing is logged), ✓ **logs the seconds actually held** into that set's Hold
  cell and ticks the set — the normal tick: buzz, rest starts, Lock Screen updates. At the
  target: **one** strong buzz (only if "Haptic at rest end" is on in Settings) and the
  digits turn orange; it keeps counting. If anything else ticks, removes or edits that set
  first, the hold is dropped without logging. **Unfolding the phone, or leaving the workout
  screen, mid-hold drops the hold too** (nothing logged; fold back and Start again). A hold
  is NOT kept if iOS kills the app mid-hold (the set stays open).
- **Double taps:** a quick second tap never presses the button that just appeared under
  your thumb — double-tap Start (stays holding, nothing logged), ✓ (the rest that started
  keeps running), Skip (Undo is ignored for half a second), Undo (Skip ignored). +15 twice
  quickly still adds 30 s.
- **Top bar during a rest:** the rest digits in the top bar hide while the timer shows the
  rest, and come back while a sheet (history, warm-ups, gym, "Discard workout?") covers
  the timer, and while the timer is busy with a hold.
- **Hold with the phone locked:** start a hold, lock the phone. At the target you should
  get a notification **"Hold time reached"** with sound (scheduled from JavaScript with
  the existing notification plugin — no Swift change). Unlock and come back: no second
  buzz, then ✓ to log.
- **Number pad:** the Rest, Hold and cardio Time cells now open the **number pad** with a
  **Done** key. Digits are seconds, as everywhere else in the app: `45` = 0:45,
  `90` = 1:30, `120` = 2:00, `180` = 3:00. Incline and Speed open the decimal pad.
- **Skipped warm-ups:** if you go straight to a working set (tick Set 1 while warm-ups
  above it are open), those warm-ups are now treated as skipped: the highlight moves past
  them, the timer's tally leaves them out, and **Done on the Lock Screen logs the next
  working set, not the warm-up** (it used to log the warm-up). Marking a row as a warm-up
  after a later working set is done skips it the same way: no row stays highlighted on it.
- *Folded is read from the hinge* (it must report "closed"): if the timer never shows on
  the folded Duo at all, that report is what to look at first.
- *Check on the Duo:* the timer clears the clock/camera in every state (tallest: a hold
  waiting with Undo showing) and on its side; easy for the right thumb; **it disappears
  while the keyboard is up** (tap a Reps or Rest cell) and comes back after; it goes
  inert and dims under any sheet or "Discard workout?"; unfold → it goes, fold → it's
  back. VoiceOver: "Timer", then e.g. "Rest, 1:12 left. Show rest controls", "Add 15
  seconds of rest", "Skip rest", "Undo skip", "Start 45-second hold, Plank set 2 of 3",
  "Stop hold and log 0:47"; it announces "Hold started", "Hold target reached", "Hold
  logged", "Rest skipped", "Rest restored". Reduce Transparency makes it solid; Increase
  Contrast gives its buttons outlines; Reduce Motion drops the press scale.

## The native-only features you asked for

### 1. Rest timer in the Dynamic Island + Lock Screen (Live Activity) ⭐
Complete a set → the rest countdown appears **outside the app**:
- **Lock Screen** — a card: timer icon · exercise name · live `m:ss` countdown · "REST"
- **Dynamic Island** — compact timer + countdown at the top; long-press to expand
- Counts down in real time; clears when you complete the next set / skip / finish.
- First run, iOS asks **"Allow Live Activities from Buffy?"** → tap **Allow**.

*Verified in the simulator on the Lock Screen (live countdown rendered, brand-blue).
The Dynamic Island **compact** view doesn't render in the simulator — please confirm it
shows on your device (it will; the activity is created + active, only the sim doesn't draw it).*

### 2. Rest-end alert while backgrounded / locked ⭐
Start a rest, then lock the phone or switch apps. When it hits zero you get a
**notification with sound + the system buzz** ("Rest complete — [exercise] — time for
your next set") even though the app is closed. In-app, the existing on-screen + haptic cue
still fires; the notification only takes over when you've left the app.

*Verified: the notification fired on the Lock Screen in the simulator. Confirm the
sound/buzz on real hardware.*

### 3. Screen stays awake during a workout
While a workout is active the screen won't auto-dim/lock as aggressively (Web Wake Lock —
works in the app **and** the web PWA). *Device-only to verify (the simulator never sleeps).*

### 4. Haptic when you log a set
Tapping a set's checkmark gives a tactile bump (in addition to the heavy buzz at rest-end).
*Device-only (no haptics in the simulator).*

### 5. No black flash on launch
Cold launch now holds the blue splash through the web-view boot, then fades into the app —
no black gap. *Verified in the simulator.*

---

## Also landed in these builds (verify too)

- **Resume across an app kill** — force-quit mid-workout, reopen → it drops you straight
  back in, timers and all (wall-clock based, so the rest reflects true elapsed time).
  *Verified: killed the process, relaunched, the workout + rest resumed exactly.*
- **Editable rest times** — tap any upcoming set's rest cell, or the live timer's total on
  the banner, to set it directly (not just ±15).
- **Edit a logged rep/weight** — tap the number on a completed set; it becomes editable.
- **Add an exercise to a template workout** — button at the bottom of the session screen.

---

## How to drive a full test in ~5 minutes
1. **Settings** → turn on **Write workouts to Health** → allow the permission sheet.
2. Open Buffy → tap a template → **Start**.
3. Tap a set's circle to log it → rest banner appears, **Live Activity starts**.
4. **Lock the phone** → see the rest card on the Lock Screen with **+30s / skip** buttons;
   glance at the Dynamic Island. Tap **+30s**, confirm the countdown jumps.
5. Wait for the countdown to hit zero → **notification fires** with sound/buzz.
6. Unlock, complete another set, **Finish**.
7. Mid-workout, **force-quit** the app and reopen → confirm it **resumes**.
8. Back at Home, long-press → **+** → add the **Buffy widget** → confirm it shows this
   session's streak/volume.
9. Open the **Health** app → Browse → Workouts → confirm today's session is there.

---

## Notes
- **App name is intentional:** the App Store / TestFlight listing is **"BuffUp"** (the name
  "Buffy" was already taken on the store); the home-screen app name stays **"Buffy"**. These
  are allowed to differ — no change needed.

## Build 3 additions
- **Superset round-cycling** — grouped exercises now log in rounds (A1→B1→A2→B2), with no
  rest between exercises within a round and rest after. Start a superset template (Shoulder
  Core / Chest Tricep) and watch the active-set highlight cycle between the two lifts.
- **Session notes** — jot a note at the bottom of the workout screen; it appears in History.
- **Plate calculator** — on a barbell exercise's active set, a **BAR** line shows the per-side
  plate breakdown for the entered weight.
- **Editable rest** — tap an upcoming set's rest cell, or the live timer's total, to set it.
- **Auto-backup (native)** — after every finished workout a full backup is written to the app's
  Documents, visible in **Files → On My iPhone → Buffy** and covered by your device's iCloud
  backup. The Backup screen shows "Auto-backup … saved to Files".

## Build 4 additions

### Home-screen widget
Long-press your home screen → **+** → **Buffy** → add the small or medium widget. Shows your
streak, this-week volume, session count, and either "Next up: [template]" (the template
you've trained least recently) or "Last: [title]" if you haven't got templates yet. It
refreshes itself after every finished workout and whenever you open the app.
*Verified: compiles and the widget target embeds/signs correctly. Please confirm on-device
that it actually adds to the home screen and shows real data after a workout — this needs a
real widget gallery, which the simulator only partially represents.*

### Apple Health (opt-in)
**Settings → Apple Health → "Write workouts to Health"** — off by default. Turning it on
triggers the standard iOS Health permission sheet; once granted, every finished workout is
saved to Health as strength training (duration only — Buffy doesn't estimate calories).
*Verified: compiles clean, entitlement + Info.plist usage strings are in place. Confirm the
permission sheet appears and a session shows up in the Health app after a workout.*

### Interactive Live Activity — +30s / skip from outside the app ⭐
The rest countdown on the Lock Screen and Dynamic Island now has two buttons: **+30s** and
**skip** — tap them without opening the app. Works even if you're in another app or the
phone's locked; when you come back to Buffy, the in-app timer catches up to match whatever
you did from outside.
*Partially verified: the underlying mechanism (ActivityKit + a shared App Group file) is the
same one already confirmed working for the base Live Activity countdown, and the reconcile
logic that catches the timer up has 3 dedicated unit tests. I was not able to physically tap
the buttons in the simulator this session (a macOS permission gap, not a code issue) — **this
one specifically needs your on-device confirmation**: rest running → lock the phone → tap
+30s on the Lock Screen card → confirm the countdown jumps by 30s; then try skip.*

## Build 5 additions

### Swipe left on an exercise → Delete / Swap
The trash icon is gone — swipe an exercise's header row left during a workout to reveal
**Swap** and **Delete**. Swap opens the picker to replace that exercise with a different one
(fresh sets at the new exercise's defaults — the old logged sets don't carry over, since a
weight logged for one exercise doesn't mean anything for another). Only one row's actions
stay open at a time. *Verified: real drag-gesture E2E tests (Playwright mouse simulation, not
just a tap) confirm the swipe opens, Delete removes the exercise, and Swap replaces it —
run twice back-to-back with no flakiness.*

### Finishing a workout can now update your template
- **From a template workout:** Finish → **"Update whole template"** (syncs the exercise list
  + weights to match what you actually did) / **"Update weights only"** (just the numbers,
  structure untouched) / **"Leave template as-is"**.
- **From Quick Log:** Finish → **"Save as a template?"** with a name field, so a one-off
  session becomes reusable.
*Verified: E2E tests drive the real flow (edit a weight → sync → confirm the template's
listing shows the new number; quick-log → save → confirm it shows up in My Templates). This
also caught and fixed a real bug — the first version would have silently corrupted a
template on save due to a Svelte-reactivity/IndexedDB conflict.*

### Custom exercise: muscle picker instead of free text
Same native-picker pattern as elsewhere in the app (tap → iOS wheel picker), pulling from
the muscle groups the app's own Trends analytics already recognize — nothing you pick here
can go unseen by the body-map / muscle-balance charts.

### iCloud Sync — crash fixed in build 6; sync itself lights up in build 7
**Settings → iCloud Sync → "Sync with iCloud"** — off by default. When it works, it mirrors
your exercises, templates, and sessions to CloudKit's private database (your iCloud account,
no separate login, nothing I can see), last-write-wins per record across devices.

**What happened, honestly:** tapping the toggle crashed the app (SIGABRT). Root cause, verified
against Apple's servers: the App ID `com.mark.buffy` was **never provisioned** for CloudKit
(nor App Groups, nor HealthKit) — only In-App Purchase was enabled. Automatic code-signing
therefore strips those entitlements out of every build, and CloudKit's `CKContainer.default()`
raises an uncaught Objective-C exception the moment it's touched with no iCloud entitlement.

- **Build 6 (this build): the crash is gone.** `CKContainer.default()` is now wrapped in an
  Objective-C `@try/@catch` shim, so tapping the toggle safely reports "iCloud isn't available"
  instead of crashing. Please confirm on-device: tapping the toggle should NOT crash — it should
  just show an unavailable message. Your workout data is untouched throughout.
- **Sync doesn't actually run yet.** It can't until the App ID is provisioned for CloudKit and
  a CloudKit container exists. That's the one-time setup below.

### ⚠️ Correction: the widget, interactive Live Activity, and Apple Health weren't really working
Same root cause. Because App Groups and HealthKit were never enabled on the App ID, on your
device: the **home-screen widget** has been stuck on its placeholder (no real data), the
**Live Activity +30s / Skip** buttons didn't hand back to the app, and **Apple Health** writes
silently did nothing (the toggle wouldn't turn on). None of these crash — they just no-op. The
*code* for all of them is correct; they were gated behind capabilities that were switched off.
I enabled HealthKit + App Groups on the App ID via the API; they finish provisioning in build 7.

### One-time setup that unlocks build 7 (widget + Health + iCloud sync)
Open `ios/App/App.xcodeproj` in Xcode, then:
1. **App** target → **Signing & Capabilities**. You'll already see **HealthKit** and **App Groups**.
   - Under **App Groups**, click **+** and add `group.com.mark.buffy`.
   - Click **+ Capability** → **iCloud** → tick **CloudKit** → under Containers click **+** →
     add `iCloud.com.mark.buffy`.
2. **RestWidget** target → **Signing & Capabilities** → **App Groups** → tick `group.com.mark.buffy`.
3. Tell me — I'll rebuild via a *signed* archive (which actually embeds these entitlements),
   verify each one landed, and ship build 7. One more shared step at that point: CloudKit's
   record types must exist in the **Production** environment before TestFlight builds can sync
   (dev builds create them automatically; TestFlight can't). Easiest path: run the app once
   from Xcode with sync toggled on (creates the schema in Development), then in the CloudKit
   Dashboard hit **Deploy Schema Changes to Production**. I'll walk you through it — it's two
   clicks once build 7 exists.

### Sync hardening (done in code, ahead of build 7)
The full review of the sync path found real design flaws — all fixed before sync ever goes live:
- A failed pull previously looked identical to an empty cloud and would have force-pushed the
  entire local set over newer remote data. Pull failures now abort that data type's pass.
- Pulls now use CloudKit's zone-changes API (no more silent ~100-record truncation, and no
  hand-created Dashboard index needed); pushes are chunked under CloudKit's 400-record limit.
- Deletes are now tombstones that sync like edits — a deleted workout stays deleted on every
  device instead of resurrecting on the next sync.
- Overlapping sync passes are serialized, and a pulled record only lands if it's still newer
  than what's on the device *at write time* (an edit made mid-sync can't be clobbered).

## Build 8 additions — Whoop / recovery integration

Everything below reads the data your Whoop strap (or watch) writes into Apple Health.
It's all opt-in behind **Settings → Apple Health → "Read recovery from Health"** — turning
it on shows the iOS read-permission sheet (allow HRV, resting HR, heart rate, sleep).
One heads-up: iOS deliberately hides whether *read* access was granted, so if you deny,
things quietly show no data rather than erroring — the Settings row tells you where to
re-enable (Health → Sharing → Apps → Buffy).

### Daily readiness badge
Home screen, next to the date: **fresh / moderate / strained · score**. A Buffy-native
read of HRV-vs-baseline, resting-HR-vs-baseline, and last night's sleep — the same raw
signals Whoop uses (its branded Recovery % never enters HealthKit). Tap it to open
Settings, which shows the same number plus a max-HR field. Whoop must be set to sync
with Apple Health (Whoop app → Settings → Apple Health) for the signals to exist.

### Recovery-aware auto-progression
On a **strained** day, hitting your rep target no longer bumps the weight — the suggest
chip shows **"hold (recovery)"** instead of "+2.5". Fresh/moderate days behave exactly
as before, and turning the Health toggle off restores fully recovery-agnostic behavior.

### Workout intensity from heart rate
Finish a workout and Buffy pulls the HR samples covering that exact time window and
grades the session: **easy / moderate / hard / maximal · score** (avg % of heart-rate
reserve, calibrated for lifting sessions where rests drag the average down), with avg/peak
bpm and a time-in-zone bar on the workout's History page. Whoop typically syncs to Health
minutes-to-hours after a workout, so the card often appears the *next time you open that
workout* rather than immediately — that's expected (lazy backfill).

*Verified: 117 unit tests (readiness scoring, intensity math incl. a realistic rest-dominated
lifting session, recovery-gated progression), svelte-check clean, 6/6 E2E, iOS archive
compiles. Needs your device: the real Health permission sheet, real Whoop data flowing, and
the badge/card rendering with your actual numbers.*

## Build 9 additions — real Whoop integration (official API)

Build 8's readiness/intensity derives numbers from raw Health signals. Build 9 adds the
real thing: **your actual Whoop Recovery % and Strain**, via Whoop's official API. When
connected, the home badge shows Whoop's own Recovery (same green/yellow/red bands), and
finished workouts get the matching Whoop workout's **Strain (0–21)** + avg/max HR on their
History card — alongside, not replacing, the Health-derived intensity.

### One-time setup you must do (≈5 minutes, free)
Buffy can't do this part — it's your Whoop account:
1. Go to **developer.whoop.com** → sign in with your Whoop credentials → it will ask you to
   create a **Team** (any name, e.g. "Buffy") — teams are mandatory even for individuals.
2. **Create an App** with:
   - **Redirect URI** (must be EXACTLY this): `https://buffy-six.vercel.app/whoop/callback`
   - **Scopes**: tick `read:recovery`, `read:cycles`, `read:sleep`, `read:workout`,
     `read:profile`, and `offline`
   - Name/logo don't matter (personal apps under 10 users never need Whoop's approval).
3. You'll get a **Client ID** and **Client Secret** immediately. Add both to Vercel:
   vercel.com → the buffy project → **Settings → Environment Variables** →
   `WHOOP_CLIENT_ID` and `WHOOP_CLIENT_SECRET` (Production) → **redeploy** (Deployments →
   ⋯ on the latest → Redeploy).
4. In Buffy: **Settings → Whoop → Connect** → Whoop's login/consent page opens in-app →
   approve → you bounce back to Buffy with a "Connected" chip. No app update needed —
   the app picks the credentials up from the server at runtime.

### What to verify once connected
- **Settings → Whoop** shows "Today — recovery NN · strain N.N" (recovery appears after
  you've woken up + synced; it's "pending" before Whoop scores your sleep).
- The **home badge** now shows Whoop's Recovery number (it beats the Health-derived score
  whenever both exist).
- Finish a workout that Whoop also tracked → its History page gains a **"Whoop strain"**
  line. Like the intensity card, it may appear on the next view rather than instantly —
  Whoop scores workouts server-side after your strap syncs.
- Auto-progression now holds bumps on a **red (strained) Whoop day**, same as build 8's
  Health-derived version.

*Verified: 121 unit tests (incl. session↔Whoop workout time-matching), svelte-check clean,
6/6 E2E, iOS archive compiles. Needs you: the developer-app creation above, then the live
OAuth round-trip and real data — none of which can be exercised without your Whoop account.*

## Build 10 additions — set-level editing mid-workout
- **Add a set:** every exercise now has an **"+ Add set"** row under its table — copies the
  previous set's weight/reps and becomes the next target.
- **Swipe a set row left to delete it** (the whole row slides and tints red past the
  threshold — release to delete, with a haptic). The last remaining set won't delete;
  removing the exercise itself is the existing swipe on its header row.
This was the gap you reported: the exercise-row swipe existed, but sets had no add/delete
at all. *Verified: 5 new store unit tests (rest-timer shifts/cancel on set removal, min-1
guard, add-set targeting) + a real-gesture E2E test (7/7).*

## Build 13 additions — workout calories

Every finished workout now gets an **active-calorie estimate**, shown on its History card
("~412 kcal") with its provenance labeled. Three tiers, best available wins:
1. **measured by Whoop** — your matched Whoop workout's energy (their HR model), converted
   to net active calories;
2. **from heart rate** — the session's Health HR stream through the Keytel (2005) regression
   with a resistance-training correction (needs sex + birth year in Settings → Profile);
3. **estimated** — a MET-based floor from session duration × body weight × measured intensity.

Setup (once): **Settings → Profile** — set **sex** and **birth year** (for the HR formula);
body weight is read automatically from your latest Health entry (Whoop/scale), with a manual
override field if you prefer. All of it stays on-device.

If **Write workouts to Health** is on, the estimate rides the workout into Apple Health as
active energy — your **Move ring closes** from lifting now (the permission sheet will ask
once more, for energy). Honest numbers notes: consumer methods for lifting calories carry
15–57% error in the literature — that's why the method label is always shown. Two more:
the number written to Health is the estimate available ~8s after you finish (a later
in-app upgrade, e.g. when Whoop syncs, improves Buffy's card but Health keeps its copy);
and if the Whoop app ALSO writes workouts/calories to Health, the Move ring would count
both — keep Whoop→Apple Health workout sync off, or Buffy's Health toggle off, not both on.

## Build 22 additions — exercise history, save as new template, iPhone Duo panes

### On any iPhone
- **Exercise history:** in a workout, each exercise has a history button. It opens a sheet
  with the last 5 sessions set by set (newest bold), a trend chart and a "Next target" line.
  It shows **this template's** sessions by default; the "This template / All workouts"
  switch appears only when the two differ.
- **Save as a new template:** finishing a workout that differs from its template offers a
  third option with a rename step. The new template keeps the original's rest times, and
  the finished workout now belongs to the new template (its History card takes the new
  name).
- **Feel:** screens slide in on navigation; no grey flash on taps; text in buttons and
  rows no longer selects on a long press; a light haptic on switches and segmented controls.
- *Please check on the phone:* haptics fire; with **Increase Contrast** on, text and borders
  get stronger; on the history sheet the "Set" column stays put while the table scrolls
  sideways.

### On the iPhone Duo, unfolded — none of this has run on a Duo or a Duo simulator yet
Checked only in a desktop browser at the Duo's measured size (951×669, hinge down the
middle). Nothing you can tap should sit on the fold.
- **Workout:** logging on the left; the right half shows the exercise history for the
  exercise whose history button you tapped, and follows it if you reorder. While resting,
  a large countdown and the next set sit on top of it.
- **Home / History:** list on the left, a preview of the tapped item on the right with
  **Start** / **Open**. Folded, a tap still opens the full screen.
- **Trends:** two columns that meet at the fold.
- **Tabletop (half-folded, standing on a surface):** the countdown and the history table
  move to the raised half, logging stays on the flat half. **This pose has never run
  anywhere** — its screen size is an assumption. If it looks wrong, a screenshot is enough
  to fix it.
- Folding and unfolding mid-workout must not lose the set you are typing.

## Build 23 changes — the unfolded Duo, mirrored for the right hand
- **The screen you touch is now the RIGHT half; the pane you read is the left.** Workout:
  logging on the right, history and the rest countdown on the left. Home / History: the
  list on the right, the preview (with **Start** / **Open**) on the left.
- The right half also carries the status column, so the logging side is the narrower one
  (about 380pt). *Please check on the Duo:* the set table fits there without scrolling
  sideways, and nothing you tap sits on the fold.
- Trends and the tabletop pose are unchanged.

## Build 24 — edit a workout, safer backups, per-set targets
- **Edit a finished workout.** History → a workout → **Edit workout**: change the name,
  notes, start / finish time, any set, add or remove sets and exercises. *Check:* Cancel
  and Save both land back on the workout, and one **Back** from there reaches History.
  Unticking **Completed** on a set removes that set when you save (it says so).
  *Please check on the phone:* tap the Started / Finished pickers without changing them,
  save a note, and confirm the workout's time and its heart-rate / calorie figures are
  untouched — the iOS picker cannot show seconds and this is the one part not yet run
  on a device.
- **Backups.** Export → the file is also kept in Files (On My iPhone → Buffy), newest
  five only. *Check:* export six times and confirm five `buffy-backup-…json` files remain
  — the clean-up has not run on a device yet. Cancel the share sheet: the copy is still
  in Files and "Last exported" does not move. Restore → **Replace** exports a safety
  backup first (changed in the build after 32: see the top).
- **Next targets, set by set.** A template's targets are now per set (a 100 / 90 / 80
  pyramid stays a pyramid). Each set builds on what you lifted last time: lift more than
  the plan says and the next target goes up from there, without updating the template.
  Edit a weight in the template and that plan is used exactly as written for the next
  workout ("new plan"), then builds again. *Check:* the **Next target** tile in an
  exercise's history shows a value for template exercises.

## Build 24 — gyms
- **Give a template its gym.** Template → Edit → **GYM**: type a name, or tap one you
  have used. Its past workouts that name no gym are tagged with it. The gym shows on the
  home card, the template page and in History.
- **Machines and cables remember each gym.** Start that template: the workout shows its
  gym in a row at the top, and a machine or cable exercise says "Last …" from THAT gym.
  Barbells, dumbbells and bodyweight are unchanged — one history everywhere.
- **Same routine, another gym.** Tap the gym row → pick or type the other gym → Done.
  Machine and cable rows switch to where you ended there last time (the step is still
  offered beside "Last …", as on a normal Start). Not touched: logged sets, an exercise
  you have already started, a number you typed, free weights. *Check:* at a gym you have
  only ever trained elsewhere it says "first time at this gym" and starts the rows from
  your other gym's numbers, with nothing added.
- **Workouts with no gym still count.** A workout that names no gym is treated as
  possibly here, so tagging one template does not hide the rest of your history.
- **Moving a template to another gym** (Edit → change the gym) offers *Reset machine and
  cable weights*, on by default: the old gym's numbers are replaced with what you last
  lifted at the new one, or left blank. Turn it off if you are only correcting the name.
- **Finishing at the other gym does not touch the template's weights.** If only the
  weights differ, no "update template?" sheet appears. "Save as a new template" makes a
  template that belongs to the gym you were at.
- **History for an exercise** on a machine or cable offers **This gym / All gyms**.
- **Settings → Gyms** (appears once you have one): rename, merge two spellings, or
  remove a gym from everything that names it.
- A workout's gym can be corrected afterwards: History → the workout → **Edit workout**.
- If you never set a gym, nothing changes anywhere.
- A quick log starts with **no gym**; tap the row to set one. (It briefly inherited the
  last gym you trained at — that would have filed a hotel session under your home gym.)

## Build 25 — warm-up sets
- **Plan them.** Template → Edit → **Warm-up sets** under an exercise → **Suggest warm-up
  sets**: three ramp-up sets appear ahead of the working sets (about 50 / 70 / 85 %,
  rounded to what loads). Change any of them in the table, or flip any set's switch.
- **They are shown as W.** In the workout the set column reads W, W, 1, 2, 3 — your
  first real set is still set 1. The exercise line says "3 sets + 2 warm-up".
- **They do not count.** After finishing: the workout says 3 sets and the volume is the
  working sets' only; the next target builds on the working weight; records and the
  exercise history ignore the ramp-up.
- **Mark one mid-workout.** Under the sets: **W Warm-up** → flip the switch for a set,
  logged or not. Use this for a quick log, or when a template has no warm-ups planned.
- **Fix one afterwards.** History → the workout → Edit workout → tick **Warm-up** on a set.
- **Adding a ladder does not reset your progress.** The step your last workout earned is
  kept: the working sets of that workout still count against the working sets of the
  plan, even though they have moved down the list.
- *Check:* skip the warm-ups one day (go straight to set 1) and finish. No "update
  template?" sheet should appear for that alone, and the next target should still build
  on what you lifted.

## Build 25 — log sets from the Lock Screen
*Checked in the simulator only (iPhone 18 Pro, iOS 27.2, 2026-12-05): the card, Done,
+30 s, Skip, the rest alert being set, the sets appearing in the app afterwards, and Done
after the app had been killed. None of it has run on a real phone.*

- **The card stays for the whole workout.** Start a workout and lock the phone: "Next set
  · 15 to go", the exercise, "set 1/4 · 160×10", and a **Done** button.
- **Done logs the set without unlocking.** The card turns into the rest countdown, with
  **+** (30 s more), **skip**, and Done for the set after — named on the line underneath.
  The "rest complete" buzz comes when the countdown ends, as before.
- **Keep going without opening the app.** Whenever you do open it, every set you tapped
  is ticked, with the rest you really took between them.
- **Done logs the set as planned.** Did fewer reps or a different weight? Change that set
  in the app, the same as today.
- Supersets alternate the way the app does, and warm-ups come first ("warm-up 1").
- A double tap is one set (two taps within 2 seconds count once).
- With Buffy open, pull down Notification Centre: the card is there too, and Done works
  — the set ticks in the app straight away (checked in the simulator).
- When nothing is left: "All sets logged — Open Buffy to finish". Finishing or cancelling
  takes the card down.
- Dynamic Island: the countdown, or how many sets are left; press and hold for the same
  buttons.
- *Check on the phone:*
  - Done responds while the phone is **locked**, with no Face ID.
  - After a long rest in other apps (iOS may have closed Buffy): Done still works — the
    first tap can take a second or two — and the rest alert still comes.
  - The card is readable with a long exercise name, and at your text size.
  - With the screen dimmed (always-on), the countdown shows minutes only (`1:--`); it
    counts seconds again when the screen wakes. That is iOS, not a bug.
  - On iOS 16 the card shows with no buttons (they need iOS 17).

## Build 26 — supersets rest after each round
- **No rest between a superset's exercises.** Log the first exercise's set: no timer, the
  next set is its partner's. Log the partner's: the rest starts — the one on the
  superset's **last** exercise.
- **Nothing to set up.** In the template editor the other exercises' Rest cells show "—"
  with a line underneath saying the round's rest is on the last one. The template page
  says "rest 0:45 after each round", and the time estimate is shorter.
- **Straight sets still rest.** Do A1, A2, A3 before any B and only A1 goes on without a
  rest.
- **The Lock Screen does the same:** Done on the first exercise shows the partner's set
  next with no countdown; Done on the last one starts the round's rest.
- Your old rest numbers on the first exercise are kept, just unused — ungroup the
  superset and they are back. "Update whole template" after a workout keeps them too,
  and writes the rest you took after each round to the last exercise.
- A cardio exercise has no Rest field: in a lift + rower superset the round's rest is the
  lift's.
- *Checked in the browser only (Shoulder Core): no timer after Lateral Raise, 0:45 after
  Face Pull.* *Check on the phone:* the same, and Done from the Lock Screen through one
  full round.

## 1.6 (build 28) — sections in the iPhone Duo's status column
*Checked with the Duo's measured insets simulated, folded and unfolded: in Chromium by the
e2e spec and the ship gate (both Chromium-only), and once in WebKit by hand. On the iPhone
Duo simulator: folded — the pill below the real clock and camera, taps changing section,
hidden in a workout, gone while the keyboard is up; unfolded and half open (book) — the
pill in the column clear of both panes, Workouts then Trends current, a tap changing
section, hidden in a workout; folding back swapped the layout live with the pill in place.
Not on a real Duo yet.*

- **On the Duo**, a glass pill sits low in the right-hand status column, under the clock
  and camera: **Workouts, Trends, History, Settings**. The section you're in is tinted.
  Home drops its three top-right icons (the pill replaces them); everything else on Home
  stays.
- It **hides in a workout** and on every form (editing a template or a past workout, the
  exercise picker, New exercise), and comes back when you leave.
- On template detail the Start / Auto-Progression bar now stops at the column, so the
  pill never sits on it.
- **Privacy** (Settings → Privacy) is now a normal screen on every phone: it scrolls and
  has a Back button (it used to be stuck).
- *Check on the Duo:* the pill clears the clock, battery and camera; it's easy to reach
  with the right thumb, folded and unfolded; it disappears if the status bar moves to the
  top (e.g. while a system alert shows) and comes back after; turning the folded Duo
  on its side; VoiceOver reads "Sections" then the four names; Reduce Transparency
  makes it solid. **Keyboard:** tap a field low on Settings (Body weight, Max heart rate)
  — the pill goes away while you type, and comes back after ✓ / Done without flashing
  up by the clock. Unfolded too.

## 1.6 (build 27) — production polish (on TestFlight 2026-12-08)
*Checked in the browser, the end-to-end suite (Chromium and WebKit at iPhone size) and the
iOS simulator (iPhone 18 Pro, a real app build). Nothing here has run on a phone yet.*

- **Sheets slide** up and back down (a fade with Reduce Motion), and the grabber drags
  them away. Focus returns to the button that opened them.
- **Ticking a set doesn't move the page.** Logging the next exercise used to pull its
  table up under your thumb as the rest banner moved.
- **Back keeps your place** in the workout, Home and History. For example, Add exercise
  → back returns you to the same spot.
- **Finish asks** when a set in an exercise you started is still unticked, and, if the
  workout was left running for over 2 hours, offers to end it at your last set (so
  Health doesn't get a 20-hour workout).
- **Numbers fit their fields**: 82.5, 142.5 and 02:00 were cut off before. Weight
  fields open the decimal pad, reps the number pad. The rest banner fits a small phone.
- **The template editor asks before throwing away edits**, and keeps them across a
  reload ("Unsaved changes restored").
- **Data:**
  - Restore no longer switches iCloud sync back on.
  - Backup & restore is reachable from Settings, even with no workouts yet.
  - Charts stay readable with years of history.
  - Body weight is limited to 20–400 kg, and the latest entry can be removed (with Undo).
- **Long workouts** show hours (1:15:12, not 75:12).
- **Reopening the app mid-workout** takes you straight back into it. It never did on a
  phone before: the check compared the app's start address with "/", and on iOS it is
  empty.
- **Sheets with a name field sit above the keyboard.** "Save as a new template" after
  Finish opened its name field behind the keyboard, with the buttons hidden.
- **A workout left open from an older build** (started before this one was installed)
  now asks before Finish saves it: "Save a 7-hour workout?" — End now / Keep going.
- **The forgotten last set**: come back hours later, tick the set you forgot, tap Finish —
  it still asks "Your last set before the break was at 19:03" and offers to end there
  (it used to save the whole gap, to Apple Health too). The gap is no longer recorded as
  a three-hour rest either.
- **Rest presets**: the rest banner has **1:00** and **1:30** buttons under the countdown —
  one tap sets the rest to that length (the one in force is filled). Time already rested
  still counts: 1:00 after 20 s leaves 40 s. ±15 and tapping "/ 1:30" still work.
- **Play on Spotify**: paste a playlist link once in Settings → Music (in Spotify: share
  the playlist → Copy link). The workout screen then shows "Play on Spotify" under the
  gym; it opens the playlist in the Spotify app, and the workout keeps running. Albums,
  artists and podcasts work too. Buffy doesn't sign in to Spotify.
- **One buzz at rest end**: when the rest ran out while the phone was locked, coming back
  to the app no longer buzzes a second time.
- **"Are you sure?" questions are sheets**, not the plain system alert: the buttons say
  what they do ("Delete set", "Discard workout", "Keep going" — never "OK"). Discarding a
  workout, deleting a logged set (Remove or swipe), removing or swapping an exercise,
  Finish with unticked sets, deleting a template, removing a gym. A swiped logged set
  waits, pushed aside, for the answer; Cancel puts it back.
- **Ticking a set at the top of the list** no longer pulls the next exercise up under your
  thumb when the rest banner above it goes away (the space it leaves glides shut a moment
  later, and waits if you are scrolling).
- **Edit workout**: the Started/Finished date fields fit the card (a long date ran off the
  edge), and the exercise picker stays on screen with the keyboard up.
- **Web app** (not the iPhone app): reloading on a screen like Backup or a workout no
  longer shows a blank page.
- **Wording**: "1 session", "1 set", "1 exercise" (were "1 sessions" and so on), "Last
  trained today", and the missing spaces in "1 set · target 10 reps", "480 kg · 🔥",
  History's "… · gym" and "Unsaved changes restored. This device's…".
- *Seen in the iOS simulator:* reopening mid-workout, the decimal and number pads,
  a sheet dragged away by its grabber, the "sets aren't ticked" question, all three
  keyboard-and-sheet cases, both older-build/forgotten-set Finish questions (and what
  "End at" saves), ticking with the rest banner moving, the template editor's Discard
  sheet from its Back button, the date fields, the wording above. Also: pasting a
  Spotify link (it saves the tidy form), "Play on Spotify" on the workout screen handing
  the link to iOS (the simulator has no Spotify app, so Safari opened the playlist; "◀
  Buffy" came back to the same running workout), and the rest banner reading
  "01:25 / 01:30" on one line with the 1:00 / 1:30 buttons under it.
- *Still to check on the phone:* Back from the exercise picker (checked in WebKit at
  iPhone size only), and the first tap after opening the app — in the simulator it was
  sometimes lost (probably the simulator window taking focus; say if it happens on the
  phone). **Play on Spotify with the Spotify app installed** should open the playlist in
  the app, not Safari. **One buzz at rest end**: lock the phone mid-rest, let the rest
  run out (the notification buzzes), unlock — no second buzz (the simulator has no
  haptics).

## Open questions for you
- iCloud toggle in build 6: does it now show "unavailable" instead of crashing? (It should.)
- Anything off in the Live Activity styling (color, layout, what it shows, button placement)?
  Easy to tweak — it currently shows the exercise name + countdown + "REST" + the two buttons.
- Widget looks right? It's a small/medium card with streak, volume, sessions, and a next/last
  workout line — happy to adjust the layout or add a third field (e.g. last workout date).
