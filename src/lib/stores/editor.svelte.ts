// Draft state for the template editor. Edits a working copy; commits via save().
import { getRepository } from "$lib/db";
import { stampEditedTargets, topCompletedLoad } from "$lib/progression";
import { newId } from "$lib/id";
import { clone } from "$lib/clone";
import { isGymScoped, lastTimeFor, normalizeGym, sameGym } from "$lib/gyms";
import { isWarmup, lastWorkOrAny, setWarmup, warmupLadder, withWarmupLadder } from "$lib/setKind";
import { settings } from "./settings.svelte";
import type {
  Exercise,
  PlannedSet,
  Template,
  TemplateExercise,
} from "$lib/types";

function defaultSets(ex: Exercise): PlannedSet[] {
  const rest = ex.defaultRestSec ?? 90;
  if (ex.trackingType === "time_hold")
    return Array.from({ length: 3 }, () => ({
      targetDurationSec: 45,
      targetRestSec: rest,
    }));
  if (ex.trackingType === "cardio")
    return ex.cardioMetric === "distance"
      ? [
          {
            targetTimeSec: 480,
            targetDistanceMeters: 2000,
            targetRestSec: rest,
          },
        ]
      : [
          {
            targetTimeSec: 600,
            targetIncline: 6,
            targetSpeed: 6,
            targetRestSec: 0,
          },
        ];
  // Deliberately NO targetWeight. This used to be a flat 20 kg for every exercise,
  // which reads as a recommendation the app never actually made. Blank is honest;
  // addExercise then fills it in from the last session that logged this exercise,
  // if there is one.
  return Array.from({ length: 4 }, () => ({
    targetReps: ex.defaultTargetReps ?? 10,
    targetRestSec: rest,
  }));
}

/**
 * Deep-copy a template into a new, independent one ("<name> copy").
 *
 * plannedSets AND superset group ids are copied fresh: a shallow copy would leave
 * both templates sharing the same PlannedSet objects — editing the copy's weights
 * would silently edit the original's — and sharing group ids means an ungroup in one
 * template reuses an id the other still owns.
 */
export function duplicateTemplate(t: Template): Template {
  const iso = new Date().toISOString();
  const src = clone(t);
  const gid = new Map(src.groups.map((g) => [g.id, newId()]));
  const copy: Template = {
    ...src,
    id: newId(),
    name: `${src.name} copy`,
    createdAt: iso,
    updatedAt: iso,
    exercises: src.exercises.map((e) => ({
      ...e,
      groupId: e.groupId ? (gid.get(e.groupId) ?? e.groupId) : e.groupId,
    })),
    groups: src.groups.map((g) => ({ ...g, id: gid.get(g.id)! })),
  };
  delete copy.deletedAt; // a copy is a live template, never born tombstoned
  return copy;
}

/**
 * An unsaved draft as the edit page keeps it in localStorage (keyed by the route id),
 * so an iOS WebView reload — or the app being killed — does not lose the edits.
 */
