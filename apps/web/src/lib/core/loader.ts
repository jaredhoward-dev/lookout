export interface LoadState<T> {
	/** The last value loaded, or null before the first one arrives. */
	value: T | null;
	/** The most recent attempt failed. `value` may still hold older data. */
	failed: boolean;
}

/**
 * Runs a screen's fetch and keeps the previous value on show while it is
 * repeated.
 *
 * A bare `{#await}` swaps to its pending branch on every refresh, which unmounts
 * everything under it, including a half-written form. This holds the value
 * instead, and drops any response that a newer request has overtaken.
 *
 * Resolves to whether the latest data is now showing.
 */
export function createLoader<T>(onchange: (state: LoadState<T>) => void) {
	let latest = 0;
	let value: T | null = null;

	return {
		async load(fetch: () => Promise<T>): Promise<boolean> {
			const request = ++latest;
			onchange({ value, failed: false });

			try {
				const loaded = await fetch();
				if (request !== latest) return true;
				value = loaded;
				onchange({ value, failed: false });
				return true;
			} catch {
				// Overtaken: the newer request reports its own outcome.
				if (request !== latest) return true;
				onchange({ value, failed: true });
				return false;
			}
		}
	};
}
