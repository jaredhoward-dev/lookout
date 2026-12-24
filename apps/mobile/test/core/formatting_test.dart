import 'package:flutter_test/flutter_test.dart';
import 'package:lookout/core/formatting.dart';

void main() {
  test('formatMoney renders currency', () {
    expect(formatMoney(1790), r'$1,790.00');
    expect(formatMoney(0), r'$0.00');
  });

  test('formatMoney does not sign an amount that rounds to zero', () {
    expect(formatMoney(-0.004), r'$0.00');
    expect(formatMoney(-0.0), r'$0.00');
    expect(formatMoney(-12.5), r'-$12.50');
  });

  test('formatSignedMoney makes direction explicit', () {
    expect(formatSignedMoney(240), r'+$240.00');
    expect(formatSignedMoney(-240), r'-$240.00');
    expect(formatSignedMoney(0), r'$0.00');
  });

  test('formatSignedMoney does not sign an amount that rounds to zero', () {
    expect(formatSignedMoney(0.1 + 0.2 - 0.3), r'$0.00');
    expect(formatSignedMoney(-0.004), r'$0.00');
    expect(formatSignedMoney(-0.01), r'-$0.01');
  });

  test('moneySign agrees with the sign formatSignedMoney shows', () {
    expect(moneySign(240), 1);
    expect(moneySign(-240), -1);
    expect(moneySign(0), 0);
    expect(moneySign(0.1 + 0.2 - 0.3), 0);
    expect(moneySign(-0.004), 0);
  });

  group('formatShares', () {
    // An open holding must never read as "0 shares".
    test('never shows a real holding as zero shares', () {
      expect(formatShares(0.00001), '<0.0001');
      expect(formatShares(0), '0');
    });

    test('groups thousands with or without a fraction', () {
      expect(formatShares(1234), '1,234');
      expect(formatShares(1234.5), '1,234.5');
    });

    test('drops the decimal for whole share counts', () {
      expect(formatShares(9), '9');
      expect(formatShares(16), '16');
    });

    test('keeps fractional shares without trailing zeros', () {
      expect(formatShares(0.5), '0.5');
      expect(formatShares(1.2345), '1.2345');
      expect(formatShares(2.5000), '2.5');
    });
  });

  test('formatDate renders an em dash for a missing date', () {
    expect(formatDate(null), '—');
    expect(formatDate(DateTime.parse('2026-01-12')), 'Jan 12, 2026');
  });
}