export interface TemplateDraftCache {
  version: 1;
  draft: Template;
  /** JSON of the draft as it was loaded — what "unsaved changes" is measured against */
  pristine: string;
  /** the stored template the draft was taken from; null for a new template */
  stored: Template | null;
  /** the path the editor was opened from (see EditorStore.openedFrom) */
  openedFrom: string;
  /** the "Reset machine and cable weights" switch — a restored draft that renamed its
   *  gym with the switch OFF must not come back with it on (absent in older caches) */
  resetGymWeights?: boolean;
  /** positions of the exercises added in this edit, and what was primed into them —
   *  a restored draft must still re-prime them on a gym move (absent in older caches) */
  added?: { index: number; gym?: string }[];
  primed?: { index: number; gym?: string; weight: number }[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isTemplateShape(v: unknown): v is Template {
  if (!isRecord(v)) return false;
  if (typeof v.id !== "string") return false;
  if (typeof v.name !== "string") return false;
  if (!Array.isArray(v.groups)) return false;
  if (!Array.isArray(v.exercises)) return false;
  for (const te of v.exercises) {
    if (!isRecord(te)) return false;
    if (typeof te.exerciseId !== "string") return false;
    if (!Array.isArray(te.plannedSets)) return false;
  }
  return true;
}

/**
 * Read a cached draft back, or null when there is none or it cannot be trusted: an
 * old or malformed one, or one that belongs to a different template than the route
 * (a new template's draft lives under 'new' and has no stored template behind it).
 */
export function parseTemplateDraftCache(
  raw: string | null,
  routeId: string
): TemplateDraftCache | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  if (v.version !== 1) return null;
  if (typeof v.pristine !== "string") return null;
  if (!isTemplateShape(v.draft)) return null;
  const openedFrom = typeof v.openedFrom === "string" ? v.openedFrom : "";
  const resetGymWeights = typeof v.resetGymWeights === "boolean" ? v.resetGymWeights : true;
  const added = Array.isArray(v.added)
    ? v.added.filter((a): a is { index: number; gym?: string } => isRecord(a) && Number.isInteger(a.index))
    : [];
  const primed = Array.isArray(v.primed)
    ? v.primed.filter(
        (p): p is { index: number; gym?: string; weight: number } =>
          isRecord(p) && Number.isInteger(p.index) && typeof p.weight === "number"
      )
    : [];
  if (routeId === "new") {
    if (v.stored !== null) return null;
    return { version: 1, draft: v.draft, pristine: v.pristine, stored: null, openedFrom, resetGymWeights, added, primed };
  }
  if (!isTemplateShape(v.stored)) return null;
  if (v.stored.id !== routeId) return null;
  if (v.draft.id !== routeId) return null;
  return { version: 1, draft: v.draft, pristine: v.pristine, stored: v.stored, openedFrom, resetGymWeights, added, primed };
}

/**
 * For each planned set, the set it was in `before` (the stored template): the k-th
 * working set with the k-th working set, the k-th warm-up with the k-th warm-up — the
 * order-within-kind pairing setKind's pairWithPlan falls back on. undefined for a set
 * the stored template did not have.
 */
function pairByKind(sets: readonly PlannedSet[], before: readonly PlannedSet[]): (PlannedSet | undefined)[] {
  const warm = before.filter((ps) => isWarmup(ps));
  const work = before.filter((ps) => !isWarmup(ps));
  let w = 0;
  let k = 0;
  return sets.map((ps) => (isWarmup(ps) ? warm[w++] : work[k++]));
}

/**
 * The template is moving to another gym: take off the weights that are still the stored
 * template's — they were set on the old gym's stack — and keep every one typed for the
 * new gym in this edit. Save used to clear them all, so weights typed for the new gym
 * were wiped and replaced with whatever was last lifted there (or nothing).
 *
 * A set the stored template had (paired by kind, in order, as above) is cleared only
 * while it still holds that set's weight. A set added in this edit — "Add set" copies the
 * one above it — is cleared when it holds one of the stored template's weights. Returns
 * how many were cleared. Works on the draft's live sets, or on plain data in a test.
 */
/**
 * After a gym move: an exercise's warm-ups ramped to the old gym's working weight.
 * Rebuild them from the new one; with nothing lifted there yet they stay, blank, to be
 * filled in. A warm-up weight typed for the new gym keeps the user's own ladder.
 */
function rebuildLadder(te: TemplateExercise, ex: Exercise): void {
  const warm = te.plannedSets.filter((ps) => isWarmup(ps));
  if (warm.length === 0) return;
  if (warm.some((ps) => ps.targetWeight != null)) return;
  const ladder = withWarmupLadder($state.snapshot(te.plannedSets), ex, settings.current.increments);
  if (ladder) te.plannedSets = ladder;
}

export function clearOldGymWeights(sets: PlannedSet[], before: readonly PlannedSet[]): number {
  const pairs = pairByKind(sets, before);
  const old = new Set<number>();
  for (const b of before) if (b.targetWeight != null) old.add(b.targetWeight);
  let cleared = 0;
  sets.forEach((ps, k) => {
    if (ps.targetWeight == null) return;
    const was = pairs[k];
    const stale = was ? ps.targetWeight === was.targetWeight : old.has(ps.targetWeight);
    if (!stale) return;
    delete ps.targetWeight;
    cleared++;
  });
  return cleared;
}

/** How many of these sets are working sets (not warm-ups). */
function workingCount(sets: readonly PlannedSet[]): number {
  let n = 0;
  for (const ps of sets) if (!isWarmup(ps)) n++;
  return n;
}

/**
 * A warm-up ladder rounds to the user's own steps (Settings → Auto-progression), so they
 * have to be read before one is built: opened cold on the editor, nothing else may have
 * read them yet. Never rejects — with the settings unreadable the ladder uses the default
 * steps, and the template can still be edited.
 */
async function readSteps(): Promise<void> {
  if (settings.loaded) return;
  try {
    await settings.load();
  } catch {
    /* the store keeps its defaults */
  }
}

/** What load() did: kept the in-progress draft (back from the picker / custom-exercise
 *  detour), loaded from storage, restored an unsaved draft, or found no such template. */
export type EditorLoad = "kept" | "loaded" | "restored" | "missing";

class EditorStore {
  draft = $state<Template | null>(null);
  meta = $state<Record<string, Exercise>>({});
  selection = $state<Set<number>>(new Set());
  /** True while the draft has never been written to the DB. The "create a custom
   *  exercise" detour re-enters the editor under the draft's OWN uuid rather than
   *  'new', so the route id alone no longer tells the screen which mode it is in. */
  isNew = $state(false);
  private loadedFor: string | null = null;
  /**
   * Set true ONLY right before navigating to the picker (see the edit page), so the
   * in-progress draft survives that one round-trip. Every other re-entry into the
   * editor rebuilds from the DB (or fresh for 'new') — otherwise the singleton draft
   * persists after save/abandon and the next "New" reopens (and Save overwrites) the
   * previous template instead of creating a second one.
   */
  keepDraft = false;
  /** The template as loaded (null for a new one) — save() compares targets against it
   *  to stamp the exercises whose numbers were changed by hand. Plain, not $state. */
  private baseline: Template | null = null;
  /**
   * When the template MOVES from one gym to another (see gymMoved), its machine and
   * cable weights were set on the old gym's equipment. On by default: save clears
   * them and re-fills from what was lifted at the new gym, if anything. The editor
   * offers the switch because the same edit is also how a gym's name gets corrected
   * on one template — then the weights are still right and should stay.
   */
  resetGymWeights = $state(true);
  /** What primeWeightFrom wrote into an exercise added in this edit: the gym it was
   *  primed for and the weight. A gym change before Save then re-primes it too. */
  private primed = new WeakMap<object, { gym: string | undefined; weight: number }>();
  /** The exercises added in this edit (they pair with nothing stored), with the gym the
   *  draft named when each was added — what it was primed for. */
  private added = new WeakMap<object, { gym: string | undefined }>();
  /** JSON of the draft as loaded (or last saved). The draft is "dirty" when it differs.
   *  Kept here, not on the page: the page remounts on every picker round-trip. */
  private pristine = $state("");
  /**
   * The path the editor was opened from ('' on a cold load). Save goes BACK to the
   * template's own screen when that is where it was opened from, instead of pushing
   * it again. Lives in the store because the picker detour remounts the page, whose
   * afterNavigate then reports '/picker'. $state so the page's draft cache picks it up.
   */
  openedFrom = $state("");
  /** Index of the exercise addExercise just appended — the page scrolls it into view
   *  when it comes back from the picker. Plain, read once by takeReveal(). */
  private revealIndex: number | null = null;
  /** Bumped by every load(); an older load that resolves late must not win. */
  private loadSeq = 0;

