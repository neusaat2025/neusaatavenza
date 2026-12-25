// An account under review can reach the appeal, and nothing else.
//
// The lock was advisory: a banner sat above a fully working app. A rep whose
// submissions the server was already rejecting could still walk a route, log
// visits and file expenses, discovering the refusal one request at a time.
// Making the appeal the only reachable screen states the situation once.
//
// The decision about *whether* an account is locked is untouched — this is
// enforcement of `accountIntegrityStatusProvider`, not a change to it.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  final router = File('lib/core/router/app_router.dart').readAsStringSync();
  final shell = File('lib/shared/widgets/app_shell.dart').readAsStringSync();

  group('routing while locked', () {
    test('every other route redirects to the appeal', () {
      expect(router, contains('if (isAuthed && locked) {'));
      expect(router, contains('return AppRoutes.appeal;'));
    });

    test('it reads the existing lock state rather than a new one', () {
      expect(router, contains('accountIntegrityStatusProvider'));
      // `valueOrNull`, not `value`: on an `AsyncError` Riverpod's `.value`
      // getter rethrows, and an exception raised inside `redirect` takes down
      // navigation for the whole app rather than for one screen.
      // `isRestricted` covers a lock and a compliance restriction alike. The
      // patterns allow for the formatter's line breaks.
      expect(router, matches(RegExp(r'\.valueOrNull\?\.isRestricted\s*\?\?\s*false')));
      expect(router, isNot(matches(RegExp(r'\.value\?\.is(Locked|Restricted)'))));
    });

    test('the appeal itself stays reachable', () {
      // Redirecting the appeal to the appeal would be a loop.
      expect(router, matches(RegExp(r'AppRoutes\.appeal,\s*AppRoutes\.settings,\s*AppRoutes\.profile')));
    });

    test('settings and profile stay reachable, so nobody is trapped', () {
      // Logging out lives behind these; a rep must be able to leave the app.
      expect(router, contains('AppRoutes.settings'));
      expect(router, contains('AppRoutes.profile'));
    });

    test('the lock is checked only once authenticated', () {
      // An unauthenticated user has no account to be locked, and the login
      // redirect above must keep priority.
      final fn = router.substring(router.indexOf('final locked ='));
      expect(fn.substring(0, 400), contains('if (isAuthed && locked)'));
    });
  });

  group('navigation chrome while locked', () {
    test('no modules are listed', () {
      expect(shell, contains('if (locked) visible = const [];'));
    });

    test('the drawer is not built', () {
      expect(shell, matches(RegExp(r'drawer:\s*locked\s*\?\s*null\s*:')));
    });

    test('the bottom bar is not built', () {
      // An empty bar is worse than none.
      expect(shell, contains('compact && !locked'));
    });
  });

  group('the status bar is respected', () {
    test('the shell claims the top inset when it draws no bar of its own', () {
      // `PrAppBar` renders only for a matched module, so screens without one —
      // the appeal among them — had nothing consuming the inset and their first
      // widget sat under the Android clock.
      expect(shell, contains('top: module == null'));
    });

    test('the bottom inset is left to the bars that own it', () {
      // The navigation bar and ActionBar handle their own; taking it here would
      // pad twice.
      expect(shell, contains('bottom: false'));
    });
  });
}
