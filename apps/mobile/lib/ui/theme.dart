import 'package:material_ui/material_ui.dart';

import '../core/formatting.dart';

ThemeData buildTheme(Brightness brightness) {
  final scheme = ColorScheme.fromSeed(
    seedColor: const Color(0xFF1F6F5C),
    brightness: brightness,
  );

  return ThemeData(
    colorScheme: scheme,
    useMaterial3: true,
    cardTheme: CardThemeData(
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    listTileTheme: const ListTileThemeData(
      contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 4),
    ),
  );
}

/// Money reads much better in a tabular font — columns line up and digits stop
/// jittering as values change.
const tabularFigures = TextStyle(fontFeatures: [FontFeature.tabularFigures()]);

/// The colour that goes with formatSignedMoney; null when it shows no sign.
Color? moneyTone(double value, ColorScheme scheme) =>
    switch (moneySign(value)) {
      0 => null,
      final sign => sign > 0 ? scheme.primary : scheme.error,
    };
