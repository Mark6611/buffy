// Gyms. A workout — and the template it usually starts from — can carry the name of
// the gym it was done at. Pure and framework-free; nothing here touches storage.
//
// WHY: the same machine at another gym is calibrated differently — 40 on one stack is
// not 40 on the next. Before this, the only way to keep the numbers apart was one
// copy of a template per gym, and auto-progression still read "last time" from
// whichever gym was most recent. Now a machine or cable exercise takes its last time,
// its next target and its history from sessions AT THIS GYM. Free weights and
// bodyweight are the same everywhere, so they keep one history across all gyms.
//
// A gym is just its NAME, stored on the template and the session (`gym?: string`) —
// there is no gym table and no gym id, so nothing new rides iCloud sync and a backup
// stays a plain file. Names compare case- and spacing-insensitively (gymKey); the
// list of gyms is derived at read time from the records that carry one (knownGyms).
// Renaming is a rewrite of those records (repository.renameGym).
import type { Equipment, Exercise, ID, Template, WorkoutSession } from '$lib/types';

/** Equipment whose load only means something at the gym it was lifted at. */
const GYM_SCOPED: ReadonlySet<Equipment> = new Set<Equipment>(['machine', 'cable']);

export const GYM_NAME_MAX = 40;

/** What isGymScoped needs to know about an exercise. */
export type GymBound = Pick<Exercise, 'equipment' | 'trackingType' | 'loadType'>;

/**
 * Does this exercise keep a separate history per gym? Only when there is a LOAD that
 * the gym's equipment sets: a machine or cable exercise logged as weight × reps. A
 * bodyweight movement or a timed hold done on a machine has no stack to calibrate —
 * its reps and seconds mean the same everywhere, so it keeps one history.
 */
export function isGymScoped(ex: GymBound | undefined | null): boolean {
	if (!ex || !GYM_SCOPED.has(ex.equipment)) return false;
	if (ex.trackingType !== 'weight_reps') return false;
	return ex.loadType !== 'bodyweight';
}

/** What the user typed, as it is stored: trimmed, inner whitespace collapsed, capped.
 *  Blank is "no gym" and comes back undefined so the field can be deleted, not kept as ''. */
export function normalizeGym(name: string | null | undefined): string | undefined {
	if (typeof name !== 'string') return undefined;
	const clean = name.replace(/\s+/g, ' ').trim().slice(0, GYM_NAME_MAX).trim();
	return clean === '' ? undefined : clean;
}

/** Identity of a gym: "Fitness First", "fitness  first" and " FITNESS FIRST " are one. */
export function gymKey(name: string | null | undefined): string {
	// toLowerCase, not toLocaleLowerCase: the key must not depend on the device's language
	return (normalizeGym(name) ?? '').toLowerCase();
}

export function sameGym(a: string | null | undefined, b: string | null | undefined): boolean {
	return gymKey(a) === gymKey(b);
}

export interface KnownGym {
	/** the spelling most recently used */
	name: string;
	sessions: number;
	templates: number;
	/** ISO start of the latest session there, '' when only templates carry it */
	lastUsed: string;
}

/**
 * Every gym the data mentions, most recently trained at first; gyms only a template
 * names come after, alphabetically. Pass live lists (tombstones already filtered).
 */
export function knownGyms(templates: readonly Template[], sessions: readonly WorkoutSession[]): KnownGym[] {
	const byKey = new Map<string, KnownGym>();
	const touch = (raw: string | undefined): KnownGym | null => {
		const name = normalizeGym(raw);
		if (!name) return null;
		const key = gymKey(name);
		let gym = byKey.get(key);
		if (!gym) {
			gym = { name, sessions: 0, templates: 0, lastUsed: '' };
			byKey.set(key, gym);
		}
		return gym;
	};
	for (const s of sessions) {
		const gym = touch(s.gym);
		if (!gym) continue;
		gym.sessions++;
		if (s.startedAt > gym.lastUsed) {
			gym.lastUsed = s.startedAt;
			gym.name = normalizeGym(s.gym)!; // the latest spelling wins
		}
	}
	for (const t of templates) {
		const gym = touch(t.gym);
		if (gym) gym.templates++;
	}
	return [...byKey.values()].sort((a, b) => {
		if (a.lastUsed !== b.lastUsed) return a.lastUsed < b.lastUsed ? 1 : -1;
		return a.name.localeCompare(b.name);
	});
}

/** The gym of the most recent FINISHED session that names one — a quick log starts there. */
export function lastUsedGym(sessions: readonly WorkoutSession[]): string | undefined {
	let best: WorkoutSession | undefined;
	for (const s of sessions) {
		if (!s.endedAt || !normalizeGym(s.gym)) continue;
		if (!best || s.startedAt > best.startedAt) best = s;
	}
	return normalizeGym(best?.gym);
}

/** Where "last time" came from, for one exercise in a workout at `gym`. */
export interface LastTime {
	last: WorkoutSession | undefined;
	/**
	 * The exercise is gym-scoped, the workout names a gym, and every session that has
	 * logged it names a DIFFERENT gym — `last` is the most recent of those. Its numbers
	 * are a starting point only: they were lifted on another gym's equipment. Holds
	 * that gym's name.
	 */
	elsewhere?: string;
}

/**
 * The session auto-progression should read for `ex` in a workout at `gym`.
 * Free weights, bodyweight and cardio — or a workout with no gym — take the most
 * recent session anywhere, exactly as before gyms existed.
 *
 * For a gym-scoped exercise the lookup with `gym` returns the latest session AT THAT
 * GYM OR NAMING NO GYM (see Repository.lastSessionForExercise). An untagged session is
 * "we do not know where", not "somewhere else": most people train at one gym, and
 * tagging one template must not make every other workout — an untagged template, a
 * quick log, one synced from another device — vanish from "last time". Only a session
 * that names a different gym is elsewhere.
 */
export async function lastTimeFor(
	lookup: (exerciseId: ID, opts?: { gym?: string }) => Promise<WorkoutSession | undefined>,
	ex: Pick<Exercise, 'id'> & GymBound,
	gym: string | undefined
): Promise<LastTime> {
	const here = normalizeGym(gym);
	if (!here || !isGymScoped(ex)) return { last: await lookup(ex.id) };
	const atGym = await lookup(ex.id, { gym: here });
	if (atGym) return { last: atGym };
	const anywhere = await lookup(ex.id);
	if (!anywhere) return { last: undefined };
	return { last: anywhere, elsewhere: normalizeGym(anywhere.gym) ?? '' };
}

/**
 * Should the template's planned WEIGHTS be read for this exercise in this workout?
 * Not when it is gym-scoped and the workout is at a different gym than the template's
 * own: those weights were set on the other gym's machines. Reps, hold times and rest
 * are the routine and still apply.
 */
export function planWeightsApply(
	ex: GymBound,
	templateGym: string | undefined,
	workoutGym: string | undefined
): boolean {
	if (!isGymScoped(ex)) return true;
	if (!normalizeGym(workoutGym) || !normalizeGym(templateGym)) return true;
	return sameGym(templateGym, workoutGym);
}
