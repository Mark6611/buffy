// "Are you sure?" as a sheet with labelled buttons, instead of window.confirm — which
// in the iOS app is a system alert reading "Cancel / Ok" (Capacitor's WKUIDelegate), and
// "Ok" tells nobody what it is about to do. One sheet for the whole app, rendered by
// ConfirmSheet in the root layout; callers await the answer:
//
//   if (!(await confirmSheet.ask({ title: 'Delete "Push Day"?', confirm: 'Delete', destructive: true }))) return;
//
// Every dismissal that is not the confirm button — Cancel, the backdrop, the grabber,
// Escape, another ask replacing it, leaving the screen — answers false.

export interface ConfirmRequest {
	/** The question, short: 'Delete "Push Day"?' */
	title: string;
	/** What happens, in a sentence: what is lost, what is kept. */
	message?: string;
	/** The action, as a verb: "Delete", "Discard", "Swap". Never "OK". */
	confirm: string;
	/** The way out; "Cancel" unless something clearer fits ("Keep going"). */
	cancel?: string;
	/** Red: the action removes something. */
	destructive?: boolean;
}

class ConfirmStore {
	current = $state<(ConfirmRequest & { id: number }) | null>(null);
	private resolve: ((ok: boolean) => void) | null = null;
	private seq = 0;

	ask(request: ConfirmRequest): Promise<boolean> {
		this.answer(false); // one question at a time: a new one answers the old one "no"
		return new Promise<boolean>((resolve) => {
			this.resolve = resolve;
			this.current = { ...request, id: ++this.seq };
		});
	}

	answer(ok: boolean) {
		const resolve = this.resolve;
		this.resolve = null;
		this.current = null;
		resolve?.(ok);
	}
}

export const confirmSheet = new ConfirmStore();
