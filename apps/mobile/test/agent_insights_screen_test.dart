// The Insights screen, as a destination.
//
// It replaces a launcher: four tiles that opened other screens, with nothing on
// it that was an insight and no difference between a rep, a manager and an
// owner. These assertions are about the decisions that make it a screen rather
// than a menu.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String read(String path) => File(path).readAsStringSync();

const screen = 'lib/features/agent/insights/insights_screen.dart';

void main() {
  group('the route points at the new screen', () {
    test('/insights no longer opens the launcher', () {
      final router = read('lib/core/router/app_router.dart');

      expect(router, matches(RegExp(r'AppRoutes\.insights,\s*builder: \(_, __\) => const InsightsScreen\(\)')));
    });
  });

  group('the screen is built around findings', () {
    final source = read(screen);

    test('findings come first, before ask and capture', () {
      // The reason to open the screen. If capture or chat came first this
      // would be a launcher with a list stapled underneath.
      final needs = source.indexOf("title: 'Needs you'");
      final ask = source.indexOf("title: 'Ask'");
      final capture = source.indexOf("title: 'Capture'");

      expect(needs, greaterThan(0));
      expect(needs, lessThan(ask));
      expect(ask, lessThan(capture));
    });

    test('a quiet day is not dressed as a failure', () {
      // The commonest healthy outcome. An empty state that looks like an error
      // teaches a rep the feature is broken.
      expect(source, contains('Nothing needs you right now'));
      expect(source, contains('Icons.check_circle_outline'));
    });

    test('a read failure is not blamed on the AI', () {
      // Rules read the device's own database and use no model at all. Saying
      // "AI unavailable" here would send a rep to look in the wrong place.
      expect(source, contains('Your records could not be read on this device.'));
      expect(source, isNot(contains('AiUnavailable')));
    });

    test('severity is encoded in form, not only in words', () {
      // What needs attention should read before anything is actually read.
      expect(source, contains('_toneFor(insight.severity)'));
    });

    test('a finding shows the rows it came from', () {
      // The evidence is what lets a rep check the claim instead of taking it
      // on faith.
      expect(source, contains('_EvidenceRow'));
      expect(source, contains('insight.evidence.take(3)'));
    });

    test('a finding is tappable when it leads somewhere', () {
      expect(source, contains('onTap: route == null ? null : () => context.go(route)'));
    });
  });

  group('the suggested questions always work', () {
    final source = read(screen);

    test('they are questions the deterministic router answers', () {
      // Chosen from what Tier 0 serves with no model: a suggestion that needed
      // the model would fail for exactly the rep who has not installed one,
      // which is the rep most in need of a way in.
      final router = read('lib/features/agent/tools/intent_router.dart');

      for (final probe in const ['not visited', 'visits', 'samples']) {
        expect(source.toLowerCase(), contains(probe), reason: probe);
        expect(router, contains(probe.split(' ').first), reason: probe);
      }
    });

    test('the set differs by role', () {
      expect(source, contains('_repQuestions'));
      expect(source, contains('_managerQuestions'));
    });
  });

  group('capture is on the screen', () {
    final source = read(screen);

    test('both recorders are reachable in one tap', () {
      // A tile that opens a screen that opens a recorder is two taps too many
      // for a fifteen-second action.
      expect(source, contains("context.push('/ai/voice-note')"));
      expect(source, contains("context.push('/ai/meetings/new')"));
    });
  });

  group('chrome', () {
    final source = read(screen);

    test('uses the app-bar contract', () {
      expect(source, contains('PrAppBar'));
      expect(source, isNot(contains('appBar: AppBar(')));
    });

    test('clears the navigation bar', () {
      expect(source, contains('top: false'));
    });

    test('says where the findings came from', () {
      // The screen rests on the claim that none of this left the device.
      expect(source, contains('Prepared on this device'));
    });
  });
}