  /** The draft differs from what was loaded or last saved. */
  get dirty(): boolean {
    if (!this.draft) return false;
    return JSON.stringify(this.draft) !== this.pristine;
  }

  /** What the edit page writes to localStorage while the draft is dirty. */
  draftCache(): TemplateDraftCache | null {
    if (!this.draft) return null;
    return {
      version: 1,
      draft: $state.snapshot(this.draft) as Template,
      pristine: this.pristine,
      stored: this.baseline ? clone(this.baseline) : null,
      openedFrom: this.openedFrom,
      resetGymWeights: this.resetGymWeights,
      added: this.draft.exercises.flatMap((te, index) => {
        const a = this.added.get(te);
        return a ? [{ index, gym: a.gym }] : [];
      }),
      primed: this.draft.exercises.flatMap((te, index) => {
        const p = this.primed.get(te);
        return p ? [{ index, gym: p.gym, weight: p.weight }] : [];
      }),
    };
  }

  /** The exercise added on the picker trip, once (null otherwise). */
  takeReveal(): number | null {
    const i = this.revealIndex;
    this.revealIndex = null;
    return i;
  }

  /** The draft names a different gym than the stored template did (both named). */
  get gymMoved(): boolean {
    const from = normalizeGym(this.baseline?.gym);
    const to = normalizeGym(this.draft?.gym);
    if (!from) return false;
    if (!to) return false;
    return !sameGym(from, to);
  }
  /** The gym the stored template names — what the weights in it were set at. */
  get storedGym(): string {
    return normalizeGym(this.baseline?.gym) ?? "";
  }

