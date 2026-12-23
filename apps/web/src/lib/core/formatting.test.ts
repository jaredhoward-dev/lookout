import { describe, expect, it } from 'vitest';
import { formatDate, formatMoney, formatShares, formatSignedMoney, moneyTone } from './formatting';

describe('formatMoney', () => {
	it('renders US dollars with two decimals', () => {
		expect(formatMoney(1850)).toBe('$1,850.00');
		expect(formatMoney(0)).toBe('$0.00');
		expect(formatMoney(-12.5)).toBe('-$12.50');
	});

	it('does not put a minus sign on an amount that rounds to zero', () => {
		expect(formatMoney(-0.004)).toBe('$0.00');
		expect(formatMoney(-0)).toBe('$0.00');
	});
});

describe('formatSignedMoney', () => {
	it('signs a gain and a loss, but not a flat zero', () => {
		expect(formatSignedMoney(240)).toBe('+$240.00');
		expect(formatSignedMoney(-240)).toBe('-$240.00');
		expect(formatSignedMoney(0)).toBe('$0.00');
	});

	// Summing realized P/L in floating point leaves residue: 0.1 + 0.2 - 0.3 is
	// 5.5e-17, which used to render as a gain of "+$0.00".
	it('reads an amount that rounds to zero as flat', () => {
		expect(formatSignedMoney(0.1 + 0.2 - 0.3)).toBe('$0.00');
		expect(formatSignedMoney(-0.004)).toBe('$0.00');
		expect(formatSignedMoney(0.01)).toBe('+$0.01');
	});
});

describe('moneyTone', () => {
	it('agrees with the sign formatSignedMoney shows', () => {
		expect(moneyTone(240)).toBe('positive');
		expect(moneyTone(-240)).toBe('negative');
		expect(moneyTone(0)).toBeNull();
		expect(moneyTone(0.1 + 0.2 - 0.3)).toBeNull();
		expect(moneyTone(-0.004)).toBeNull();
	});
});

describe('formatShares', () => {
	it('drops the decimal point on whole share counts', () => {
		expect(formatShares(9)).toBe('9');
		expect(formatShares(1000)).toBe('1,000');
	});

	it('keeps fractional shares but trims trailing zeros', () => {
		expect(formatShares(1.5)).toBe('1.5');
		expect(formatShares(0.25)).toBe('0.25');
		expect(formatShares(2.123456)).toBe('2.1235');
	});

	it('groups thousands on fractional counts as it does on whole ones', () => {
		expect(formatShares(1234.5)).toBe('1,234.5');
	});

	// An open holding must never read as "0 shares".
	it('does not round a tiny holding down to zero', () => {
		expect(formatShares(0.00001)).toBe('<0.0001');
		expect(formatShares(0)).toBe('0');
	});
});

describe('formatDate', () => {
	it('renders an em dash for a missing date', () => {
		expect(formatDate(null)).toBe('—');
		expect(formatDate(undefined)).toBe('—');
	});

	it('renders a date in a fixed en-US shape', () => {
		expect(formatDate(new Date(2026, 0, 12))).toBe('Jan 12, 2026');
	});
});
