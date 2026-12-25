// A stop action blocks the screen while it runs.
//
// Arrive, check-in and complete are each a round trip of several seconds. The
// only feedback was a spinner inside the button that was tapped, so the rest of
// the day stayed live: a rep seeing no response taps again, or starts a
// different stop mid-request. The reason dialog made it worse — submitting it
// dismissed the dialog and then sat on the previous screen with no indication
// anything was happening at all, because the retry ran with nothing on screen
// to own it.
//
// A modal barrier is the honest state. Until the server answers, nothing else
// in the day can safely be started.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  // Normalised: the working tree is Windows, so multi-line assertions below
  // would otherwise be matching against `\r\n`.
  final section = File('lib/features/live/my_day_route_section.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');
  final code = section
      .split('\n')
      .where((l) =>
          !l.trimLeft().startsWith('//') && !l.trimLeft().startsWith('///'))
      .join('\n');
  final run = code.substring(code.indexOf('Future<void> _run(FieldDayStopModel'));
  final body = run.substring(0, run.indexOf('bool _needsReason'));

  group('the barrier is raised', () {
    test('every stop action puts one up', () {
      expect(body, contains('_BlockingProgress'));
      // The raise itself, not just the declaration: a barrier behind a disabled
      // guard still leaves every identifier in this file present.
      expect(body, contains('barrierUp = true;\n      unawaited(showDialog'));
    });

    test('it cannot be dismissed by tapping outside', () {
      // The request runs either way; letting the rep out only hides it.
      expect(body, contains('barrierDismissible: false'));
    });

    test('back does not dismiss it either', () {
      expect(code, contains('canPop: false'));
    });

    test('it names the step being waited on', () {
      // "Working…" tells the rep nothing about what is in flight.
      expect(code, contains("'arrive' => 'Recording arrival…'"));
      expect(code, contains("'check-in' => 'Checking in…'"));
      expect(code, contains("'complete' => 'Completing stop…'"));
    });

    test('it is raised from the root navigator, not the row', () {
      // The stop list rebuilds while the request runs; a dialog holding a dead
      // row's inherited widgets trips `_dependents.isEmpty`.
      expect(body, contains('rootNavigatorKey.currentState'));
      expect(body, contains('useRootNavigator: true'));
    });
  });

  group('the barrier always comes down', () {
    test('it is closed in finally, so no error path can strand it', () {
      final tail = body.substring(body.indexOf('} finally {'));
      expect(tail, contains('if (barrierUp) navigator?.pop();'));
    });

    test('it is released before the reason dialog is shown', () {
      // Otherwise the retry raises a second barrier, and this frame's `finally`
      // pops after the retry has already cleaned up — closing a real route.
      final branch = body.substring(body.indexOf('if (_needsReason(error, failure)'));
      final ask = branch.indexOf('_askReason');
      expect(ask, greaterThan(0));
      expect(branch.substring(0, ask), contains('barrierUp = false;'));
    });

    test('the retry after a reason gets its own barrier', () {
      // This is the reported symptom: submit the reason, then 3-5 seconds of
      // nothing. The retry is a fresh `_run`, so it raises one on the way in.
      final branch = body.substring(body.indexOf('if (_needsReason(error, failure)'));
      expect(branch, contains('return _run(stop, action, reason: given, prepared: draft);'));
    });
  });
}
