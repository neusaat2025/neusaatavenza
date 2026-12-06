// A bottom sheet must sit on the root navigator, or its keyboard padding is
// silently zero.
//
// The symptom was that the keyboard fix "only worked on tablets". It did, and
// for a reason no source scan can see:
//
//   * `showDialog` — what tablets get from `showAdaptiveSheet` — defaults to
//     `useRootNavigator: true`, so the dialog mounts in the root Overlay,
//     outside AppShell.
//   * `showModalBottomSheet` — what phones get — defaults to **false**, so the
//     sheet mounts in the *shell's* Navigator, and that Navigator lives inside
//     AppShell's Scaffold body.
//
// Flutter's Scaffold hands its body a MediaQuery with `viewInsets.bottom`
// removed whenever it resizes, and with `padding.bottom` removed whenever a
// `bottomNavigationBar` is present — AppShell has one, on compact only. Both
// inputs to `sheetBottomInset` were therefore zero on a phone: every sheet in
// the app padded by nothing and the keyboard covered the fields, while the 47
// files that carefully call `sheetBottomInset` looked entirely correct.
//
// The first two tests render the arrangement and measure. The rest pin the flag
// across the codebase, because one missing `useRootNavigator: true` brings the
// bug back on one screen with no other visible symptom.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/shared/sheet_insets.dart';

/// Source with `//` comments blanked out, so a rule that scans for a call is not
/// tripped by prose describing it — `shared/sheet_insets.dart` explains this
/// very defect in its own doc comment, and named the call while doing so.
///
/// Blanks rather than removes, so reported line numbers stay correct.
String _stripComments(String source) {
  return source.split('\n').map((line) {
    final at = line.indexOf('//');
    if (at < 0) return line;
    return line.substring(0, at) + ' ' * (line.length - at);
  }).join('\n');
}

/// The body of one class, by brace matching from the end of its declaration.
///
/// Scanning a whole file is not good enough: `notices_screen.dart` declares a
/// read-only `_NoticeDetailSheet` and also holds the screen's own search field,
/// so a file-level check blames that sheet for a `TextField` nowhere near it.
String _classBody(String source, int declarationEnd) {
  final open = source.indexOf('{', declarationEnd);
  if (open < 0) return '';
  var depth = 0;
  for (var i = open; i < source.length; i++) {
    if (source[i] == '{') depth++;
    if (source[i] == '}') {
      depth--;
      if (depth == 0) return source.substring(open, i);
    }
  }
  return source.substring(open);
}

Iterable<File> _dartFiles() sync* {
  for (final entity in Directory('lib').listSync(recursive: true)) {
    if (entity is File && entity.path.endsWith('.dart')) yield entity;
  }
}

