import 'dart:math' as math;

import 'package:flutter/widgets.dart';

/// Bottom inset a bottom sheet's content must clear.
///
/// Every sheet in the app padded its bottom with `viewInsets.bottom` alone.
/// That is the *keyboard* inset — zero whenever the keyboard is closed — while
/// the system navigation bar (3-button Back/Home/Recents, or the gesture
/// handle) lives in `viewPadding.bottom`. And `showModalBottomSheet(
/// useSafeArea: true)` only insets the top/left/right; the bottom edge is
/// deliberately left to the sheet's content. Net effect: on 3-button devices
/// the primary Save/Add button sat behind the navigation bar until the
/// keyboard happened to be open.
///
/// `max` rather than a sum: when the keyboard is open it covers the navigation
/// bar, so the keyboard inset alone is the correct clearance; when it is
/// closed the navigation bar inset applies. `viewPadding` is used instead of
/// `padding` because SafeArea consumes `padding` but never `viewPadding`, so
/// this stays correct however the sheet is wrapped.
///
/// REQUIRES the sheet to be on the **root** navigator.
///
/// This returned 0 on phones for a long time, silently. `showModalBottomSheet`
/// defaults to `useRootNavigator: false`, which puts the sheet in the *shell's*
/// Navigator — and that Navigator lives inside AppShell's Scaffold body.
/// Flutter's Scaffold strips `viewInsets.bottom` from the MediaQuery it hands
/// its body whenever it resizes, and strips `padding.bottom` as well whenever a
/// `bottomNavigationBar` is present. AppShell has one, on compact only. So on a
/// phone both inputs to the `max` below were zero and every sheet padded by
/// nothing, while tablets were fine because `showDialog` defaults to
/// `useRootNavigator: true` and sits outside the shell entirely.
///
/// Every `showModalBottomSheet` call in the app therefore passes
/// `useRootNavigator: true`, which `test/keyboard_inset_test.dart` enforces.
double sheetBottomInset(BuildContext context) {
  final media = MediaQuery.of(context);
  return math.max(media.viewInsets.bottom, media.viewPadding.bottom);
}
