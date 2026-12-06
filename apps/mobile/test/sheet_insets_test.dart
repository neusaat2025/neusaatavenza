// Every bottom sheet in the app padded its bottom with `viewInsets.bottom`
// alone — the keyboard inset, which is zero whenever the keyboard is closed.
// The system navigation bar (3-button Back/Home/Recents) lives in
// `viewPadding.bottom`, and `showModalBottomSheet(useSafeArea: true)` only
// insets the top/left/right edge of the sheet — the bottom is left entirely to
// the sheet's own content. Net effect: on a 3-button device, every sheet's
// primary action button sat behind the navigation bar until the keyboard
// happened to be open, which is exactly what the screenshots showed on the Add
// Doctor and Add Chemist sheets.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/shared/sheet_insets.dart';

void main() {
  Future<double> bottomInsetFor(WidgetTester tester, {double keyboard = 0, double navBar = 0}) async {
    late double result;
    await tester.pumpWidget(
      MediaQuery(
        data: MediaQueryData(
          viewInsets: EdgeInsets.only(bottom: keyboard),
          viewPadding: EdgeInsets.only(bottom: navBar),
        ),
        child: Builder(
          builder: (context) {
            result = sheetBottomInset(context);
            return const SizedBox.shrink();
          },
        ),
      ),
    );
    return result;
  }

  testWidgets('clears the 3-button navigation bar when the keyboard is closed', (tester) async {
    // This is the bug from the screenshots: keyboard closed, nav bar present.
    // The old code (viewInsets.bottom alone) returned 0 here.
    expect(await bottomInsetFor(tester, keyboard: 0, navBar: 48), 48);
  });

  testWidgets('clears the keyboard when it is open', (tester) async {
    expect(await bottomInsetFor(tester, keyboard: 300, navBar: 48), 300);
  });

  testWidgets('is zero on a gesture-navigation device with the keyboard closed', (tester) async {
    // Gesture nav reports a small viewPadding (the handle strip), not zero —
    // but a device with none at all must not get artificial padding.
    expect(await bottomInsetFor(tester, keyboard: 0, navBar: 0), 0);
  });

  testWidgets('takes the larger of the two rather than summing them', (tester) async {
    // The keyboard visually covers the nav bar, so once it is open the nav-bar
    // inset must not also be added — that would leave a redundant gap.
    expect(await bottomInsetFor(tester, keyboard: 300, navBar: 48), 300);
  });

  testWidgets('gesture-navigation handle strip is still respected', (tester) async {
    // Gesture nav typically reports ~16-24dp rather than 0.
    expect(await bottomInsetFor(tester, keyboard: 0, navBar: 20), 20);
  });
}
