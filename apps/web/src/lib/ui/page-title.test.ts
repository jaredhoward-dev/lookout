import { describe, expect, it } from 'vitest';
import { pageTitle } from './page-title';

// Every route in the app, so a new page without a title of its own fails here.
const routes = Object.keys(import.meta.glob('../../routes/**/+page.svelte')).map(
	(path) => path.replace('../../routes', '').replace(/\/\+page\.svelte$/, '') || '/'
);

describe('pageTitle', () => {
	it('gives every route a distinct title', () => {
		expect(routes.length).toBeGreaterThan(0);
		const titles = routes.map(pageTitle);
		expect(new Set(titles).size).toBe(routes.length);
		expect(titles).not.toContain('Lookout');
	});

	it('falls back to the app name for an unknown route', () => {
		expect(pageTitle(null)).toBe('Lookout');
	});
});
