const TITLES: Record<string, string> = {
	'/': 'Portfolio',
	'/import': 'Import transactions',
	'/positions/[instrumentId]': 'Position'
};

/**
 * The document title for a route id. SvelteKit announces it to screen readers
 * after each navigation, so every page needs one of its own.
 */
export function pageTitle(routeId: string | null): string {
	const title = routeId === null ? undefined : TITLES[routeId];
	return title ? `${title} · Lookout` : 'Lookout';
}
