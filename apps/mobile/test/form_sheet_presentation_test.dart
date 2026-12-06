// Form sheets go through `showAdaptiveSheet`, not a hand-rolled
// `showModalBottomSheet`.
//
// Tester findings TC12 ("New event screen is not showing properly") and TC20
// ("add unit screen is not displayed properly") were the same defect, and it
// was in the *presentation*, not in either form.
//
// `showAdaptiveSheet` (lib/shared/widgets/adaptive_layout.dart) does two things
// the raw call sites did not:
//
//   * constrains the sheet to 92% of screen height, so a long form scrolls
//     inside the sheet instead of running past the top of the screen; and
//   * switches to a centred, width-capped dialog at >=600px, so a form does not
//     stretch edge to edge across a tablet — which this app very much targets
//     (`AdaptivePage(maxWidth: 1280)`, `ResponsiveGrid(maxColumns: 3)`).
//
// The tester reported the two screens they happened to open. Seven form sheets
// had the defect, including `ModuleFormSheet`, which is the generic form behind
// Chemists, Stockists and Farms. This test is what stops the next one drifting
// back — a bad sheet analyses clean and only looks wrong on a real tablet.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// A `showModalBottomSheet(...)` call whose builder returns a `*FormSheet`.
final _rawFormSheet = RegExp(
  r'showModalBottomSheet(<[^>]*>)?\(\s*'
  r'context:[^;]*?'
  r'builder:\s*\(\_?\)\s*=>\s*(?:const\s+)?(_?\w*FormSheet)\b',
  dotAll: true,
);

void main() {
  final lib = Directory('lib');

  test('no form sheet is opened with a raw showModalBottomSheet', () {
    final offenders = <String>[];

    for (final entity in lib.listSync(recursive: true)) {
      if (entity is! File || !entity.path.endsWith('.dart')) continue;
      final source = entity.readAsStringSync();
      if (!source.contains('showModalBottomSheet')) continue;

      for (final match in _rawFormSheet.allMatches(source)) {
        final path = entity.path.replaceAll(r'\', '/');
        // RCPA is deliberately a bottom sheet on phones and tablets. Its
        // tester requirement is drag-to-close consistency with field entry,
        // rather than the generic tablet-dialog presentation.
        if (path.endsWith('/features/rcpa/rcpa_screen.dart') && match.group(2) == 'RcpaFormSheet') continue;
        offenders.add('${match.group(2)} in $path');
      }
    }

    expect(
      offenders,
      isEmpty,
      reason: 'Use showAdaptiveSheet() so the sheet is height-constrained and '
          'becomes a dialog on tablets:\n  ${offenders.join('\n  ')}',
    );
  });

  test('the helper still provides the two things that matter', () {
    // If someone simplifies showAdaptiveSheet, the test above keeps passing
    // while the defect returns. Pin the behaviour it exists for.
    final helper = File('lib/shared/widgets/adaptive_layout.dart').readAsStringSync();
    final start = helper.indexOf('Future<T?> showAdaptiveSheet<T>');
    expect(start, isNot(-1), reason: 'showAdaptiveSheet has been renamed or removed');
    final body = helper.substring(start);

    expect(body, contains('isScrollControlled: true'));
    expect(body, contains('constraints:'),
        reason: 'the height cap is the fix for a form running off the top of the screen');
    expect(body, contains('showDialog'),
        reason: 'wide screens must get a dialog, not a full-bleed bottom sheet');
    expect(body, contains('>= 600'),
        reason: 'the tablet breakpoint is what TC12/TC20 turned on');
  });
}
