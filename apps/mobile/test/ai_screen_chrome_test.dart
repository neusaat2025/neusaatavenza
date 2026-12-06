// The four AI screens, as screens.
//
// Reported from a device: the "Use this note" button on the voice-note screen
// sat underneath the Android navigation bar and could not be tapped. None of
// these four screens used SafeArea, and a Scaffold insets its FAB and its
// bottom bar but *not* a Column in `body` — so any action row at the physical
// bottom of the screen is unreachable on a gesture-nav device.
//
// They also each used a bare `AppBar` with a one-word title, while the app has
// a documented single app-bar contract that exactly one screen was using.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String read(String path) => File(path).readAsStringSync();

const aiScreens = {
  'voice note': 'lib/features/ai/voice_notes/voice_note_screen.dart',
  'meeting recorder': 'lib/features/ai/meeting_recorder/meeting_recorder_screen.dart',
  'past meetings': 'lib/features/ai/meeting_recorder/meeting_list_screen.dart',
  'meeting detail': 'lib/features/ai/meeting_recorder/meeting_detail_screen.dart',
};

void main() {
  _dailyBriefIsAScreen();

  group('nothing is stranded under the system navigation bar', () {
    test('every screen with a bottom action row insets it', () {
      // Only the two with an action row at the bottom edge need this; the other
      // two scroll and end above it. Checked by looking for the row rather than
      // demanding SafeArea everywhere, so the test says something true.
      for (final path in const [
        'lib/features/ai/voice_notes/voice_note_screen.dart',
        'lib/features/ai/meeting_recorder/meeting_recorder_screen.dart',
      ]) {
        expect(read(path), contains('SafeArea'), reason: path);
      }
    });

    test('the inset is bottom-only, so it does not double the app bar', () {
      // `SafeArea` defaults to insetting the top too, which under an app bar
      // adds a second status-bar gap.
      for (final path in const [
        'lib/features/ai/voice_notes/voice_note_screen.dart',
        'lib/features/ai/meeting_recorder/meeting_recorder_screen.dart',
      ]) {
        expect(read(path), contains('top: false'), reason: path);
      }
    });
  });

  group('the AI screens use the app-bar contract', () {
    test('none falls back to a bare Material AppBar', () {
      // `PrAppBar` is documented as the application's single app-bar contract —
      // one height, one elevation, one spacing — and these four looked like a
      // different app from the modules beside them.
      for (final entry in aiScreens.entries) {
        expect(read(entry.value), contains('PrAppBar'), reason: entry.key);
        expect(
          read(entry.value),
          isNot(contains('appBar: AppBar(')),
          reason: '${entry.key} still uses a bare AppBar',
        );
      }
    });

    test('each carries a subtitle rather than a bare noun', () {
      // The contract's subtitle is where a screen says what it is: a count, a
      // sync time, or in this case that nothing leaves the device.
      for (final entry in aiScreens.entries) {
        expect(read(entry.value), contains('subtitle:'), reason: entry.key);
      }
    });
  });

  group('past meetings does not list its own failures', () {
    final list = read('lib/features/ai/meeting_recorder/meeting_list_screen.dart');

    test('shows a one-liner only when there is one', () {
      // The placeholder for an unsummarised meeting is the literal string
      // "Summary unavailable.", and it was rendered as the subtitle of every
      // such row — so the list read as a column of failures.
      expect(list, contains('if (m.summary.isSummarised) m.summary.oneLiner'));
    });

    test('does not reserve a third line for text that is absent', () {
      expect(list, contains('isThreeLine: m.summary.isSummarised'));
    });

    test('promises only what it controls', () {
      // Summarising depends on a model being installed and working. An empty
      // state that guarantees it is the first thing a rep finds untrue.
      expect(list, isNot(contains('AI will summarize it for you')));
      expect(list, contains('stay on this device'));
    });
  });
}

// The daily brief, as a destination.
//
// It had no screen. The AI hub offered a tile called "Daily brief · Review
// today's priorities" whose handler was `context.go('/dashboard')` — it dropped
// a rep on the dashboard and left them to find a card among everything else.
void _dailyBriefIsAScreen() {
  const screen = 'lib/features/ai/daily_brief/daily_brief_screen.dart';

  group('the daily brief has somewhere to go', () {
    test('the route is registered', () {
      final router = read('lib/core/router/app_router.dart');

      expect(router, contains('aiDailyBrief'));
      expect(router, contains('DailyBriefScreen()'));
    });

    test('the hub tile opens it instead of the dashboard', () {
      final hub = read('lib/features/ai/ai_hub_screen.dart');

      expect(hub, contains('AppRoutes.aiDailyBrief'));
      expect(hub, isNot(contains("onTap: () => context.go('/dashboard')")));
    });
  });

  group('the brief screen works without a model', () {
    final source = read(screen);

    test('priorities come from the device, not the model', () {
      // The design decision that matters: the half which always works carries
      // the screen, and the generated brief is commentary above it. A screen
      // that renders only a generated paragraph is worth nothing on the days
      // the model does not run, which on this hardware is many of them.
      expect(source, contains('agentResponsibilitiesProvider'));
    });

    test('a missing brief is not an empty screen', () {
      expect(source, contains('_NoBriefYet'));
      expect(source, contains('Your priorities are below either way'));
    });

    test('priorities are tappable when they lead somewhere', () {
      // Telling a rep they have ten pending DCRs and then making them find the
      // DCR screen is half a job.
      expect(source, contains('onTap: route == null ? null : () => context.go(route)'));
    });

    test('it says which half came from the model', () {
      // One section may be model-written and the other never is; a rep should
      // be able to tell which one to double-check.
      expect(source, contains('From your own records on this device.'));
    });

    test('it waits for model state rather than guessing', () {
      expect(source, contains('await ref.read(modelManagerProvider.future)'));
    });

    test('its bottom content clears the navigation bar', () {
      expect(source, contains('top: false'));
    });
  });
}
