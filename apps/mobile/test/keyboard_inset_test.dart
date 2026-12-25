// A focused field must not sit behind the keyboard, or above a blank band.
//
// Reported from the field on the RCPA new-entry sheet: tapping the doctor
// search left the keyboard covering the screen. The same fix already existed on
// `visits_list_screen`, so this is the class of bug rather than one instance —
// and the audit found seven screens carrying it.
//
// Two distinct rules, and applying the wrong one makes things worse:
//
//   1. A Scaffold **nested inside AppShell** must set
//      `resizeToAvoidBottomInset: false`. The shell already resizes, so a
//      second resize subtracts the keyboard height twice and leaves a blank
//      band exactly that tall between the content and the keyboard.
//
//   2. A Scaffold that is **not** nested must leave the default alone. Setting
//      false there means nothing resizes at all and the keyboard genuinely
//      covers the content — the bug this is meant to fix.
//
// So the flag cannot simply be applied everywhere; it has to follow the
// router's nesting, which is what this checks.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// The slice of the router between `ShellRoute(` and its matching close paren.
String _shellBlock() {
  final router = File('lib/core/router/app_router.dart').readAsStringSync();
  final start = router.indexOf('ShellRoute(');
  // Plain throws, not `expect`: this runs while the file is being loaded,
  // before any test body exists, and the matcher library refuses to run there.
  if (start < 0) throw StateError('no ShellRoute in the router');

  var depth = 0;
  for (var i = start; i < router.length; i++) {
    if (router[i] == '(') depth++;
    if (router[i] == ')') {
      depth--;
      if (depth == 0) return router.substring(start, i);
    }
  }
  throw StateError('the ShellRoute block is unbalanced');
}

/// Screens that own a Scaffold and take text input.
Iterable<File> _screensWithInput() sync* {
  for (final entity in Directory('lib/features').listSync(recursive: true)) {
    if (entity is! File || !entity.path.endsWith('_screen.dart')) continue;
    final source = entity.readAsStringSync();
    if (!source.contains('return Scaffold(')) continue;
    // A screen with no field of its own cannot show a keyboard.
    final takesInput = source.contains('TextField') ||
        source.contains('TextFormField') ||
        source.contains('PrSearchField');
    if (takesInput) yield entity;
  }
}

/// The widget class a screen file declares, so it can be matched against the
/// router's `builder:` entries.
String _classOf(File file) {
  final match = RegExp(r'class (\w+Screen) extends').firstMatch(file.readAsStringSync());
  return match?.group(1) ?? '';
}

/// Every screen that renders underneath AppShell's Scaffold.
///
/// Router entries alone are not the answer. A screen reached by
/// `Navigator.of(context).push` from a shell-nested screen resolves to the
/// *shell's* navigator, so it renders inside the shell body too and needs the
/// same opt-out — `CourseDetailScreen` is exactly that case. So this starts from
/// what the ShellRoute names and follows pushes outward until it stops finding
/// anything new.
Set<String> _shellNested(List<File> screens) {
  final shell = _shellBlock();
  // Seed with every class the ShellRoute builds, not only `*Screen` ones: a
  // workspace such as `ExpensesWorkspace` is a route that hosts screens.
  final nested = {
    for (final m in RegExp(r'\b([A-Z]\w+)\(').allMatches(shell)) m.group(1)!,
  };

  // Pushes from any file under lib/, not just the screens being checked: a
  // shell-nested screen with no field of its own can still push one that has.
  final pushes = <String, Set<String>>{}; // pusher -> pushed
  for (final entity in Directory('lib').listSync(recursive: true)) {
    if (entity is! File || !entity.path.endsWith('.dart')) continue;
    final source = entity.readAsStringSync();
    final from = RegExp(r'class (\w+) extends').firstMatch(source)?.group(1);
    if (from == null) continue;
    // Both pushes (`=> XScreen(`) and embedding (a workspace's tab body
    // constructing `XScreen(`) render inside the pusher's navigator.
    for (final m in RegExp(r'\b(\w+Screen)\(').allMatches(source)) {
      if (m.group(1) == from) continue;
      (pushes[from] ??= <String>{}).add(m.group(1)!);
    }
  }

  // A file's pushes belong to whatever screen the file *is*, and also to the
  // screen it belongs to when the push sits in a helper class in the same file.
  for (var changed = true; changed;) {
    changed = false;
    for (final entry in pushes.entries) {
      if (!nested.contains(entry.key)) continue;
      for (final pushed in entry.value) {
        if (nested.add(pushed)) changed = true;
      }
    }
  }
  return nested;
}

