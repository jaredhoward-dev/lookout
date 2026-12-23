import { supabaseAnonKey, supabaseUrl } from '#lib/config/env.ts';
import { asIntOrNull, asString } from '#lib/core/json.ts';
import { supabase } from '#lib/supabase/client.ts';

/** A row the adapter deliberately did not import, and why. */
export interface SkippedRow {
	/** 1-based row number in the source file, excluding the header. 0 is the whole file. */
	row: number;
	reason: string;
	raw: Record<string, string>;
}

/** The edge function's response — see _shared/ingest/handler.ts ImportResult. */
export interface ImportResult {
	ingestRunId: string;
	rowsSeen: number;
	/** Rows newly written. A re-import of an overlapping export reports 0. */
	rowsImported: number;
	/** Parsed rows already present, so not written again. */
	rowsDuplicate: number;
	skipped: SkippedRow[];
}

/** Adapter ids. Paired to INGEST_SOURCES and the `source` CHECK constraint. */
export const IMPORT_SOURCES = ['robinhood-csv'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the response field by field. A body that isn't the promised shape is an
 * error, never a zero count or an empty skipped list: those would report rows as
 * accounted for when nobody knows.
 */
function parseImportResult(body: unknown): ImportResult {
	if (isRecord(body) && Array.isArray(body.skipped)) {
		const ingestRunId = asString(body.ingestRunId);
		const rowsSeen = asIntOrNull(body.rowsSeen);
		const rowsImported = asIntOrNull(body.rowsImported);
		const rowsDuplicate = asIntOrNull(body.rowsDuplicate);

		if (ingestRunId && rowsSeen !== null && rowsImported !== null && rowsDuplicate !== null) {
			return {
				ingestRunId,
				rowsSeen,
				rowsImported,
				rowsDuplicate,
				skipped: body.skipped as SkippedRow[]
			};
		}
	}

	throw new Error("The server's reply could not be read, so the import may not have finished.");
}

/** The function says `error`; the gateway and edge runtime say `message` or `msg`. */
function failureReason(body: unknown): string | null {
	if (!isRecord(body)) return null;
	return asString(body.error) || asString(body.message) || asString(body.msg) || null;
}

export function rowLabel(row: SkippedRow): string {
	return row.row === 0 ? 'File' : `Row ${row.row}`;
}

/** What to say when `skipped` is empty: a file with no rows was not "understood". */
export function nothingSkippedMessage(result: ImportResult): string {
	return result.rowsSeen === 0
		? 'No transaction rows found in this file.'
		: 'Nothing skipped — every row in the file was understood.';
}

/** One sentence for the screen reader; the tiles carry the same numbers. */
export function describeResult(result: ImportResult): string {
	return (
		`Import finished: ${result.rowsImported} imported, ` +
		`${result.rowsDuplicate} duplicate, ${result.skipped.length} skipped.`
	);
}

/**
 * POST the CSV text to the `import-transactions` edge function.
 *
 * Plain `fetch` rather than `supabase.functions.invoke` so a non-2xx response
 * can be surfaced with the server's own message — `invoke` buries it inside a
 * FunctionsHttpError and the reason a file was rejected is the whole point of
 * the screen.
 *
 * The user id is never sent: the function resolves the caller from this token.
 */
export async function importTransactions(
	source: ImportSource,
	content: string
): Promise<ImportResult> {
	const { data, error } = await supabase().auth.getSession();
	if (error) throw error;
	const accessToken = data.session?.access_token;
	if (!accessToken) throw new Error('Importing requires a signed-in user.');

	const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/import-transactions`;

	const response = await fetch(endpoint, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			apikey: supabaseAnonKey,
			Authorization: `Bearer ${accessToken}`
		},
		body: JSON.stringify({ source, content })
	});

	const body: unknown = await response.json().catch(() => null);

	if (!response.ok) {
		throw new Error(failureReason(body) ?? `import failed (HTTP ${response.status})`);
	}

	return parseImportResult(body);
}
