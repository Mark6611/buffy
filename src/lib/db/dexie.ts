// Dexie/IndexedDB implementation of the Repository interface.
// Nothing outside this file knows we use Dexie — swap freely behind the interface.
import Dexie, { type Table } from "dexie";
import type {
  Exercise,
  Template,
  WorkoutSession,
  Settings,
  ID,
  BodyWeightEntry,
} from "$lib/types";
import type { Repository, SaveSessionEditResult } from "./repository";
import { DEFAULT_SETTINGS, starterExercises } from "./seed";
import { stripSessionHealth, preserveLocalHealth } from "$lib/healthPrivacy";
import { sessionEditFingerprint } from "$lib/sessionEdit";
import { gymKey, normalizeGym } from "$lib/gyms";
import { workSets } from "$lib/setKind";
import { shouldBeRepsOnly } from "$lib/customExercise";
import { planRestore, type RestoreFile, type RestoreMode, type RestoreResult } from "$lib/restore";

type SettingsRow = Settings & { id: string };
const SETTINGS_KEY = "singleton";

/** Exercises with a kg in the workout in progress: it lives in localStorage until Finish
 *  (workout.svelte.ts RESUME_KEY). Synchronous, so safe inside an upgrade. */
function loadedInProgress(): ID[] {
  try {
    const snap = JSON.parse(localStorage.getItem("buffy:activeWorkout") ?? "null");
    const list = (snap?.session?.exercises ?? []) as WorkoutSession["exercises"];
    return list.filter((le) => le.sets?.some((x) => (x.weight ?? 0) > 0)).map((le) => le.exerciseId);
  } catch {
    return [];
  }
}

/** Has this phone ever synced with iCloud (cloudSync.ts LAST_CLOUD_SYNC_KEY)? Switching
 *  sync off does not empty iCloud, and the Replace sheet tells you to switch it off. */
function hasSynced(): boolean {
  try {
    return localStorage.getItem("buffy:lastCloudSync") !== null;
  } catch {
    return false;
  }
}

class BuffyDB extends Dexie {
  exercises!: Table<Exercise, ID>;
  templates!: Table<Template, ID>;
  sessions!: Table<WorkoutSession, ID>;
  settings!: Table<SettingsRow, string>;
  bodyweights!: Table<BodyWeightEntry, ID>;

