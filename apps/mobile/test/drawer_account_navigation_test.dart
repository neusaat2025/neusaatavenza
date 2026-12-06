// Opening My Account from the side menu must close the menu and leave a way back.
//
// Reported from the field: tapping the account card in the drawer navigated
// correctly, but the drawer stayed open over the account screen, and once there
// was no menu button to reopen it either.
//
// Both came from one line. `onTap: () => context.go(AppRoutes.profile)`:
//
//   * It never popped, so the drawer stayed open — unlike every other entry in
//     that drawer, which all close first.
//   * `go` *replaces* the route rather than pushing, so there was no back stack
//     and `AppBar` drew no back arrow. `/profile` is not a module either, so
//     AppShell draws no menu button for it. No control at all.
//
// The card's label is the account name — "System Admin" for one tenant, someone
// else's name for another — which is why the report named it that way. Nothing
// here depends on the label.
//
// Source-level: the drawer needs auth, branding and permission providers to
// build, and a rendered test would be pinning that harness more than the rule.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String _read(String path) => File(path).readAsStringSync();

/// The body of one class, by brace matching from its declaration.
String _classBody(String source, String declaration) {
  final at = source.indexOf(declaration);
  expect(at, greaterThan(-1), reason: 'no $declaration in the file');
  final open = source.indexOf('{', at);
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

void main() {
  const shell = 'lib/shared/widgets/app_shell.dart';
  const profile = 'lib/features/profile/profile_screen.dart';

  group('the account card in the drawer', () {
    test('closes the drawer before navigating', () {
      final card = _classBody(_read(shell), 'class _GmailProfileCard');
      expect(
        card,
        contains('Navigator.pop(context)'),
        reason: 'Every other entry in this drawer closes it first; this one did '
            'not, so the menu stayed open over the account screen.',
      );
    });

    test('pushes rather than replacing, so there is a way back', () {
      final card = _classBody(_read(shell), 'class _GmailProfileCard');
      expect(card, contains('context.push(AppRoutes.profile)'));
      expect(
        card,
        isNot(contains('context.go(AppRoutes.profile)')),
        reason: '`go` leaves no back stack, so AppBar draws no back arrow — and '
            '/profile is not a module, so the shell draws no menu button '
            'either. That combination is the dead end.',
      );
    });

    test('matches how the header avatar already opened the same screen', () {
      // The avatar button pushed all along, which is why it never showed this
      // symptom. The two entry points now agree.
      final source = _read(shell);
      final avatar = _classBody(source, 'class _ProfileAvatarButton');
      expect(avatar, contains('context.push(AppRoutes.profile)'));
    });
  });

  group('every drawer entry closes the drawer', () {
    test('none navigates while leaving it open', () {
      // The rule the account card broke. `close(context, …)` and an explicit
      // `onOpen()` callback count — two entries dismiss that way rather than
      // through Navigator.
      final source = _read(shell);
      final lines = source.split('\n');
      final start = lines.indexWhere((l) => l.contains('class _GmailNavigationDrawer'));
      expect(start, greaterThan(-1));

      final offenders = <String>[];
      for (var i = start; i < lines.length; i++) {
        if (!RegExp(r'context\.(go|push)\(').hasMatch(lines[i])) continue;
        final window = lines.sublist(i - 3 < start ? start : i - 3, i + 1).join('\n');
        final dismisses = window.contains('Navigator.pop(context)') ||
            window.contains('close(context') ||
            window.contains('onOpen()');
        if (!dismisses) offenders.add('${i + 1}: ${lines[i].trim()}');
      }
      expect(offenders, isEmpty,
          reason: 'These navigate without dismissing the drawer:\n'
              '${offenders.join('\n')}');
    });
  });

  group('the account screen is never a dead end', () {
    test('falls back to the dashboard when there is nothing to pop', () {
      // It relies on the implied back arrow, which only exists for a pushed
      // route. A deep link, or anything that navigates with `go`, arrives with
      // an empty stack — and the shell draws no menu button for a non-module.
      final source = _read(profile);
      expect(source, contains('Navigator.of(context).canPop()'));
      expect(source, contains('context.go(AppRoutes.dashboard)'));
    });

    test('still shows the normal back arrow when it can pop', () {
      // `leading: null` lets AppBar imply the back arrow; hard-coding one would
      // lose the platform's own affordance and animation.
      expect(_read(profile), contains('? null'));
    });
  });
}
