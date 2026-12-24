import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		// SvelteKit 3 takes its config here; it no longer reads `svelte.config.js`.
		//
		// Static only — no SSR, no Node server. `src/routes/+layout.ts` turns SSR
		// off for every route, and the adapter emits `index.html` as an SPA
		// fallback, which is what S3 + CloudFront serves for any path that isn't a
		// real object.
		//
		// A server render would be worse than useless here: every page is behind
		// Supabase auth, so there is nothing to render before the session is known.
		sveltekit({
			preprocess: vitePreprocess(),
			adapter: adapter({
				fallback: 'index.html',
				precompress: false
			})
		})
	],

	// 7777 is this project's web port (docs/STACK.md). strictPort so a second
	// instance fails loudly instead of silently landing on 7778 — a dev server
	// on the wrong port looks exactly like a broken build.
	server: { port: 7777, strictPort: true },
	preview: { port: 7777, strictPort: true },

	test: {
		// Tests live beside the module they cover, so the glob has to recurse.
		include: ['src/**/*.{test,spec}.{js,ts}'],
		environment: 'node',
		// Vitest empties stylesheets by default; contrast.test.ts reads app.css.
		css: true
	}
});
