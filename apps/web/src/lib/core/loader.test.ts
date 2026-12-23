import { describe, expect, it } from 'vitest';
import { createLoader, type LoadState } from './loader';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function setup() {
	const seen: LoadState<string>[] = [];
	const loader = createLoader<string>((state) => seen.push(state));
	return { loader, last: () => seen[seen.length - 1] };
}

describe('createLoader', () => {
	it('starts empty, then holds the loaded value', async () => {
		const { loader, last } = setup();
		const done = loader.load(async () => 'one');
		expect(last()).toEqual({ value: null, failed: false });

		await expect(done).resolves.toBe(true);
		expect(last()).toEqual({ value: 'one', failed: false });
	});

	it('reports a failed first load as failed, not as empty', async () => {
		const { loader, last } = setup();
		await expect(loader.load(() => Promise.reject(new Error('down')))).resolves.toBe(false);
		expect(last()).toEqual({ value: null, failed: true });
	});

	// Saving a note refreshes the position. Blanking the screen meanwhile
	// unmounted an open thesis editor and threw away what was typed in it.
	it('keeps the value on screen while it is being refreshed', async () => {
		const { loader, last } = setup();
		await loader.load(async () => 'one');

		const next = deferred<string>();
		const done = loader.load(() => next.promise);
		expect(last()).toEqual({ value: 'one', failed: false });

		next.resolve('two');
		await done;
		expect(last()).toEqual({ value: 'two', failed: false });
	});

	it('keeps the value but flags it when a refresh fails', async () => {
		const { loader, last } = setup();
		await loader.load(async () => 'one');
		await expect(loader.load(() => Promise.reject(new Error('down')))).resolves.toBe(false);
		expect(last()).toEqual({ value: 'one', failed: true });
	});

	it('ignores an older response that arrives after a newer one', async () => {
		const { loader, last } = setup();
		const slow = deferred<string>();
		const slowFailure = deferred<string>();
		const first = loader.load(() => slow.promise);
		const second = loader.load(() => slowFailure.promise);
		await loader.load(async () => 'newest');

		slow.resolve('stale');
		slowFailure.reject(new Error('stale'));
		await Promise.all([first, second]);
		expect(last()).toEqual({ value: 'newest', failed: false });
	});
});
