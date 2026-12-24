import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.hoisted(() => vi.fn());

vi.mock('#lib/supabase/client.ts', () => ({ supabase: () => ({ auth: { getSession } }) }));
vi.mock('#lib/config/env.ts', () => ({
	supabaseUrl: 'http://127.0.0.1:54421/',
	supabaseAnonKey: 'publishable'
}));

import {
	describeResult,
	importTransactions,
	nothingSkippedMessage,
	rowLabel,
	type ImportResult
} from './import-client';

const ok: ImportResult = {
	ingestRunId: 'run-1',
	rowsSeen: 3,
	rowsImported: 1,
	rowsDuplicate: 1,
	skipped: [{ row: 2, reason: 'unparseable date "x"', raw: { Date: 'x' } }]
};

function reply(body: string, status = 200) {
	vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
}

const run = () => importTransactions('robinhood-csv', 'csv');

beforeEach(() => {
	getSession.mockResolvedValue({ data: { session: { access_token: 't' } }, error: null });
});
afterEach(() => vi.unstubAllGlobals());

describe('importTransactions', () => {
	it('returns the counts and every skipped row', async () => {
		reply(JSON.stringify(ok));
		await expect(run()).resolves.toEqual(ok);
	});

	// These used to come back as a "successful" null or a half-built result: the
	// screen then showed nothing at all, or crashed on `skipped.length`.
	it.each([
		['a body that is not JSON', '<html>gateway</html>'],
		['an empty object', '{}'],
		['a missing skipped list', JSON.stringify({ ...ok, skipped: undefined })],
		['a missing count', JSON.stringify({ ...ok, rowsImported: null })]
	])('rejects a 200 with %s', async (_name, body) => {
		reply(body);
		await expect(run()).rejects.toThrow(/reply could not be read/);
	});

	it.each([
		['the function', { error: 'file too large' }, 'file too large'],
		['the gateway', { message: 'Invalid JWT' }, 'Invalid JWT'],
		['the edge runtime', { msg: 'Function not found' }, 'Function not found']
	])('shows the reason given by %s', async (_name, body, expected) => {
		reply(JSON.stringify(body), 400);
		await expect(run()).rejects.toThrow(expected);
	});

	it('falls back to the status when a failure gives no reason', async () => {
		reply('', 502);
		await expect(run()).rejects.toThrow('import failed (HTTP 502)');
	});

	it('reports a failed session refresh as itself, not as "signed out"', async () => {
		getSession.mockResolvedValue({ data: { session: null }, error: new Error('Failed to fetch') });
		await expect(run()).rejects.toThrow('Failed to fetch');
	});
});

describe('result wording', () => {
	it('does not claim an empty file was understood', () => {
		const empty = { ...ok, rowsSeen: 0, rowsImported: 0, rowsDuplicate: 0, skipped: [] };
		expect(nothingSkippedMessage(empty)).toBe('No transaction rows found in this file.');
		expect(nothingSkippedMessage({ ...empty, rowsSeen: 1 })).toMatch(/^Nothing skipped/);
	});

	it('labels a whole-file problem as the file, not as row 0', () => {
		expect(rowLabel({ row: 0, reason: '', raw: {} })).toBe('File');
		expect(rowLabel({ row: 7, reason: '', raw: {} })).toBe('Row 7');
	});

	it('summarises the outcome for a screen reader', () => {
		expect(describeResult(ok)).toBe('Import finished: 1 imported, 1 duplicate, 1 skipped.');
	});
});
