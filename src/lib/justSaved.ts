// "Workout saved": Finish leaves the workout's id here and the page it leads to takes it,
// once — so the confirmation is there on arrival and not again on a reload or the next
// visit. Session storage, like "Workout updated." (the editor's flag): gone with the app.
const KEY = 'buffy:justSaved';

export function markJustSaved(id: string): void {
	try {
		sessionStorage.setItem(KEY, id);
	} catch {
		/* no storage: the workout is saved, only the word for it is missing */
	}
}

/** Was this workout just finished? Reading it clears it, whichever workout it names. */
export function takeJustSaved(id: string): boolean {
	try {
		const saved = sessionStorage.getItem(KEY);
		sessionStorage.removeItem(KEY);
		return saved === id;
	} catch {
		return false;
	}
}
