import adapterVercel from '@sveltejs/adapter-vercel';
import adapterStatic from '@sveltejs/adapter-static';

// Web (Vercel) ships with adapter-vercel. The Capacitor / iOS build uses adapter-static
// — a self-contained SPA in build/ that Capacitor wraps. Select with BUILD_TARGET=capacitor.
const native = process.env.BUILD_TARGET === 'capacitor';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	compilerOptions: {
		// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
		runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
	},
	kit: {
		adapter: native ? adapterStatic({ fallback: 'index.html' }) : adapterVercel(),
		paths: {
			// Root-relative asset URLs (/_app/…), never page-relative (./_app/…). The web
			// service worker answers EVERY navigation with the cached "/" shell; with relative
			// paths that shell asked for /trends/_app/… when served at /trends/backup, so a
			// reload or deep link into any nested route went blank once the worker was active
			// (caught by the WebKit e2e run, 2026-12-08). The native SPA fallback was already
			// absolute — SvelteKit always writes fallback pages that way.
			relative: false
		},
		experimental: {
			// Wrap each level that has an +error.svelte in <svelte:boundary>, so a component
			// that throws WHILE RENDERING shows src/routes/+error.svelte (via handleError in
			// src/hooks.client.ts). Without it only unknown routes reached the error page: a
			// render throw left the screen half-swapped with no way out.
			handleRenderingErrors: true
		},
		serviceWorker: {
			// the native app is fully bundled in the WebView — a service worker only
			// interferes there (it can intercept chunk loads and blank the screen)
			register: !native
		}
	}
};

export default config;