  /**
   * Open the editor for a route id ('new' or a template id). `recovered` is an unsaved
   * draft the page found in localStorage for this route: it is taken when it still
   * fits — a new template's, or a stored template's that has not changed in storage
   * since (a workout's template sync, or iCloud, would otherwise be overwritten by an
   * older draft). Throws when storage cannot be read; the draft is null by then.
   */
  async load(id: string, recovered: TemplateDraftCache | null = null): Promise<EditorLoad> {
    // Accept EITHER identity — the route id we were loaded for, OR the draft's own
    // id. A brand-new template is loaded for 'new' but carries a freshly minted
    // uuid, and the "create a custom exercise" detour used to come back through
    // /template/<uuid>/edit (it now goes back in history to the original route).
    // Matching loadedFor alone missed that re-entry and threw the whole draft away
    // for a template the DB has never seen, leaving a blank editor and a dead Save.
    //
    // Written as nested ifs since the one-liner
    // `this.draft && this.keepDraft && (this.loadedFor === id || this.draft.id === id)`
    // lost its parentheses in Svelte's compiler and dereferenced a null draft (esrap 2.2.10,
    // fixed by 2.2.11: compilerParens.test.ts).
    if (this.draft && this.keepDraft) {
      const sameDraft = this.loadedFor === id || this.draft.id === id;
      if (sameDraft) {
        this.keepDraft = false;
        this.loadedFor = id;
        return "kept"; // returning from the picker — keep the in-progress draft
      }
    }
    this.keepDraft = false;
    // Drop the previous draft BEFORE the first await. It used to be replaced only once
    // the reads came back, so a read that failed left the last template's edits on
    // screen with isNew=false — and Save on a "New Template" overwrote that template.
    const seq = ++this.loadSeq;
    this.draft = null;
    this.baseline = null;
    this.pristine = "";
    this.loadedFor = null;
    this.revealIndex = null;
    this.selection = new Set();
    this.primed = new WeakMap();
    this.added = new WeakMap();
    this.isNew = id === "new";
    this.resetGymWeights = true;
    const repo = getRepository();
    const steps = readSteps();
    const exAll = await repo.listExercises();
    const t = id === "new" ? undefined : await repo.getTemplate(id);
    await steps;
    if (seq !== this.loadSeq) return "loaded"; // a newer load() owns the editor now
    this.meta = Object.fromEntries(exAll.map((e) => [e.id, e]));
    this.loadedFor = id;
    if (id === "new") {
      if (recovered) {
        if (recovered.stored === null) {
          this.draft = clone(recovered.draft);
          this.pristine = recovered.pristine;
          this.resetGymWeights = recovered.resetGymWeights ?? true;
          this.restoreMarks(recovered);
          return "restored";
        }
      }
      const iso = new Date().toISOString();
      this.draft = {
        id: newId(),
        name: "New Template",
        exercises: [],
        groups: [],
        createdAt: iso,
        updatedAt: iso,
      };
      this.pristine = JSON.stringify(this.draft);
      return "loaded";
    }
    if (!t) return "missing";
    this.baseline = clone(t);
    if (recovered?.stored) {
      // only over the version it was made from — never an older draft over newer data
      if (recovered.stored.updatedAt === t.updatedAt) {
        this.draft = clone(recovered.draft);
        this.pristine = recovered.pristine;
        this.resetGymWeights = recovered.resetGymWeights ?? true;
        this.restoreMarks(recovered);
        return "restored";
      }
    }
    this.draft = clone(t);
    this.pristine = JSON.stringify(this.draft);
    return "loaded";
  }

