import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout/portfolio/position_detail_screen.dart';

import '../support/fake_repository.dart';

Future<void> openDetail(
  WidgetTester tester,
  FakePortfolioRepository repo,
) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Builder(
        builder: (context) => TextButton(
          onPressed: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) => PositionDetailScreen(
                position: buildPosition(),
                repository: repo,
              ),
            ),
          ),
          child: const Text('Open'),
        ),
      ),
    ),
  );
  await tester.tap(find.text('Open'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a failed save says so and keeps the note text', (tester) async {
    await openDetail(tester, FakePortfolioRepository(failsOnWrite: true));

    await tester.enterText(find.byType(TextField), 'Trimmed the position.');
    await tester.tap(find.byIcon(Icons.add));
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(find.textContaining("Couldn't save your note"), findsOneWidget);
    expect(find.text('Trimmed the position.'), findsOneWidget);
  });

  testWidgets('leaving while a note is saving does not touch a dead screen', (
    tester,
  ) async {
    final gate = Completer<void>();
    final repo = FakePortfolioRepository(writeGate: gate);
    await openDetail(tester, repo);

    await tester.enterText(find.byType(TextField), 'Trimmed the position.');
    await tester.tap(find.byIcon(Icons.add));
    await tester.pump();
    tester.state<NavigatorState>(find.byType(Navigator)).pop();
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(find.byType(PositionDetailScreen), findsNothing);

    gate.complete();
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(repo.addedNotes, ['Trimmed the position.']);
  });

  // The field is cleared once the save lands, which would discard anything
  // typed in the meantime.
  testWidgets('the note cannot be edited while it is saving', (tester) async {
    final gate = Completer<void>();
    await openDetail(tester, FakePortfolioRepository(writeGate: gate));

    await tester.enterText(find.byType(TextField), 'Trimmed the position.');
    await tester.tap(find.byIcon(Icons.add));
    await tester.pump();
    expect(tester.widget<TextField>(find.byType(TextField)).readOnly, isTrue);

    gate.complete();
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byType(TextField)).readOnly, isFalse);
  });

  testWidgets('the add button has a name for screen readers', (tester) async {
    await openDetail(tester, FakePortfolioRepository());

    expect(find.byTooltip('Add note'), findsOneWidget);
  });
}
