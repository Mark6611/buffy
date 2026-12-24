// Single entry point for data access. Components import { getRepository, ensureSeeded } from '$lib/db'.
import type { Repository } from './repository';
import { DexieRepository } from './dexie';
import { seedDatabase } from './seed';

export type { Repository } from './repository';

let repo: Repository | null = null;

// Every write goes through the repository, so it can count them: a screen that keeps
// what it last read (Home paints its last read on return, instead of skeletons) asks
// whether anything was written since, and reads afresh if so. Without it Home painted
// the old list after a template was edited, then reordered it a few frames later.
let writes = 0;
let landed: (() => void) | null = null;
const READS = /^(list|get|last)/;

/** How many repository writes have started or finished — compare two readings. */
export function writeCount(): number {
	return writes;
}

/** Called each time a write has landed: the automatic backup is made after any change
 *  ($lib/autoBackup). A write that failed changed nothing. */
export function onWrite(listener: () => void): void {
	landed = listener;
}

function counting(target: DexieRepository): Repository {
	return new Proxy(target, {
		get(t, prop) {
			const value = Reflect.get(t, prop, t);
			if (typeof value !== 'function') return value;
			if (typeof prop !== 'string' || READS.test(prop)) return value.bind(t);
			return (...args: unknown[]) => {
				writes++;
				const result = value.apply(t, args);
				// …and again once it lands, so a read made mid-write does not pass for fresh
				void Promise.resolve(result).then(
					(answer) => {
						writes++;
						// null is patchSessionHealth's "nothing to add": opening a workout in History
						// asks each time, and changed nothing
						if (answer !== null) landed?.();
					},
					() => void writes++
				);
				return result;
			};
		}
	}) as unknown as Repository;
}

export function getRepository(): Repository {
	if (!repo) repo = counting(new DexieRepository());
	return repo;
}

let seeding: Promise<void> | null = null;

/** Idempotent first-run seed. Safe to await on every page load. */
export function ensureSeeded(): Promise<void> {
	if (!seeding) {
		seeding = seedDatabase(getRepository()).catch((err) => {
			// Don't cache the failure — a corrupt/blocked open should be retryable on
			// the next navigation rather than wedging the app forever.
			seeding = null;
			console.error('[buffy] database init/seed failed', err);
			throw err;
		});
	}
	return seeding;
}
