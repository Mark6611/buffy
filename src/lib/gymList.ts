// The gyms the user's own data mentions, read through the repository. Kept apart from
// gyms.ts so that module stays pure (no storage) and unit-testable on its own.
import { getRepository } from '$lib/db';
import { knownGyms, type KnownGym } from '$lib/gyms';

export async function loadKnownGyms(): Promise<KnownGym[]> {
	const repo = getRepository();
	const [templates, sessions] = await Promise.all([repo.listTemplates(), repo.listSessions()]);
	return knownGyms(templates, sessions);
}
