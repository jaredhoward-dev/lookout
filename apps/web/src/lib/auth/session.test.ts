import { AuthRetryableFetchError, AuthSessionMissingError, type Session } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
	getSession: vi.fn(),
	signInWithPassword: vi.fn(),
	signOut: vi.fn()
}));

vi.mock('#lib/supabase/client.ts', () => ({ supabase: () => ({ auth }) }));
vi.mock('#lib/config/env.ts', () => ({
	supabaseUrl: 'http://127.0.0.1:54421',
	devUserEmail: 'dev@example.test',
	devUserPassword: 'not-a-real-password'
}));

import { resolveSession, sessionAfter, signOut } from './session';

const sessionFor = (id: string) => ({ user: { id } }) as unknown as Session;

beforeEach(() => vi.resetAllMocks());

describe('resolveSession', () => {
	// The stored session is still there; the auth server just couldn't be reached
	// to refresh it. Returning null would claim the user is signed out.
	it('surfaces an unreachable auth server instead of reporting "signed out"', async () => {
		const error = new AuthRetryableFetchError('Failed to fetch', 0);
		auth.getSession.mockResolvedValue({ data: { session: null }, error });

		await expect(resolveSession()).rejects.toBe(error);
		expect(auth.signInWithPassword).not.toHaveBeenCalled();
	});

	// After a local database reset the stored refresh token is simply dead.
	it('still falls through to the dev sign-in when the stored session was rejected', async () => {
		const session = sessionFor('dev');
		auth.getSession.mockResolvedValue({
			data: { session: null },
			error: new AuthSessionMissingError()
		});
		auth.signInWithPassword.mockResolvedValue({ data: { session }, error: null });

		await expect(resolveSession()).resolves.toBe(session);
	});
});

describe('signOut', () => {
	it('revokes every session when the server answers', async () => {
		auth.signOut.mockResolvedValue({ error: null });

		await signOut();
		expect(auth.signOut).toHaveBeenCalledTimes(1);
		expect(auth.signOut).toHaveBeenCalledWith();
	});

	// A global sign-out that fails leaves the session in browser storage, so the
	// next page load would sign the same user straight back in.
	it('clears this browser when the server cannot be reached', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const error = new AuthRetryableFetchError('Failed to fetch', 0);
		auth.signOut.mockResolvedValue({ error });

		await signOut();
		expect(auth.signOut).toHaveBeenLastCalledWith({ scope: 'local' });
	});
});

describe('sessionAfter', () => {
	const current = sessionFor('a');

	it('drops the session on an expiry or a sign-out in another tab', () => {
		expect(sessionAfter('SIGNED_OUT', null, current)).toBeNull();
	});

	it('follows a different user signing in from another tab', () => {
		const other = sessionFor('b');
		expect(sessionAfter('SIGNED_IN', other, current)).toBe(other);
	});

	// Its null can mean "couldn't refresh yet"; resolveSession owns the first read.
	it('ignores the initial event', () => {
		expect(sessionAfter('INITIAL_SESSION', null, current)).toBe(current);
	});
});