void main() {
  const screenHeight = 800.0;
  const keyboard = 320.0;
  const navigationBar = 48.0;

  /// Opens a sheet the way the app does — from a screen nested inside a shell
  /// Scaffold carrying a bottom navigation bar, as AppShell does on compact —
  /// and reports the bottom inset the sheet's content would apply.
  Future<double?> insetInsideSheet(
    WidgetTester tester, {
    required bool useRootNavigator,
  }) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(360, screenHeight);
    tester.view.viewInsets = const FakeViewPadding(bottom: keyboard);
    tester.view.viewPadding = const FakeViewPadding(bottom: navigationBar);
    tester.view.padding = const FakeViewPadding(bottom: navigationBar);
    addTearDown(tester.view.reset);

    double? seen;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          // AppShell: a Scaffold whose body holds the routed screen, with a
          // bottom navigation bar because this is the compact layout.
          bottomNavigationBar: const SizedBox(height: 80),
          body: Navigator(
            onGenerateRoute: (_) => MaterialPageRoute<void>(
              builder: (_) => Scaffold(
                resizeToAvoidBottomInset: false,
                body: Builder(
                  builder: (context) => Center(
                    child: ElevatedButton(
                      onPressed: () => showModalBottomSheet<void>(
                        context: context,
                        useRootNavigator: useRootNavigator,
                        isScrollControlled: true,
                        useSafeArea: true,
                        builder: (sheetContext) {
                          seen = sheetBottomInset(sheetContext);
                          return const SizedBox(height: 200);
                        },
                      ),
                      child: const Text('open'),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    return seen;
  }

  testWidgets('a sheet on the shell navigator cannot see the keyboard at all', (tester) async {
    // Documents the defect rather than the desired behaviour: this is what every
    // sheet in the app did on a phone. Keeping it asserted means the reasoning
    // in shared/sheet_insets.dart is checked against Flutter, not just believed.
    expect(
      await insetInsideSheet(tester, useRootNavigator: false),
      0.0,
      reason: 'If this is no longer 0, Flutter changed how Scaffold treats its '
          "body's MediaQuery and the note in shared/sheet_insets.dart needs "
          'revisiting.',
    );
  });

  testWidgets('a sheet on the root navigator clears the keyboard', (tester) async {
    expect(
      await insetInsideSheet(tester, useRootNavigator: true),
      keyboard,
      reason: 'A sheet outside AppShell sees the real view insets, so its '
          'content can pad above the keyboard.',
    );
  });

  test('every modal sheet is opened on the root navigator', () {
    final offenders = <String>[];
    final call = RegExp(r'showModalBottomSheet(?:<.*?>)?\s*\(', dotAll: true);

    for (final file in _dartFiles()) {
      final source = _stripComments(file.readAsStringSync());

      for (final match in call.allMatches(source)) {
        // Walk the argument list by paren matching. Starting from the match end
        // matters: `showModalBottomSheet<({String id, String name})>(` has a
        // paren inside the type argument, and searching for the first '(' after
        // the match start finds that one instead.
        var depth = 0;
        var i = match.end - 1;
        for (; i < source.length; i++) {
          if (source[i] == '(') depth++;
          if (source[i] == ')') {
            depth--;
            if (depth == 0) break;
          }
        }
        final args = source.substring(match.end - 1, i);
        if (!args.contains('useRootNavigator: true')) {
          final line = '\n'.allMatches(source.substring(0, match.start)).length + 1;
          offenders.add('${file.path.replaceAll(r'\', '/')}:$line');
        }
      }
    }

    expect(offenders, isEmpty,
        reason: 'A sheet left on the shell navigator mounts inside AppShell\'s '
            'Scaffold body, where Flutter has already stripped viewInsets.bottom '
            'and padding.bottom — so sheetBottomInset returns 0 and the keyboard '
            'covers the sheet:\n${offenders.join('\n')}');
  });

  test('every sheet widget that takes input pads for the keyboard', () {
    // Widens the older scan, which only looked at files named `*_sheet.dart`.
    // 31 of the app's 55 sheet widgets are declared inside a screen file
    // instead — `_TerritoryFormSheet`, `_GrnSheet`, `AddChemistSheet` and the
    // rest — so their correctness was never actually being checked.
    final declaration =
        RegExp(r'class (\w*Sheet\w*) extends (?:Consumer)?(?:Stateful|Stateless)Widget');
    final offenders = <String>[];

    for (final file in _dartFiles()) {
      final source = _stripComments(file.readAsStringSync());
      for (final match in declaration.allMatches(source)) {
        final name = match.group(1)!;

        // A StatefulWidget sheet keeps its fields in the State class, not in
        // the widget: `AddDoctorSheet` declares little more than a constructor,
        // while `_AddDoctorSheetState extends ConsumerState<AddDoctorSheet>`
        // holds every TextField. Checking the widget alone made this rule
        // vacuous for most of the app's sheets — verified by deleting a
        // `sheetBottomInset` call and watching it still pass — so both halves
        // are searched.
        final buffer = StringBuffer(_classBody(source, match.end));
        for (final state
            in RegExp('class (?:_)?\\w+ extends [^{]*State<$name>').allMatches(source)) {
          buffer.write(_classBody(source, state.end));
        }
        final body = buffer.toString();

        if (!body.contains('TextField') && !body.contains('TextFormField')) continue;
        if (body.contains('sheetBottomInset(')) continue;
        offenders.add('${file.path.replaceAll(r'\', '/')}  ($name)');
      }
    }

    expect(offenders, isEmpty,
        reason: 'These declare a sheet and take text input but never pad for the '
            'keyboard or the navigation bar:\n${offenders.join('\n')}');
  });
}