  constructor() {
    super("buffy");
    // Schema versioning — to evolve the schema, ADD a new version() block below;
    // never edit an existing one in place (that silently drops user data). Add
    // .upgrade((tx) => …) when reshaping records; index-only changes migrate
    // automatically and preserve all data.
    this.version(1).stores({
      exercises: "id, name, equipment, trackingType",
      templates: "id, name, updatedAt",
      sessions: "id, startedAt, sourceTemplateId",
      settings: "id",
    });
    // v2: index completed sessions by endedAt (history + per-exercise lookups).
    this.version(2).stores({
      sessions: "id, startedAt, sourceTemplateId, endedAt",
    });
    // v3: exercises + sessions gain updatedAt (iCloud sync merge key, mirrors
    // templates' existing field) — backfill existing rows so nothing is undefined.
    this.version(3)
      .stores({
        exercises: "id, name, equipment, trackingType, updatedAt",
        sessions: "id, startedAt, sourceTemplateId, endedAt, updatedAt",
      })
      .upgrade(async (tx) => {
        const now = new Date().toISOString();
        await tx
          .table("exercises")
          .toCollection()
          .modify((e) => {
            if (!e.updatedAt) e.updatedAt = now;
          });
        await tx
          .table("sessions")
          .toCollection()
          .modify((s) => {
            if (!s.updatedAt) s.updatedAt = now;
          });
      });
    // v4: body-weight log (Trends chart). LOCAL-ONLY — health data, never synced to
    // iCloud (5.1.3(ii)); indexed by `at` for chronological reads. Adding a table is a
    // non-destructive migration; existing data is untouched.
    this.version(4).stores({
      bodyweights: "id, at",
    });
    // v5: TemplateExercise gains the optional `targetsEditedAt` (stamped by the template
    // editor, read by auto-progression — see types.ts). It lives inside the template
    // record, so no index changes, and there is nothing to backfill: absent already
    // means "never hand-edited", which is how every existing template must read. The
    // version marks the shape change; the upgrade is deliberately empty.
    this.version(5)
      .stores({})
      .upgrade(() => {});
    // v6: Template and WorkoutSession gain the optional `gym` (a name — see gyms.ts).
    // Not indexed: the per-gym lookup filters the same startedAt-ordered scan the
    // un-scoped one already does. Absent means "no gym recorded", which is true of
    // every existing record, so the upgrade is deliberately empty.
    this.version(6)
      .stores({})
      .upgrade(() => {});
    // v7: PlannedSet and LoggedSet gain the optional `kind` ('warmup' — see setKind.ts).
    // It lives inside the template and session records; absent means a working set,
    // which is what every existing set is, so the upgrade is deliberately empty.
    this.version(7)
      .stores({})
      .upgrade(() => {});
    // v8: Settings gains the optional `spotifyUrl` (the workout screen's music link —
    // see $lib/spotify). It lives inside the settings record; absent means "no link set",
    // which is true on every existing device, so the upgrade is deliberately empty.
    this.version(8)
      .stores({})
      .upgrade(() => {});
    // v9: no shape change — a repair. The Custom Exercise form's Per-side switch could
    // save a Bodyweight exercise as weighted, and there is no screen to edit one. Those
    // that never carried a kg, in any session or template (deleted ones included) or in
    // the workout in progress, become reps only; see shouldBeRepsOnly. `updatedAt` stays
    // as it was, on purpose: this device decides before its first pull, so it may not
    // have the weighted sessions yet, and a new stamp would push that guess over the
    // device that does. Each device repairs its own copy. Sessions are not touched.
    this.version(9)
      .stores({})
      .upgrade(async (tx) => {
        const exercises = (await tx.table("exercises").toArray()) as Exercise[];
        const suspects = exercises.filter((e) => shouldBeRepsOnly(e, false));
        if (suspects.length === 0) return;
        const loaded = new Set<ID>();
        await tx.table("sessions").each((s: WorkoutSession) => {
          for (const le of s.exercises ?? [])
            if (le.sets?.some((x) => (x.weight ?? 0) > 0)) loaded.add(le.exerciseId);
        });
        await tx.table("templates").each((t: Template) => {
          for (const te of t.exercises ?? [])
            if (te.plannedSets?.some((x) => (x.targetWeight ?? 0) > 0)) loaded.add(te.exerciseId);
        });
        for (const id of loadedInProgress()) loaded.add(id);
        for (const e of suspects) {
          if (!shouldBeRepsOnly(e, loaded.has(e.id))) continue;
          await tx.table("exercises").put({
            ...e,
            loadType: "bodyweight",
            unilateral: false,
          });
        }
      });
    // If another tab upgrades the schema, close this connection rather than block it.
    this.on("versionchange", () => this.close());
  }
}

export class DexieRepository implements Repository {
  readonly db = new BuffyDB();

  // Deletes tombstone instead of removing the row (see the interface doc) — the
  // tombstone rides the normal updatedAt/last-write-wins sync path, so deletions
  // propagate across devices instead of resurrecting on the next pull.
  private async tombstone<
    T extends { id: ID; updatedAt?: string; deletedAt?: string }
  >(table: Table<T, ID>, id: ID) {
    const rec = await table.get(id);
    if (!rec || rec.deletedAt) return;
    const now = this.monotonicStamp(rec.updatedAt);
    await table.put({ ...rec, deletedAt: now, updatedAt: now });
  }
  // LWW's merge key is device wall-clock time; a skewed/rewound clock would stamp an
  // edit OLDER than the record it replaces and then lose the merge against a stale
  // remote copy. Clamp every write forward of the record's own last stamp so a
  // device's successive edits are always monotonically increasing.
  private monotonicStamp(prevUpdatedAt?: string): string {
    const prevMs = prevUpdatedAt ? Date.parse(prevUpdatedAt) : 0;
    const now = Date.now();
    return new Date(now > prevMs ? now : prevMs + 1).toISOString();
  }
  private async stampFor<T extends { updatedAt?: string }>(
    table: Table<T, ID>,
    id: ID
  ): Promise<string> {
    const prev = await table.get(id);
    return this.monotonicStamp(prev?.updatedAt);
  }
  private live<T extends { deletedAt?: string }>(rows: T[]) {
    return rows.filter((r) => !r.deletedAt);
  }

