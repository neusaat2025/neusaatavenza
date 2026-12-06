// The five suggested questions, by role.
//
// Discovery, not decoration. The first field test fell into exactly the loop
// these prevent: a vague question, a vague answer, and the conclusion that the
// agent is useless.
//
// The rule that matters most: every starter must route deterministically. A
// suggestion that needs the model would fail for the rep who has not installed
// one — the person most in need of a way in.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/agent_starters.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/intent_router.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';

final registry = ToolRegistry(buildLocalTools());

void main() {
  group('every starter works without a model', () {
    test('each one matches a keyword rule', () {
      // The whole point. Tapping a suggestion must answer instantly, offline,
      // with no model installed.
      for (final role in const ['mr', 'manager', 'admin']) {
        for (final question in startersForRole(role)) {
          expect(
            routeIntent(question),
            isNotNull,
            reason: '$role: "$question" would fall through to the model',
          );
        }
      }
    });

    test('each one reaches a tool that exists', () {
      for (final role in const ['mr', 'manager', 'admin']) {
        for (final question in startersForRole(role)) {
          final routed = routeIntent(question)!;
          expect(registry.byName(routed.tool), isNotNull, reason: question);
        }
      }
    });
  });

  group('the set is shaped for the role', () {
    test('a manager is offered the team first, and approvals close behind', () {
      // This used to assert approvals came first, for a reason that has since
      // stopped being true: approvals were the only thing a manager's device
      // knew about anyone else's work. With `/team/status` wired, the first
      // question can be the one they actually open the app to ask.
      expect(kManagerStarters.first.toLowerCase(), contains('team'));
      expect(
        kManagerStarters.take(2).join(' ').toLowerCase(),
        contains('approval'),
        reason: 'approvals are still the thing blocked on them',
      );
    });

    test('a manager is asked about the team, not about themselves', () {
      // The old list was padded with "how many visits did I make this week" —
      // a question a manager who carries no territory gets zero for. Correct,
      // useless, and indistinguishable from a broken feature.
      final joined = kManagerStarters.join(' ').toLowerCase();
      expect(joined, isNot(contains('did i make')));
    });

    test('an admin is not offered questions their device cannot answer', () {
      // An admin has no plan and no samples. A suggestion that returns nothing
      // on the first tap reads as a broken feature, even though the answer is
      // correct.
      final joined = kExecutiveStarters.join(' ').toLowerCase();

      expect(joined, isNot(contains('my plan')));
      expect(joined, isNot(contains('samples left')));
    });

    test('a rep gets their own day', () {
      final joined = kRepStarters.join(' ').toLowerCase();

      expect(joined, contains('plan'));
      expect(joined, contains('samples'));
      expect(joined, contains('visits'));
    });

    test('each role gets five', () {
      // A sixth pushes the conversation off the first screen.
      for (final role in const ['mr', 'manager', 'admin', 'owner']) {
        expect(startersForRole(role).length, 5, reason: role);
      }
    });

    test('an unknown role still gets a usable set', () {
      expect(startersForRole('something_new'), isNotEmpty);
    });
  });

  group('they are offered where they help', () {
    final view = File('lib/features/agent/agent_chat_view.dart').readAsStringSync();

    test('only on an empty conversation', () {
      // Once a rep has asked something they know what this is for, and a
      // permanent row under a live chat competes with the answer above it.
      expect(view, contains('if (chat.turns.isEmpty && chat.pending == null) ...['));
      expect(view, contains('_Starters('));
    });

    test('one tap sends, rather than filling the box', () {
      expect(view, contains('_askStarter'));
      expect(view, contains('.ask(question)'));
    });

    test('the set follows the signed-in role', () {
      expect(view, contains('startersForRole('));
    });
  });
}
