import 'package:intl/intl.dart';

final _money = NumberFormat.currency(locale: 'en_US', symbol: r'$');
final _signedMoney = NumberFormat.currency(locale: 'en_US', symbol: r'$');
final _shares = NumberFormat('#,##0.####', 'en_US');
final _tinyShares = NumberFormat('#,##0.########', 'en_US');
final _day = DateFormat.yMMMd('en_US');

String formatMoney(double value) => _money.format(value);

/// Realized P/L reads better with an explicit sign. An amount that rounds to
/// zero gets none: summing doubles leaves residues that would show as "+$0.00".
String formatSignedMoney(double value) {
  final formatted = _signedMoney.format(value.abs());
  if (formatted == _signedMoney.format(0)) return formatted;
  if (value > 0) return '+$formatted';
  return '-$formatted';
}

/// Fractional shares are normal, but trailing zeros are noise. Show up to four
/// decimals and drop what isn't needed. A holding too small for that falls back
/// to the ledger's eight decimals rather than reading as zero shares.
String formatShares(double value) {
  final formatted = _shares.format(value);
  return formatted == '0' && value != 0 ? _tinyShares.format(value) : formatted;
}

String formatDate(DateTime? value) => value == null ? '—' : _day.format(value);
