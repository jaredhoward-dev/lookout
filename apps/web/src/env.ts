import { defineEnvVars } from '@sveltejs/kit/env';

/**
 * Every environment variable the app reads. SvelteKit 3 only exposes variables
 * declared here (through `$app/env/public`); an undeclared one is not readable.
 *
 * All four are public (this is a browser-only SPA, nothing here is a secret —
 * see `src/lib/config/env.ts`) and optional: the schema passes `undefined`
 * through and `src/lib/config/env.ts` supplies the local-stack default. They are
 * not `static`, so `pnpm check:web` and a build never depend on a running
 * Supabase stack.
 */
const optional = (value: string | undefined) => value;

export const variables = defineEnvVars({
	PUBLIC_SUPABASE_URL: {
		public: true,
		schema: optional,
		description: 'Supabase API URL. Defaults to the local stack.'
	},
	PUBLIC_SUPABASE_ANON_KEY: {
		public: true,
		schema: optional,
		description: 'Supabase publishable key, exported by bin/dev-run-web.sh or the deploy pipeline.'
	},
	PUBLIC_DEV_USER_EMAIL: {
		public: true,
		schema: optional,
		description: 'Seeded local user, used only against a loopback host.'
	},
	PUBLIC_DEV_USER_PASSWORD: {
		public: true,
		schema: optional,
		description: 'Password of the seeded local user.'
	}
});
