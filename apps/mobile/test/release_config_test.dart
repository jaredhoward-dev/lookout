import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  // Flutter's template declares INTERNET only for debug and profile, so a
  // release build that lacks it here installs fine and then fails every request.
  test('the main Android manifest, used by release builds, allows network', () {
    final manifest = File(
      'android/app/src/main/AndroidManifest.xml',
    ).readAsStringSync();

    expect(
      manifest,
      contains('<uses-permission android:name="android.permission.INTERNET"/>'),
    );
  });
}
