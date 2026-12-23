import {
	isAuthRetryableFetchError,
	type AuthChangeEvent,
	type Session
} from '@supabase/supabase-js';
import { devUserEmail, devUserPassword, supabaseUrl } from '#lib/config/env.ts';
import { supabase } from '#lib/supabase/client.ts';
import { shouldAutoLogin } from './dev-auto-login';

/**
 * Resolve the current session, signing in as the seeded dev user when — and only
 * when — this is a dev build talking to a loopback stack.
 *
 * Both conditions are required, exactly as in apps/mobile/lib/main.dart:
 * `import.meta.env.DEV` is the web's `kDebugMode`, and the host gate is what
 * stops a dev build accidentally pointed at production from sending a hardcoded
 * credential to it.
 */
export async function resolveSession(): Promise<Session | null> {
	const auth = supabase().auth;

	const { data, error: sessionError } = await auth.getSession();
	if (data.session) return data.session;

	// The stored session is intact but couldn't be refreshed because the auth
	// server didn't answer. That is an outage, not a signed-out user.
	if (isAuthRetryableFetchError(sessionError)) throw sessionError;

	if (!import.meta.env.DEV) return null;
	if (!shouldAutoLogin({ url: supabaseUrl, email: devUserEmail, password: devUserPassword })) {
		return null;
	}

	const { data: signedIn, error } = await auth.signInWithPassword({
		email: devUserEmail,
		password: devUserPassword
	});

	if (error) {
		// Not fatal — fall through to the sign-in form rather than blocking the
		// app on a stack that hasn't been seeded yet.
		console.warn('dev auto-login failed:', error.message);
		return null;
	}

	return signedIn.session;
}

export async function signIn(email: string, password: string): Promise<void> {
	const { error } = await supabase().auth.signInWithPassword({ email, password });
	if (error) throw error;
}

/**
 * Sign out everywhere, or at least here.
 *
 * supabase-js reports a failed global sign-out as a returned error and leaves the
 * session in browser storage, so ignoring it means the next page load signs the
 * same user back in. The `local` scope clears this browser before it touches the
 * network.
 */
export async function signOut(): Promise<void> {
	const { error } = await supabase().auth.signOut();
	if (!error) return;

	console.warn('sign-out could not revoke other sessions:', error.message);
	await supabase().auth.signOut({ scope: 'local' });
}

/**
 * The session to show after an auth event: an expired refresh token, a sign-out
 * in another tab, or a different user signing in there.
 *
 * INITIAL_SESSION is ignored because its null can also mean "couldn't refresh
 * yet"; resolveSession() owns the first read and tells the two apart.
 */
export function sessionAfter(
	event: AuthChangeEvent,
	next: Session | null,
	current: Session | null
): Session | null {
	return event === 'INITIAL_SESSION' ? current : next;
}

/** Calls back whenever the session changes. Returns the unsubscribe function. */
export function watchSession(
	onchange: (event: AuthChangeEvent, session: Session | null) => void
): () => void {
	const { data } = supabase().auth.onAuthStateChange(onchange);
	return () => data.subscription.unsubscribe();
}
