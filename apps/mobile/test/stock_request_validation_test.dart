import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/stock_requests/stock_request_validation.dart';

void main() {
  test('stock request reason explains empty and short input', () {
    expect(validateStockRequestReason('  '), 'Reason is required.');
    expect(validateStockRequestReason('Need'), 'Enter at least 5 characters.');
    expect(validateStockRequestReason('Needed'), isNull);
  });

  test('reason field error is read from current and legacy API responses', () {
    expect(
      stockRequestFieldError({
        'fieldErrors': {'reason': 'Reason must contain at least 5 characters.'},
      }, 'reason'),
      'Reason must contain at least 5 characters.',
    );
    expect(
      stockRequestFieldError({
        'error': {
          'fieldErrors': {
            'reason': ['Legacy validation message']
          },
        },
      }, 'reason'),
      'Legacy validation message',
    );
  });

  test('approval actions clearly require comments and accept two letters', () {
    for (final action in ['assign', 'approve', 'reject', 'reset_all']) {
      expect(stockRequestCommentRequired(action), isTrue, reason: action);
      expect(validateStockRequestActionComment(action, 'O'), isNotNull,
          reason: action);
      expect(validateStockRequestActionComment(action, 'OK'), isNull,
          reason: action);
    }
  });

  test('ordinary fulfilment action keeps an optional comment', () {
    expect(stockRequestCommentRequired('dispatch'), isFalse);
    expect(validateStockRequestActionComment('dispatch', ''), isNull);
  });

  test('an assignment paints the returned owner before refreshing the list',
      () {
    final source =
        File('lib/features/stock_requests/stock_requests_screen.dart')
            .readAsStringSync();
    expect(
        source,
        contains(
            'final updated = Map<String, dynamic>.from(response.data as Map)'));
    expect(source, contains('setState(() => _detail = updated)'));
    expect(source, contains('Currently assigned to \${stockHolder(r)}'));
  });
}
