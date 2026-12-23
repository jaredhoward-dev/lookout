import 'package:intl/intl.dart';

final _money = NumberFormat.currency(locale: 'en_US', symbol: r'$');
final _zeroMoney = _money.format(0);
final _shares = NumberFormat('#,##0.####', 'en_US');
final _day = DateFormat.yMMMd('en_US');

/// An amount that rounds to zero shows no minus sign.
String formatMoney(double value) =>
    moneySign(value) == 0 ? _zeroMoney : _money.format(value);

/// The direction an amount displays as: 1, -1, or 0 when it shows as zero.
///
/// Summed P/L carries floating-point residue, so comparing with zero directly
/// would call 5.5e-17 a gain. Pick a gain or loss colour from this.
int moneySign(double value) {
  if (_money.format(value.abs()) == _zeroMoney) return 0;
  return value > 0 ? 1 : -1;
}

/// Realized P/L reads better with an explicit sign.
String formatSignedMoney(double value) => switch (moneySign(value)) {
  0 => _zeroMoney,
  final sign => '${sign > 0 ? '+' : '-'}${_money.format(value.abs())}',
};

/// Fractional shares are normal, but trailing zeros are noise. Show up to four
/// decimals and drop what isn't needed. A holding too small for that is shown as
/// a bound, because "0 shares" would say it isn't owned.
String formatShares(double value) {
  final formatted = _shares.format(value);
  return value > 0 && formatted == '0' ? '<0.0001' : formatted;
}

String formatDate(DateTime? value) => value == null ? '—' : _day.format(value);