  /** Re-attach a restored draft's added / primed records to its (new) exercise objects. */
  private restoreMarks(recovered: TemplateDraftCache) {
    const list = this.draft?.exercises ?? [];
    for (const a of recovered.added ?? []) {
      const te = list[a.index];
      if (te) this.added.set(te, { gym: a.gym });
    }
    for (const p of recovered.primed ?? []) {
      const te = list[p.index];
      if (te) this.primed.set(te, { gym: p.gym, weight: p.weight });
    }
  }

  addExercise(ex: Exercise) {
    if (!this.draft) return;
    this.meta[ex.id] = ex;
    this.draft.exercises.push({
      exerciseId: ex.id,
      groupId: null,
      setupNote: ex.setupNote,
      plannedSets: defaultSets(ex),
    });
    this.revealIndex = this.draft.exercises.length - 1;
    // Must stay SYNCHRONOUS: the picker calls this immediately before history.back().
    // The weight prefill is therefore fired detached and patched in when it lands.
    const te = this.draft.exercises[this.draft.exercises.length - 1];
    this.added.set(te, { gym: normalizeGym(this.draft.gym) });
    void this.primeWeightFrom(ex, te, this.draft);
  }

  /**
   * Fill the blank weight (or hold-time) column from the last session that actually
   * logged this exercise — progression.ts's topCompletedLoad, the same anchor the
   * live workout's primer and the "Last …" suggestion use. Only touches sets that
   * are still blank, so it can never overwrite a number the user typed while this
   * was in flight (the picker lands them on the editor instantly).
   */
  private async primeWeightFrom(
    ex: Exercise,
    te: TemplateExercise,
    draft: Template
  ) {
    if (ex.trackingType !== "weight_reps" && ex.trackingType !== "time_hold") return;
    const repo = getRepository();
    // A machine or cable exercise is primed from THIS template's gym only: another
    // gym's stack is calibrated differently, and a weight copied from it would become
    // this plan's floor (gyms.ts). Never trained here yet → the column stays blank.
    const { last, elsewhere } = await lastTimeFor(
      (id, opts) => repo.lastSessionForExercise(id, opts),
      ex,
      draft.gym
    );
    if (elsewhere !== undefined) return;
    const top = topCompletedLoad(ex, last);
    if (!top) return;
    if (this.draft !== draft) return; // a different template was loaded meanwhile
    for (const ps of te.plannedSets) {
      if (isWarmup(ps)) continue; // the top working load is not a warm-up weight
      if (top.weight != null && ps.targetWeight == null) ps.targetWeight = top.weight;
      if (top.durationSec != null && ps.targetDurationSec == null)
        ps.targetDurationSec = top.durationSec;
    }
    if (top.weight != null) this.primed.set(te, { gym: normalizeGym(draft.gym), weight: top.weight });
  }

  removeExercise(i: number) {
    this.draft?.exercises.splice(i, 1);
    this.pruneGroups();
    this.selection = new Set();
  }

  addSet(i: number) {
    const e = this.draft?.exercises[i];
    if (!e) return;
    // "one more set" is one more WORKING set: copy the last working set, not a warm-up
    const last = lastWorkOrAny(e.plannedSets);
    // no targetWeight in the fallback either — see defaultSets
    const next = { ...(last ?? { targetReps: 10, targetRestSec: 90 }) };
    delete next.kind;
    e.plannedSets.push(next);
  }

