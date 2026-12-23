import { describe, expect, it } from 'vitest';
import css from '../../app.css?raw';

/** WCAG 2.2 contrast over the design tokens, in both colour schemes. */
type Tokens = Record<string, string>;

function tokensIn(block: string): Tokens {
	return Object.fromEntries(
		[...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((match) => [match[1], match[2]])
	);
}

function luminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((start) => {
		const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
	const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
	return (light + 0.05) / (dark + 0.05);
}

const [light, dark] = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((match) => tokensIn(match[1]));

describe.each([
	['light', light],
	['dark', { ...light, ...dark }]
])('%s tokens', (_scheme, tokens) => {
	it.each(['text', 'muted', 'positive', 'negative'])('%s text reaches 4.5:1', (name) => {
		expect(contrast(tokens[name], tokens.surface)).toBeGreaterThanOrEqual(4.5);
		expect(contrast(tokens[name], tokens.bg)).toBeGreaterThanOrEqual(4.5);
	});

	it('primary button text reaches 4.5:1', () => {
		expect(contrast(tokens['accent-contrast'], tokens.accent)).toBeGreaterThanOrEqual(4.5);
	});

	// 1.4.11: a text field is only identifiable by its border.
	it.each(['control-border', 'accent'])('%s reaches 3:1 as a boundary', (name) => {
		expect(tokens[name]).toBeDefined();
		expect(contrast(tokens[name], tokens.surface)).toBeGreaterThanOrEqual(3);
		expect(contrast(tokens[name], tokens.bg)).toBeGreaterThanOrEqual(3);
	});
});
