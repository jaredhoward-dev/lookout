import { describe, expect, it } from 'vitest';
import { variables } from './env.ts';

describe('declared environment variables', () => {
	const entries = Object.entries(variables);

	it('declares every variable src/lib/config/env.ts reads', () => {
		expect(Object.keys(variables).sort()).toEqual([
			'PUBLIC_DEV_USER_EMAIL',
			'PUBLIC_DEV_USER_PASSWORD',
			'PUBLIC_SUPABASE_ANON_KEY',
			'PUBLIC_SUPABASE_URL'
		]);
	});

	it.each(entries)('%s is public and read at startup, not inlined', (_name, config) => {
		expect(config.public).toBe(true);
		expect('static' in config && config.static).toBeFalsy();
	});

	// An absent variable must validate: check and build run without a Supabase stack.
	it.each(entries)('%s is optional', async (_name, config) => {
		const result = await config.schema['~standard'].validate(undefined);
		expect(result).toEqual({ value: undefined });
	});

	it.each(entries)('%s passes a set value through unchanged', async (_name, config) => {
		const result = await config.schema['~standard'].validate('value');
		expect(result).toEqual({ value: 'value' });
	});
});
