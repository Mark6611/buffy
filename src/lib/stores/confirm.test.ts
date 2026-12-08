// The confirm store's promises: every question gets exactly one answer.
import { describe, expect, it } from 'vitest';
import { confirmSheet } from './confirm.svelte';

describe('confirmSheet', () => {
	it('answers the question with the button pressed', async () => {
		const yes = confirmSheet.ask({ title: 'Delete?', confirm: 'Delete' });
		expect(confirmSheet.current?.title).toBe('Delete?');
		confirmSheet.answer(true);
		await expect(yes).resolves.toBe(true);
		expect(confirmSheet.current).toBeNull();
		const no = confirmSheet.ask({ title: 'Swap?', confirm: 'Swap' });
		confirmSheet.answer(false);
		await expect(no).resolves.toBe(false);
	});
	it('a new question answers the open one "no" and takes its place', async () => {
		const first = confirmSheet.ask({ title: 'First?', confirm: 'Go' });
		const second = confirmSheet.ask({ title: 'Second?', confirm: 'Go' });
		await expect(first).resolves.toBe(false);
		expect(confirmSheet.current?.title).toBe('Second?');
		confirmSheet.answer(true);
		await expect(second).resolves.toBe(true);
	});
	it('a second answer changes nothing', async () => {
		const q = confirmSheet.ask({ title: 'Once?', confirm: 'Go' });
		confirmSheet.answer(true);
		confirmSheet.answer(false); // e.g. the backdrop of the sheet on its way out
		await expect(q).resolves.toBe(true);
		const next = confirmSheet.ask({ title: 'Next?', confirm: 'Go' });
		expect(confirmSheet.current?.title).toBe('Next?'); // the stray answer did not close it
		confirmSheet.answer(false);
		await expect(next).resolves.toBe(false);
	});
});
