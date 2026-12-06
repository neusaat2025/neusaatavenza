// Inventory Hub supply-chain strip — tester finding TC19.
//
// "The contents inside the company, stockist, chemist… are not fully displayed.
// Not able to see clearly."
//
// The stage cell was a hard `SizedBox(width: 92)` holding a label ellipsised at
// `fontSize: 10` and a value at `fontSize: 9` on one line. "Stockist / Depot"
// and "Chemist / Pharmacy" do not fit that, and the sub-caption carries the only
// figure on the strip — "1,240 units" — so the truncation removed the number
// rather than decoration.
//
// The row was already horizontally scrollable, so the width cap bought nothing:
// it clipped text on a surface that could simply have been longer. That is the
// report's own rule — "do not hide information simply to make the screen fit".
//
// Asserted against the source because the failure is a layout constant: it
// analyses clean, renders without an overflow error, and is only wrong to a
// human looking at a phone.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final source =
      File('lib/features/inventory/inventory_screen.dart').readAsStringSync();

  /// The `_SupplyChainStep.build` body.
  String stepBody() {
    final start = source.indexOf('class _SupplyChainStep');
    expect(start, isNot(-1), reason: '_SupplyChainStep has been renamed or removed');
    return source.substring(start);
  }

  group('the stage cell can show its own contents', () {
    test('is not pinned to a fixed width', () {
      // A hard width on a scrollable row is pure truncation.
      expect(stepBody(), isNot(contains('SizedBox(\n      width: 92')));
      expect(stepBody(), contains('BoxConstraints'),
          reason: 'a min/max keeps the stages aligned without clipping them');
    });

    test('the value gets more than one line', () {
      // `maxLines: 1` on the sub-caption is what hid the figure.
      final body = stepBody();
      final subAt = body.indexOf('Text(sub');
      expect(subAt, isNot(-1));
      // Generous window: the widget carries explanatory comments between the
      // constructor and the property being asserted.
      // Clamped: the widget is the last thing in the file, so an unclamped
      // window runs off the end and throws a RangeError instead of failing.
      final window = body.substring(subAt, (subAt + 400).clamp(0, body.length));
      expect(window, contains('maxLines: 2'));
    });

    test('neither text hard-codes a font size', () {
      // 9px and 10px were below the design tokens and unreadable at arm's
      // length; the tokens also scale with the system text setting.
      final body = stepBody();
      expect(body, isNot(contains('fontSize: 9')));
      expect(body, isNot(contains('fontSize: 10')));
    });
  });

  group('the strip still scrolls', () {
    test('so five stages fit any phone without shrinking the text', () {
      // Removing the width cap only works because the row scrolls; if that
      // ever goes, the cells would be squeezed instead.
      expect(source, contains('scrollDirection: Axis.horizontal'));
    });
  });

  group('the caption below the strip', () {
    test('uses the token size too', () {
      // It was also pinned to 10px, for the same reason and with the same
      // effect on a large-text device.
      final caption = source.indexOf('products tracked');
      expect(caption, isNot(-1));
      expect(source.substring(caption, caption + 260), isNot(contains('fontSize: 10')));
    });
  });
}