  /** Mark a planned set as a warm-up, or back as a working set (setKind.ts). */
  markWarmup(i: number, setIndex: number, on: boolean) {
    const ps = this.draft?.exercises[i]?.plannedSets[setIndex];
    if (ps) setWarmup(ps, on);
  }

  /**
   * Replace exercise i's warm-up sets with a ladder up to its first working set
   * (about 50 / 70 / 85 % — setKind.ts). False when there is nothing to build from:
   * no working set has a weight yet, or the exercise takes no ladder.
   */
  addWarmupLadder(i: number): boolean {
    const e = this.draft?.exercises[i];
    const ex = e ? this.meta[e.exerciseId] : undefined;
    if (!e || !ex) return false;
    const next = withWarmupLadder($state.snapshot(e.plannedSets), ex, settings.current.increments);
    if (!next) return false;
    e.plannedSets = next;
    return true;
  }
  /**
   * Whether "Remove" (drop the last planned set) may run: never the only set, and never
   * the last WORKING set — after a warm-up ladder the sets read W W W 1, and popping
   * that 1 left an exercise of warm-ups only, which plans nothing to train or progress.
   */
  canRemoveSet(i: number): boolean {
    const sets = this.draft?.exercises[i]?.plannedSets;
    if (!sets) return false;
    if (sets.length < 2) return false;
    if (isWarmup(sets[sets.length - 1])) return true;
    return workingCount(sets) > 1;
  }
  removeSet(i: number): boolean {
    if (!this.canRemoveSet(i)) return false;
    this.draft?.exercises[i]?.plannedSets.pop();
    return true;
  }

  /**
   * Why the draft cannot be saved yet, or null when it can: it needs a name and at least
   * one exercise, and every exercise needs a working set — the warm-up switches can mark
   * every set of one, and a plan of warm-ups only has nothing to progress.
   */
  saveProblem(): string | null {
    const d = this.draft;
    if (!d) return "This template is not loaded yet.";
    if (!d.name.trim()) return "Give the template a name and at least one exercise before saving.";
    if (d.exercises.length === 0) return "Give the template a name and at least one exercise before saving.";
    for (const te of d.exercises) {
      if (workingCount(te.plannedSets) > 0) continue;
      const name = this.meta[te.exerciseId]?.name ?? "An exercise";
      if (te.plannedSets.length === 0) return `${name} has no sets. Add a set before saving.`;
      return `${name} has only warm-up sets. Add a set, or turn one of its warm-ups off, before saving.`;
    }
    return null;
  }

  toggleSelect(i: number) {
    const s = new Set(this.selection);
    if (s.has(i)) s.delete(i);
    else s.add(i);
    this.selection = s;
  }

  groupSelected() {
    if (!this.draft || this.selection.size < 2) return;
    // Expand the selection to WHOLE groups first. A selection that straddles an
    // existing superset (pick B out of A-B-C, plus a D further down) used to pull
    // only B out of the run, leaving A and C sharing a group id but no longer
    // adjacent — and both consumers read a group as a maximal CONSECUTIVE run, so
    // that old group came back as two one-member "supersets".
    const taken = new Set(this.selection);
    for (const i of this.selection) {
      const g = this.draft.exercises[i]?.groupId;
      if (g == null) continue;
      this.draft.exercises.forEach((e, j) => {
        if (e.groupId === g) taken.add(j);
      });
    }
    const idxs = [...taken]
      .filter((i) => this.draft!.exercises[i])
      .sort((a, b) => a - b);
    if (idxs.length < 2) return;
    const gid = newId();
    const picked = idxs.map((i) => this.draft!.exercises[i]);
    picked.forEach((p) => (p.groupId = gid));
    const first = idxs[0];
    const rebuilt: typeof this.draft.exercises = [];
    this.draft.exercises.forEach((e, i) => {
      if (taken.has(i)) {
        if (i === first) rebuilt.push(...picked);
      } else rebuilt.push(e);
    });
    this.draft.exercises = rebuilt;
    this.draft.groups.push({ id: gid, restSec: 60 });
    this.pruneGroups(); // drop any group the expansion just emptied
    this.selection = new Set();
  }