/// Whether any other file under lib/ constructs [name].
bool _referencedElsewhere(String name, File own) {
  final use = RegExp('\\b$name\\(');
  for (final entity in Directory('lib').listSync(recursive: true)) {
    if (entity is! File || !entity.path.endsWith('.dart')) continue;
    if (entity.path.replaceAll(r'\', '/') == own.path.replaceAll(r'\', '/')) continue;
    if (use.hasMatch(entity.readAsStringSync())) return true;
  }
  return false;
}

void main() {
  final allScreens = _screensWithInput().toList();
  final nested = _shellNested(allScreens);

  test('the nesting check sees screens reached by a push, not just router entries', () {
    // Guards the check itself. If this stops holding, the two tests below are
    // silently checking a smaller set than they claim to.
    expect(nested, contains('CourseDetailScreen'),
        reason: 'CourseDetailScreen is pushed from the shell-nested e-learning '
            'screen, so the nesting check must reach it through that push');
    expect(nested, contains('ExpensesScreen'),
        reason: 'ExpensesScreen is a tab body of the shell route '
            'ExpensesWorkspace, so the nesting check must reach it through that');
  });

  test('every shell-nested screen that takes input opts out of the second resize', () {
    final offenders = <String>[];

    for (final file in allScreens) {
      final name = _classOf(file);
      if (name.isEmpty || !nested.contains(name)) continue; // not shell-nested
      if (!file.readAsStringSync().contains('resizeToAvoidBottomInset')) {
        offenders.add(file.path.replaceAll(r'\', '/'));
      }
    }

    expect(
      offenders,
      isEmpty,
      reason: 'These sit inside AppShell and take text input, so their Scaffold '
          'resizes on top of the shell\'s own resize — leaving a blank band the '
          'height of the keyboard. Add `resizeToAvoidBottomInset: false`:\n'
          '${offenders.join('\n')}',
    );
  });

  test('a screen outside the shell keeps the default, or the keyboard covers it', () {
    // The opposite mistake. Nothing above a root-level screen resizes for it,
    // so opting out means the keyboard genuinely sits over the content.
    final wrong = <String>[];

    for (final file in allScreens) {
      final name = _classOf(file);
      if (name.isEmpty || nested.contains(name)) continue; // shell-nested
      // A screen nothing constructs is not reachable, so neither rule applies.
      if (!_referencedElsewhere(name, file)) continue;
      final source = file.readAsStringSync();
      if (source.contains('resizeToAvoidBottomInset: false')) {
        wrong.add(file.path.replaceAll(r'\', '/'));
      }
    }

    expect(wrong, isEmpty,
        reason: 'These are not inside AppShell, so nothing else resizes for '
            'them. Opting out puts the keyboard over the content:\n'
            '${wrong.join('\n')}');
  });

  test('the screen from the field report is covered', () {
    // RCPA has no search field of its own — the doctor search lives in the form
    // sheet it presents — so a scan for search fields would miss it. Named
    // explicitly so the reported case cannot regress unnoticed.
    final rcpa = File('lib/features/rcpa/rcpa_screen.dart').readAsStringSync();
    expect(rcpa, contains('resizeToAvoidBottomInset: false'));
  });

  test('sheets clear the navigation bar as well as the keyboard', () {
    // A modal sheet is laid out against the screen, so it does not shrink when
    // the keyboard opens the way a Scaffold body does — its own bottom padding
    // is the only thing keeping a field above the keyboard. `sheetBottomInset`
    // is the keyboard or the navigation bar, whichever is taller, so the last
    // row clears both; `viewInsets.bottom` alone is zero with the keyboard shut
    // and leaves a save button behind the navigation bar.
    final offenders = <String>[];

    for (final entity in Directory('lib').listSync(recursive: true)) {
      if (entity is! File || !entity.path.endsWith('_sheet.dart')) continue;
      final source = entity.readAsStringSync();
      if (!source.contains('TextField') && !source.contains('TextFormField')) continue;
      if (!source.contains('sheetBottomInset(context)')) {
        offenders.add(entity.path.replaceAll(r'\', '/'));
      }
    }

    expect(offenders, isEmpty,
        reason: 'These sheets take text input but never pad for the keyboard or '
            'the navigation bar, so a field can sit behind either:\n'
            '${offenders.join('\n')}');
  });
}
