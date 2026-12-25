// After an appeal is filed, the screen must say so.
//
// The form was always offered, so a rep could submit again and again with no
// sign the first had landed — and each submission overwrites
// `UnlockRequest.appeal`, quietly replacing the account they had already given.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/account_integrity_api.dart';

void main() {
  AccountIntegrityStatus statusWith(Map<String, dynamic>? appeal) =>
      AccountIntegrityStatus.fromJson({
        'user': {'accountStatus': 'LOCKED'},
        'strikes': const [],
        'openRequest': {
          'caseId': 'PR-2026-000003',
          if (appeal != null) 'appeal': appeal,
        },
      });

  group('knowing whether an appeal was filed', () {
    test('reads the submitted time from the open case', () {
      final s = statusWith({
        'message': 'I was at the clinic, the pin is wrong.',
        'submittedAt': '2026-08-15T09:26:00.000Z',
      });
      expect(s.hasAppealed, isTrue);
      expect(s.appealSubmittedAt, isNotNull);
      expect(s.appealMessage, contains('the pin is wrong'));
    });

    test('is false when nothing has been filed', () {
      expect(statusWith(null).hasAppealed, isFalse);
      expect(statusWith(null).appealMessage, isNull);
    });

    test('is false when the stored appeal has no timestamp', () {
      // Without a time there is nothing to show the rep, so treat it as unfiled
      // rather than claiming it is with the manager.
      expect(statusWith({'message': 'x'}).hasAppealed, isFalse);
    });
  });

  group('the screen', () {
    final screen =
        File('lib/features/profile/appeal_screen.dart').readAsStringSync();

    test('shows the filed appeal, and further input only adds to it', () {
      expect(screen, contains('if (s.hasAppealed) ...['));
      // The box stays (1.2.94) so a rep can add context, but the button and
      // hint say it is an addition, not a replacement.
      expect(screen, contains("s.hasAppealed ? 'Add supporting update'"));
      expect(screen, contains('without replacing anything already submitted'));
    });

    test('says it is waiting on the manager', () {
      expect(screen, contains('waiting for your manager to review'));
    });

    test('shows what was actually submitted', () {
      expect(screen, contains('s.appealMessage'));
    });
  });
}