  ungroup(groupId: string) {
    if (!this.draft) return;
    this.draft.exercises.forEach((e) => {
      if (e.groupId === groupId) e.groupId = null;
    });
    this.draft.groups = this.draft.groups.filter((g) => g.id !== groupId);
  }

  /**
   * Normalise superset groups after a structural edit.
   *
   * Both consumers — the template detail screen and the live workout's groupBounds —
   * define a group as a maximal run of CONSECUTIVE exercises sharing a groupId, so a
   * run of one is not a superset. Demote those, then drop every `groups` entry
   * nobody references any more. Without this, removing a grouped exercise left an
   * entry that no UI could ever reach (the ungroup chip only renders on an exercise
   * that still carries the id), so the home card wore a permanent "Superset" badge.
   */
  private pruneGroups() {
    const d = this.draft;
    if (!d) return;
    const list = d.exercises;
    let i = 0;
    while (i < list.length) {
      const g = list[i].groupId ?? null;
      if (g == null) {
        i++;
        continue;
      }
      let end = i;
      while (end + 1 < list.length && (list[end + 1].groupId ?? null) === g) end++;
      if (end === i) list[i].groupId = null; // a run of one is not a superset
      i = end + 1;
    }
    const live = new Set(
      list.map((e) => e.groupId).filter((g): g is string => g != null)
    );
    d.groups = d.groups.filter((g) => live.has(g.id));
  }

  /** Bounds [start, end] of the superset group index i belongs to — a maximal run of
   *  consecutive exercises sharing a non-null groupId; a standalone exercise is
   *  itself. Ported from the live workout store, which is the adjacency contract the
   *  detail screen and round-cycling both assume. */
  private groupBounds(i: number): { start: number; end: number } {
    const list = this.draft?.exercises ?? [];
    const g = list[i]?.groupId ?? null;
    if (g == null) return { start: i, end: i };
    let start = i;
    let end = i;
    while (start - 1 >= 0 && (list[start - 1]?.groupId ?? null) === g) start--;
    while (end + 1 < list.length && (list[end + 1]?.groupId ?? null) === g) end++;
    return { start, end };
  }

  /** Whether moveExercise would actually move something. A superset member that
   *  isn't at its block's edge still looks movable, so the editor disables the arrow
   *  rather than shipping a button that does nothing. */
  canMove(i: number, dir: -1 | 1): boolean {
    const list = this.draft?.exercises;
    if (!list?.[i]) return false;
    const b = this.groupBounds(i);
    return dir === -1 ? b.start - 1 >= 0 : b.end + 1 < list.length;
  }

  /** Move an exercise one slot up/down. Superset blocks travel as UNITS, exactly as
   *  they do mid-workout: a grouped exercise drags its partners along and a
   *  neighbouring group is jumped over whole, so a reorder can never scatter a group. */
  moveExercise(i: number, dir: -1 | 1) {
    const list = this.draft?.exercises;
    if (!list?.[i]) return;
    const own = this.groupBounds(i);
    const neighbor = dir === -1 ? own.start - 1 : own.end + 1;
    if (neighbor < 0 || neighbor >= list.length) return;
    const other = this.groupBounds(neighbor);
    const [top, bottom] = dir === -1 ? [other, own] : [own, other];
    const block = list.splice(bottom.start, bottom.end - bottom.start + 1);
    list.splice(top.start, 0, ...block);
    // selection is index-based, so after a move it points at the wrong rows
    this.selection = new Set();
  }

