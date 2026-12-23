/**
 * Display formatting. Locale is pinned to en-US rather than taken from the
 * browser: the numbers are US-market dollars, and a machine set to de-DE
 * rendering `$1.850,00` would read as a different amount, not a translation.
 *
 * Mirrors apps/mobile/lib/core/formatting.dart.
 */

const money = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD'
});

const shares = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const SMALLEST_SHOWN_SHARES = 0.0001;

const day = new Intl.DateTimeFormat('en-US', {
	year: 'numeric',
	month: 'short',
	day: 'numeric'
});

const ZERO_MONEY = money.format(0);

export function formatMoney(value: number): string {
	// Intl renders -0.004 as "-$0.00".
	return isZeroMoney(value) ? ZERO_MONEY : money.format(value);
}

/**
 * Whether an amount displays as zero. Summed P/L carries floating-point residue,
 * so an exact `=== 0` would call 5.5e-17 a gain.
 */
function isZeroMoney(value: number): boolean {
	return money.format(Math.abs(value)) === ZERO_MONEY;
}

/** The colour that goes with formatSignedMoney; null when it shows no sign. */
export function moneyTone(value: number): 'positive' | 'negative' | null {
	if (isZeroMoney(value)) return null;
	return value > 0 ? 'positive' : 'negative';
}

/** Realized P/L reads better with an explicit sign. */
export function formatSignedMoney(value: number): string {
	const tone = moneyTone(value);
	if (tone === null) return ZERO_MONEY;
	return `${tone === 'positive' ? '+' : '-'}${money.format(Math.abs(value))}`;
}

/**
 * Fractional shares are normal, but trailing zeros are noise. Show up to four
 * decimals and drop what isn't needed. A holding too small for that is shown as
 * a bound, because "0 shares" would say it isn't owned.
 */
export function formatShares(value: number): string {
	const formatted = shares.format(value);
	return value > 0 && formatted === '0' ? `<${SMALLEST_SHOWN_SHARES}` : formatted;
}

export function formatDate(value: Date | null | undefined): string {
	return value ? day.format(value) : '—';
}