  // --- exercises ---
  async listExercises() {
    return this.live(await this.db.exercises.orderBy("name").toArray());
  }
  async getExercise(id: ID) {
    const ex = await this.db.exercises.get(id);
    return ex?.deletedAt ? undefined : ex;
  }
  async upsertExercise(ex: Exercise) {
    // stamp centrally — sync merge depends on every write bumping this, and
    // there are too many call sites to trust each one to remember
    await this.db.exercises.put({
      ...ex,
      updatedAt: await this.stampFor(this.db.exercises, ex.id),
    });
  }
  async deleteExercise(id: ID) {
    await this.tombstone(this.db.exercises, id);
  }

  // --- templates ---
  async listTemplates() {
    return this.live(
      await this.db.templates.orderBy("updatedAt").reverse().toArray()
    );
  }
  async getTemplate(id: ID) {
    const t = await this.db.templates.get(id);
    return t?.deletedAt ? undefined : t;
  }
  async upsertTemplate(t: Template) {
    await this.db.templates.put({
      ...t,
      updatedAt: await this.stampFor(this.db.templates, t.id),
    });
  }
  async deleteTemplate(id: ID) {
    await this.tombstone(this.db.templates, id);
  }

  // --- sessions ---
  async listSessions() {
    return this.live(
      await this.db.sessions.orderBy("startedAt").reverse().toArray()
    );
  }
  async getSession(id: ID) {
    const s = await this.db.sessions.get(id);
    return s?.deletedAt ? undefined : s;
  }
  async upsertSession(s: WorkoutSession) {
    await this.db.sessions.put({
      ...s,
      updatedAt: await this.stampFor(this.db.sessions, s.id),
    });
  }
  async deleteSession(id: ID) {
    await this.tombstone(this.db.sessions, id);
  }
  async saveSessionEdit(original: WorkoutSession, edited: WorkoutSession): Promise<SaveSessionEditResult> {
    return this.db.transaction("rw", this.db.sessions, async () => {
      const fresh = await this.db.sessions.get(original.id);
      if (!fresh || fresh.deletedAt) return { status: "missing" };
      if (sessionEditFingerprint(fresh) !== sessionEditFingerprint(original)) {
        return { status: "conflict", session: fresh };
      }
      if (edited.id !== original.id || !edited.endedAt || edited.deletedAt) {
        throw new Error("A workout correction must preserve the finished session's identity.");
      }
      // Edits are assembled from the original snapshot; preserving these anchors
      // is additionally enforced at storage so a caller cannot retarget a session.
      // `edited` is a complete validated snapshot, not a partial patch. In
      // particular, absent title/note means the user cleared it. Spreading fresh
      // first would silently restore those deleted fields. The conflict check
      // above already guarantees all non-health data matches the editor's base.
      const merged = { ...edited, id: fresh.id, sourceTemplateId: fresh.sourceTemplateId };
      const windowChanged = merged.startedAt !== fresh.startedAt || merged.endedAt !== fresh.endedAt;
      const updated = windowChanged ? stripSessionHealth(merged) : preserveLocalHealth(merged, fresh);
      if (sessionEditFingerprint(updated) === sessionEditFingerprint(fresh)) return { status: "saved", session: fresh };
      updated.updatedAt = this.monotonicStamp(fresh.updatedAt);
      await this.db.sessions.put(updated);
      return { status: "saved", session: updated };
    });
  }
  // Health-only patch: atomic re-read + write in ONE transaction (so a remote record
  // applied mid-capture can't be clobbered), and deliberately NOT through upsertSession
  // so updatedAt is preserved — health data never rides sync, so it must not move the
  // LWW clock. See the interface doc.
  async patchSessionHealth(
    id: ID,
    patch: (fresh: WorkoutSession) => WorkoutSession | null
  ) {
    return this.db.transaction("rw", this.db.sessions, async () => {
      const fresh = await this.db.sessions.get(id);
      if (!fresh || fresh.deletedAt) return null;
      const updated = patch(fresh);
      if (!updated) return null;
      await this.db.sessions.put(updated);
      return updated;
    });
  }
  async lastSessionForExercise(exerciseId: ID, opts: { gym?: string } = {}) {
    const all = await this.db.sessions.orderBy("startedAt").reverse().toArray();
    const want = opts.gym === undefined ? null : gymKey(opts.gym);
    return all.find((s) => {
      if (s.deletedAt || !s.endedAt) return false;
      // at that gym, or naming none: untagged is "unknown", not "elsewhere" (gyms.ts)
      if (want !== null) {
        const key = gymKey(s.gym);
        if (key !== want && key !== "") return false;
      }
      // ...with at least one completed TRAINING set of it. A session where only the
      // warm-ups were done (or nothing was ticked) says nothing about the exercise, and
      // as "last time" it would hide the session before it that does.
      return s.exercises.some((e) => e.exerciseId === exerciseId && workSets(e.sets).length > 0);
    });
  }

