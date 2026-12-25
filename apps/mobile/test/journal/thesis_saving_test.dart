import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout/portfolio/position_detail_screen.dart';

import '../support/fake_repository.dart';

const _rationale = 'Cloud capex cycle is underappreciated.';

Future<void> openEditor(
  WidgetTester tester,
  FakePortfolioRepository repo,
) async {
  await tester.pumpWidget(
    MaterialApp(
      home: PositionDetailScreen(position: buildPosition(), repository: repo),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.text('Write'));
  await tester.pumpAndSettle();
  await tester.enterText(
    find.widgetWithText(TextField, 'Why do you own this?'),
    _rationale,
  );
}

Future<void> dismissSheet(WidgetTester tester) async {
  await tester.tapAt(const Offset(10, 10));
  await tester.pump();
}

void main() {
  // A second supersede would stamp the thesis written a moment earlier, and
  // the second pop would close the screen underneath the sheet.
  testWidgets('a double tap on Save writes one thesis', (tester) async {
    final gate = Completer<void>();
    final repo = FakePortfolioRepository(writeGate: gate);
    await openEditor(tester, repo);

    // No pump in between: both taps land before the button can disable itself.
    await tester.tap(find.text('Save'));
    await tester.tap(find.text('Save'));
    gate.complete();
    await tester.pumpAndSettle();

    expect(repo.supersededRationales, [_rationale]);
    expect(find.byType(PositionDetailScreen), findsOneWidget);
  });

  testWidgets('a save that lands after the sheet is dismissed still shows', (
    tester,
  ) async {
    final gate = Completer<void>();
    final repo = FakePortfolioRepository(writeGate: gate);
    await openEditor(tester, repo);

    await tester.tap(find.text('Save'));
    await tester.pump();
    await dismissSheet(tester);
    await tester.pumpAndSettle();
    expect(find.text('Write AAPL thesis'), findsNothing);

    repo.thesesResult = [buildThesis(rationale: _rationale)];
    gate.complete();
    await tester.pumpAndSettle();

    expect(find.text(_rationale), findsOneWidget);
  });

  testWidgets('a save landing mid-dismissal does not pop the screen below', (
    tester,
  ) async {
    final gate = Completer<void>();
    final repo = FakePortfolioRepository(writeGate: gate);
    await openEditor(tester, repo);

    await tester.tap(find.text('Save'));
    await tester.pump();
    await dismissSheet(tester);
    gate.complete();
    await tester.pumpAndSettle();

    expect(find.byType(PositionDetailScreen), findsOneWidget);
  });

  testWidgets('a save that fails after dismissal is reported', (tester) async {
    final gate = Completer<void>();
    final repo = FakePortfolioRepository(writeGate: gate, failsOnWrite: true);
    await openEditor(tester, repo);

    await tester.tap(find.text('Save'));
    await tester.pump();
    await dismissSheet(tester);
    await tester.pumpAndSettle();
    gate.complete();
    await tester.pumpAndSettle();

    expect(find.textContaining("Couldn't save your thesis"), findsOneWidget);
  });

  // Android 15 draws apps edge to edge, so the sheet has to leave room for the
  // navigation bar itself.
  testWidgets('Save stays clear of the system navigation bar', (tester) async {
    tester.view.padding = FakeViewPadding(
      bottom: 48 * tester.view.devicePixelRatio,
    );
    tester.view.viewPadding = tester.view.padding;
    addTearDown(tester.view.reset);
    await openEditor(tester, FakePortfolioRepository());

    final screenHeight =
        tester.view.physicalSize.height / tester.view.devicePixelRatio;
    expect(
      tester.getBottomLeft(find.widgetWithText(FilledButton, 'Save')).dy,
      lessThanOrEqualTo(screenHeight - 48),
    );
  });

  testWidgets('the conviction slider announces its value out of five', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    await openEditor(tester, FakePortfolioRepository());

    expect(find.semantics.byValue('Conviction 3 of 5'), findsOne);
    semantics.dispose();
  });
}
