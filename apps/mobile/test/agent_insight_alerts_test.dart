// What is allowed to interrupt someone.
//
// A different question from ranking. Ranking asks what belongs at the top of a
// screen the rep chose to open; this asks what is worth buzzing a pocket during
// a clinic visit. The second bar is much higher.
//
// The service this replaces sent four notifications at once, from hardcoded
// strings — "3 Tier A visits await" was a literal. That is how a channel gets
// muted in week one, and a muted channel is worse than none, because the
// genuinely urgent alert is now silent too.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight_alerts.dart';

final now = DateTime(2026, 9, 2, 14, 30);

Insight insight(String kind, InsightSeverity severity) =>
    Insight(kind: kind, severity: severity, title: '$kind title', detail: 'do the thing');

void main() {
  group('what earns an interruption', () {
    test('only the top two severities', () {
      final raised = alertsToRaise(
        [
          insight('a', InsightSeverity.critical),
          insight('b', InsightSeverity.normal),
          insight('c', InsightSeverity.low),
        ],
        history: const {},
        now: now,
      );

      expect(raised.map((i) => i.kind), ['a']);
    });

    test('the most urgent goes first when the budget is small', () {
      // A budget of one must be spent on the worst thing, not on whichever
      // rule happened to run first.
      final raised = alertsToRaise(
        [insight('high', InsightSeverity.high), insight('worst', InsightSeverity.critical)],
        history: {
          'x': now.subtract(const Duration(hours: 1)),
          'y': now.subtract(const Duration(hours: 2)),
        },
        now: now,
      );

      expect(raised.single.kind, 'worst');
    });

    test('nothing at all is a normal outcome', () {
      expect(alertsToRaise(const [], history: const {}, now: now), isEmpty);
    });
  });

  group('the daily budget', () {
    test('caps how often a rep is interrupted', () {
      final many = [
        for (var i = 0; i < 10; i++) insight('k$i', InsightSeverity.critical),
      ];

      expect(alertsToRaise(many, history: const {}, now: now).length, kDailyAlertBudget);
    });

    test('is spent down by what was already sent today', () {
      final history = {
        'sent1': now.subtract(const Duration(hours: 2)),
        'sent2': now.subtract(const Duration(hours: 3)),
      };
      final many = [for (var i = 0; i < 5; i++) insight('k$i', InsightSeverity.critical)];

      expect(alertsToRaise(many, history: history, now: now).length, 1);
    });

    test('is not spent by yesterday', () {
      final history = {
        'sent1': now.subtract(const Duration(days: 1, hours: 2)),
        'sent2': now.subtract(const Duration(days: 1, hours: 3)),
        'sent3': now.subtract(const Duration(days: 1, hours: 4)),
      };

      expect(
        alertsToRaise([insight('k', InsightSeverity.critical)], history: history, now: now),
        isNotEmpty,
      );
    });
  });

  group('the cooldown', () {
    test('stops a standing condition becoming a daily alarm', () {
      // "Coverage is behind" is true all week. Without a cooldown one fact
      // becomes an alarm every pass.
      final history = {'coverage.overdue': now.subtract(const Duration(hours: 2))};

      final raised = alertsToRaise(
        [insight('coverage.overdue', InsightSeverity.high)],
        history: history,
        now: now,
      );

      expect(raised, isEmpty);
    });

    test('lets it through once enough time has passed', () {
      final history = {'coverage.overdue': now.subtract(kAlertCooldown)};

      expect(
        alertsToRaise([insight('coverage.overdue', InsightSeverity.high)],
            history: history, now: now),
        isNotEmpty,
      );
    });

    test('is long enough that a condition is not re-sent within a working day', () {
      expect(kAlertCooldown.inHours, greaterThanOrEqualTo(12));
    });
  });

  group('history', () {
    test('records what was sent', () {
      final after = withAlertSent(const {}, 'sync.stuck', now);

      expect(after['sync.stuck'], now);
    });

    test('drops entries that can no longer affect a decision', () {
      // Keeping them would let today's budget be consumed by last week.
      final history = {
        'old': now.subtract(const Duration(days: 4)),
        'recent': now.subtract(const Duration(hours: 1)),
      };

      expect(pruneAlertHistory(history, now).keys, ['recent']);
    });
  });

  group('the text a rep sees', () {
    test('is the same sentence the screen shows', () {
      // Every rule's title carries the number. A notification that re-phrases
      // it means the rep taps through and cannot find what they were told.
      final source = insight('coverage.overdue', InsightSeverity.high);
      final text = alertText(source);

      expect(text.title, source.title);
      expect(text.body, source.detail);
    });
  });

  group('the fabricated service is gone', () {
    test('no notification body is a hardcoded claim about the rep', () {
      final alerts = File('lib/features/agent/insights/insight_alerts.dart').readAsStringSync();

      // The exact shape of what this replaces.
      expect(alerts, isNot(contains('Tier A visits await')));
      expect(alerts, isNot(contains('Your day plan is ready')));
    });
  });
}