  // --- gyms ---
  async renameGym(from: string, to: string | undefined) {
    const fromKey = gymKey(from);
    const next = normalizeGym(to);
    const changed = { sessions: 0, templates: 0 };
    if (!fromKey) return changed;
    await this.db.transaction("rw", this.db.sessions, this.db.templates, async () => {
      const retag = <T extends { gym?: string; updatedAt?: string; deletedAt?: string }>(rec: T): T | null => {
        if (rec.deletedAt || gymKey(rec.gym) !== fromKey || rec.gym === next) return null;
        const out = { ...rec, updatedAt: this.monotonicStamp(rec.updatedAt) };
        if (next) out.gym = next;
        else delete out.gym;
        return out;
      };
      for (const s of await this.db.sessions.toArray()) {
        const out = retag(s);
        if (!out) continue;
        await this.db.sessions.put(out);
        changed.sessions++;
      }
      for (const t of await this.db.templates.toArray()) {
        const out = retag(t);
        if (!out) continue;
        await this.db.templates.put(out);
        changed.templates++;
      }
    });
    return changed;
  }
  async tagTemplateSessions(templateId: ID, gym: string) {
    const name = normalizeGym(gym);
    if (!name) return 0;
    return this.db.transaction("rw", this.db.sessions, async () => {
      let count = 0;
      const rows = await this.db.sessions.where("sourceTemplateId").equals(templateId).toArray();
      for (const s of rows) {
        if (s.deletedAt || !s.endedAt || normalizeGym(s.gym)) continue;
        await this.db.sessions.put({ ...s, gym: name, updatedAt: this.monotonicStamp(s.updatedAt) });
        count++;
      }
      return count;
    });
  }

  // --- body weight (LOCAL-ONLY health data; never synced, hard-deleted) ---
  async listBodyWeights() {
    return this.db.bodyweights.orderBy("at").toArray(); // chronological
  }
  async addBodyWeight(entry: BodyWeightEntry) {
    await this.db.bodyweights.put(entry);
  }
  async deleteBodyWeight(id: ID) {
    await this.db.bodyweights.delete(id);
  }

  // --- settings ---
  async getSettings() {
    const row = await this.db.settings.get(SETTINGS_KEY);
    if (!row) return { ...DEFAULT_SETTINGS };
    // merge over defaults so a row saved before a new field existed still has it
    const { id: _id, ...rest } = row;
    return { ...DEFAULT_SETTINGS, ...rest };
  }
  async saveSettings(s: Settings) {
    await this.db.settings.put({ ...s, id: SETTINGS_KEY });
  }