  async save(): Promise<string | null> {
    if (!this.draft) return null;
    // also repairs drafts loaded from the DB that already carry orphan groups
    this.pruneGroups();
    const now = new Date().toISOString();
    this.draft.updatedAt = now;
    // Stored tidied, and not at all when blank (an empty string is not a gym).
    const gym = normalizeGym(this.draft.gym);
    if (gym) this.draft.gym = gym;
    else delete this.draft.gym;
    // FIRST gym only. A template that already named one and is being moved says nothing
    // about where its untagged past workouts were — if anywhere, the gym it is leaving.
    const gymSet = !!gym && !normalizeGym(this.baseline?.gym);
    // Moved to another gym: the machine and cable weights were the old gym's. Left in
    // place they would be offered as this gym's plan AND hold as its floor (the
    // suggestion never goes below the plan). Clear the ones still as stored — a weight
    // typed for the new gym in this edit stays — then fill the blanks from what was
    // lifted at the new gym, blank where it has never been done there.
    // Exercises ADDED in this edit were primed for the gym the draft named when each was
    // added. Saved under another one — moved, moved back, or a gym set afterwards on a
    // template that had none — their machine weights are that other gym's: clear the
    // ones still as primed (and a ladder still as built from them), then prime the blanks
    // for this gym. Not when the switch is off: that says the gym is the same, renamed.
    let renameOnly = false;
    if (this.gymMoved) renameOnly = !this.resetGymWeights;
    if (!renameOnly) {
      for (const te of this.draft.exercises) {
        const a = this.added.get(te);
        if (!a) continue;
        const ex = this.meta[te.exerciseId];
        if (!ex) continue;
        if (!isGymScoped(ex)) continue;
        if (sameGym(a.gym, gym)) continue;
        const p = this.primed.get(te);
        if (p) {
          for (const ps of te.plannedSets) {
            if (isWarmup(ps)) continue;
            if (ps.targetWeight === p.weight) delete ps.targetWeight;
          }
          const rungs = warmupLadder(p.weight, ex, settings.current.increments);
          te.plannedSets
            .filter((ps) => isWarmup(ps))
            .forEach((ps, k) => {
              if (rungs[k] !== undefined && ps.targetWeight === rungs[k].weight) delete ps.targetWeight;
            });
          this.primed.delete(te);
        }
        await this.primeWeightFrom(ex, te, this.draft);
        rebuildLadder(te, ex);
        this.added.set(te, { gym });
      }
    }
    if (this.gymMoved && this.resetGymWeights) {
      const draft = this.draft;
      // exercises paired with the stored ones the way stampEditedTargets pairs them:
      // the k-th occurrence of an exercise with its k-th occurrence before
      const queues = new Map<string, TemplateExercise[]>();
      for (const te of this.baseline?.exercises ?? []) {
        const q = queues.get(te.exerciseId);
        if (q) q.push(te);
        else queues.set(te.exerciseId, [te]);
      }
      for (const te of draft.exercises) {
        // An exercise added in this edit pairs with nothing stored — even a second Cable
        // Row moved above the stored one, which pairing by occurrence would hand the
        // stored row's weights. It was reconciled above.
        if (this.added.has(te)) continue;
        const before = queues.get(te.exerciseId)?.shift();
        const ex = this.meta[te.exerciseId];
        if (!ex || !isGymScoped(ex)) continue;
        if (!before) continue;
        clearOldGymWeights(te.plannedSets, before.plannedSets);
        await this.primeWeightFrom(ex, te, draft);
        rebuildLadder(te, ex);
      }
    }
    // Targets changed by hand outrank what was lifted last time (progression.ts).
    stampEditedTargets(this.draft, this.baseline, now);
    await getRepository().upsertTemplate($state.snapshot(this.draft));
    // A second save of the same draft must compare against what is now stored, and
    // nothing is "unsaved" any more.
    this.baseline = $state.snapshot(this.draft);
    this.pristine = JSON.stringify(this.draft);
    this.isNew = false;
    // Giving a routine its first gym says where its past workouts were done too: tag the ones
    // that name no gym yet, so "last time at this gym" works from the first workout
    // instead of starting from nothing. Best-effort — the template is already saved.
    if (gymSet && gym) {
      try {
        await getRepository().tagTemplateSessions(this.draft.id, gym);
      } catch {
        /* the sessions stay untagged; the history editor can set a gym by hand */
      }
    }
    return this.draft.id;
  }
}

export const editor = new EditorStore();
