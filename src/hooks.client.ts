import type { HandleClientError } from '@sveltejs/kit';

// Central client-side error handler: runs when an unexpected error is thrown in a
// load or a component render. Without it the throw reached the console and nothing
// else, and the user got SvelteKit's bare fallback page with no way back.
//
// Returns the shape +error.svelte reads as page.error. No third-party reporting: the
// app collects nothing and sends nothing (App Privacy: Data Not Collected).
export const handleError: HandleClientError = ({ error, event }) => {
	console.error('[client error]', event?.url?.pathname ?? '', error);
	return {
		message: error instanceof Error ? error.message : 'An unexpected error occurred.'
	};
};
