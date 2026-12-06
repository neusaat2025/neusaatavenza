import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final detail = File('lib/features/dcr/dcr_detail_sheet.dart')
      .readAsStringSync();
  final queue = File('lib/features/manager/dcr_approval_screen.dart')
      .readAsStringSync();

  group('DCR decision comments', () {
    test('the shared detail field explains when a comment is required', () {
      expect(detail, contains("labelText: 'Decision comment'"));
      expect(detail,
          contains('Required to reject the DCR; optional to approve.'));
      expect(detail,
          contains('Required to return the amendment; optional to approve.'));
      expect(detail, isNot(contains("labelText: 'Comment (optional)'")));
    });

    test('a missing rejection reason is shown inline and focused', () {
      expect(detail, contains("'A rejection reason is required.'"));
      expect(detail, contains('errorText: _commentError'));
      expect(detail, contains('_commentFocus.requestFocus()'));
    });

    test('the swipe approval queue also requires a rejection reason', () {
      expect(queue, contains("labelText: 'Rejection reason *'"));
      expect(queue, contains("error = 'Enter a rejection reason.'"));
      expect(queue, contains("child: const Text('Reject DCR')"));
    });
  });
}
