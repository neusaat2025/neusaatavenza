import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('company update composer uses one root-level keyboard inset', () {
    final screen = File('lib/features/notices/notices_screen.dart')
        .readAsStringSync();
    final composer = File('lib/features/notices/company_update_composer.dart')
        .readAsStringSync();

    final composeStart = screen.indexOf('Future<void> _compose');
    final composeEnd = screen.indexOf('Future<void> _markAllRead', composeStart);
    expect(composeStart, greaterThanOrEqualTo(0));
    expect(composeEnd, greaterThan(composeStart));
    expect(screen.substring(composeStart, composeEnd),
        contains('useRootNavigator: true'));

    expect(composer, contains('sheetBottomInset(context)'));
    expect(composer, isNot(contains('MediaQuery.viewInsetsOf(context).bottom')));
  });
}