  // --- restore ---
  // Read, decide and write in ONE transaction: closed or failing half-way, the tables are
  // as they were. So nothing in here may wait for anything but the database (Safari commits
  // a transaction that is left idle), and what to write is decided by a pure function.
  async restore(file: RestoreFile, mode: RestoreMode): Promise<RestoreResult> {
    const { exercises, templates, sessions, bodyweights, settings } = this.db;
    return this.db.transaction("rw", [exercises, templates, sessions, bodyweights, settings], async () => {
      const [ex, tp, se, bw, device] = await Promise.all([
        exercises.toArray(),
        templates.toArray(),
        sessions.toArray(),
        bodyweights.toArray(),
        this.getSettings(),
      ]);
      const plan = planRestore(
        { exercises: ex, templates: tp, sessions: se, bodyweights: bw, settings: device },
        file,
        {
          mode,
          restamp: device.cloudSyncEnabled ? true : hasSynced(),
          nowMs: Date.now(),
          loadedInProgress: loadedInProgress(),
          starters: starterExercises(),
        }
      );
      if (mode === "replace") {
        await Promise.all([exercises.clear(), templates.clear(), sessions.clear()]);
        // A file from before body weight was in it says nothing about it. That is not
        // "you have none": the series stays.
        if (file.bodyweights !== undefined) await bodyweights.clear();
      }
      await exercises.bulkPut(plan.exercises);
      await templates.bulkPut(plan.templates);
      await sessions.bulkPut(plan.sessions);
      await bodyweights.bulkPut(plan.bodyweights);
      if (plan.settings) await settings.put({ ...plan.settings, id: SETTINGS_KEY });
      return plan.result;
    });
  }

  // --- iCloud sync only — see the interface doc for why these skip the timestamp
  // stamp, why they must see tombstones, and why the apply re-checks freshness ---
  listExercisesForSync() {
    return this.db.exercises.toArray();
  }
  listTemplatesForSync() {
    return this.db.templates.toArray();
  }
  async listSessionsForSync() {
    // health-derived fields must not leave the device for iCloud (5.1.3(ii))
    return (await this.db.sessions.toArray()).map(stripSessionHealth);
  }

  // Write the pulled record only if it is strictly newer than what's stored NOW —
  // inside one transaction, so a local edit landing mid-sync can't be clobbered by
  // a remote record that only beat the sync pass's pre-network snapshot.
  private async applyIfNewer<T extends { id: ID; updatedAt?: string }>(
    table: Table<T, ID>,
    rec: T
  ) {
    await this.db.transaction("rw", table, async () => {
      const cur = await table.get(rec.id);
      const curTime = cur?.updatedAt ? Date.parse(cur.updatedAt) : -Infinity;
      const recTime = rec.updatedAt ? Date.parse(rec.updatedAt) : -Infinity;
      if (!cur || recTime > curTime) await table.put(rec);
    });
  }
  async applySyncedExercise(ex: Exercise) {
    await this.applyIfNewer(this.db.exercises, ex);
  }
  async applySyncedTemplate(t: Template) {
    await this.applyIfNewer(this.db.templates, t);
  }
  async applySyncedSession(s: WorkoutSession) {
    // like applyIfNewer, but preserves this device's local health fields — health
    // never rides sync in either direction (5.1.3(ii)); it's recomputed locally.
    await this.db.transaction("rw", this.db.sessions, async () => {
      const cur = await this.db.sessions.get(s.id);
      const curTime = cur?.updatedAt ? Date.parse(cur.updatedAt) : -Infinity;
      const recTime = s.updatedAt ? Date.parse(s.updatedAt) : -Infinity;
      if (!cur || recTime > curTime)
        await this.db.sessions.put(preserveLocalHealth(s, cur));
    });
  }
}
