import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout/portfolio/position_detail_screen.dart';
import 'package:lookout/portfolio/positions_screen.dart';

import '../support/fake_repository.dart';

/// The smallest phone width still in use, at twice the default text size.
Future<void> pumpSmall(WidgetTester tester, Widget screen) async {
  tester.view.physicalSize = const Size(320, 640);
  tester.view.devicePixelRatio = 1;
  tester.platformDispatcher.textScaleFactorTestValue = 2;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearAllTestValues);

  await tester.pumpWidget(MaterialApp(home: screen));
  await tester.pumpAndSettle();
}

void main() {
  final position = buildPosition(
    name: 'Taiwan Semiconductor Manufacturing Company Limited Sponsored ADR',
    quantity: 1234.5678,
    costBasis: 123456.78,
    realizedPl: -12345.67,
  );

  testWidgets('the portfolio list fits', (tester) async {
    final repo = FakePortfolioRepository(positionsResult: [position]);
    await pumpSmall(tester, PositionsScreen(repository: repo));

    expect(tester.takeException(), isNull);
    expect(find.text(r'$123,456.78'), findsWidgets);
  });

  testWidgets('the position header fits', (tester) async {
    await pumpSmall(
      tester,
      PositionDetailScreen(
        position: position,
        repository: FakePortfolioRepository(),
      ),
    );

    expect(tester.takeException(), isNull);
    expect(find.text(r'$123,456.78'), findsOneWidget);
  });

  testWidgets('a superseded thesis fits', (tester) async {
    await pumpSmall(
      tester,
      PositionDetailScreen(
        // Short figures and no name, so only the thesis card is under test.
        position: buildPosition(
          name: null,
          quantity: 1,
          costBasis: 1,
          avgCost: null,
          realizedPl: 0,
        ),
        repository: FakePortfolioRepository(
          thesesResult: [buildThesis(supersededAt: DateTime.utc(2026, 5, 4))],
        ),
      ),
    );
    await tester.scrollUntilVisible(find.textContaining('superseded'), 100);

    expect(tester.takeException(), isNull);
  });
}
