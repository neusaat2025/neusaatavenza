// Running the rules unprompted.
//
// The pass takes seams rather than reaching for providers, because of a lesson
// already recorded in this codebase: `daily_brief_workmanager.dart` documents a
// background task removed for needing the Riverpod tree, having woken every
// device daily to run an empty function. A pass built the same way would be
// untestable and would repeat that.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight_alerts.dart';
import 'package:pharmarep_mobile/features/agent/insights/insight_pass.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';

final now = DateTime(2026, 9, 2, 14, 30);

InsightContext ctx({QueueCounts queue = (waiting: 0, stuck: 0)}) => InsightContext(
      registry: ToolRegistry(buildLocalTools()),
      role: 'mr',
      tools: ToolContext(
        tenantId: 't1',
        userId: 'u1',
        now: now,
        readModule: (_) async => const [],
        search: (_, __) async => const [],
        queueCounts: () async => queue,
      ),
    );

Future<Insight?> stuckRule(InsightContext c) async {
  final counts = await c.tools.queueCounts();
  if (counts.stuck == 0) return null;
  return Insight(
    kind: 'sync.stuck',
    severity: InsightSeverity.critical,
    title: '${counts.stuck} failed to send',
    detail: 'Retry them.',
  );
}

Future<Insight?> quietRule(InsightContext c) async => null;

void main() {
  group('a pass', () {
    test('finds nothing on a quiet day and raises nothing', () async {
      var notified = 0;
      final result = await runInsightPass(
        ctx: ctx(),
        rules: [quietRule],
        readHistory: () async => const {},
        writeHistory: (_) async {},
        notify: (_) async => notified += 1,
      );

      expect(result.found, isEmpty);
      expect(result.alerted, isEmpty);
      expect(notified, 0);
    });

    test('raises what crosses the bar', () async {
      final sent = <String>[];
      final result = await runInsightPass(
        ctx: ctx(queue: (waiting: 0, stuck: 2)),
        rules: [stuckRule],
        readHistory: () async => const {},
        writeHistory: (_) async {},
        notify: (insight) async => sent.add(insight.kind),
      );

      expect(result.found.single.kind, 'sync.stuck');
      expect(sent, ['sync.stuck']);
    });

    test('does not raise the same finding twice inside the cooldown', () async {
      final sent = <String>[];
      await runInsightPass(
        ctx: ctx(queue: (waiting: 0, stuck: 2)),
        rules: [stuckRule],
        readHistory: () async => {'sync.stuck': now.subtract(const Duration(hours: 1))},
        writeHistory: (_) async {},
        notify: (insight) async => sent.add(insight.kind),
      );

      expect(sent, isEmpty);
    });

    test('still returns the finding it did not alert on', () async {
      // The screen shows it either way. Silence about a standing condition is
      // a notification decision, not a reason to hide it.
      final result = await runInsightPass(
        ctx: ctx(queue: (waiting: 0, stuck: 2)),
        rules: [stuckRule],
        readHistory: () async => {'sync.stuck': now.subtract(const Duration(hours: 1))},
        writeHistory: (_) async {},
        notify: (_) async {},
      );

      expect(result.found, isNotEmpty);
      expect(result.alerted, isEmpty);
    });
  });

  group('a notification that could not be delivered', () {
    test('is not recorded as sent', () async {
      // Otherwise the cooldown silently consumes a finding that never reached
      // the rep, and it stays silent for twenty hours.
      AlertHistory? written;
      final result = await runInsightPass(
        ctx: ctx(queue: (waiting: 0, stuck: 2)),
        rules: [stuckRule],
        readHistory: () async => const {},
        writeHistory: (history) async => written = history,
        notify: (_) async => throw StateError('channel blocked'),
      );

      expect(result.alerted, isEmpty);
      expect(written, isNull, reason: 'nothing was sent, so nothing should be recorded');
    });

    test('does not lose the findings', () async {
      final result = await runInsightPass(
        ctx: ctx(queue: (waiting: 0, stuck: 2)),
        rules: [stuckRule],
        readHistory: () async => const {},
        writeHistory: (_) async {},
        notify: (_) async => throw StateError('channel blocked'),
      );

      expect(result.found, isNotEmpty);
    });
  });

  group('history is written only when something went out', () {
    test('a quiet pass writes nothing', () async {
      var writes = 0;
      await runInsightPass(
        ctx: ctx(),
        rules: [quietRule],
        readHistory: () async => const {},
        writeHistory: (_) async => writes += 1,
        notify: (_) async {},
      );

      expect(writes, 0);
    });

    test('a raised alert is recorded', () async {
      AlertHistory? written;
      await runInsightPass(
        ctx: ctx(queue: (waiting: 0, stuck: 1)),
        rules: [stuckRule],
        readHistory: () async => const {},
        writeHistory: (history) async => written = history,
        notify: (_) async {},
      );

      expect(written!['sync.stuck'], now);
    });
  });

  group('the pass stays isolate-ready', () {
    final source = File('lib/features/agent/insights/insight_pass.dart').readAsStringSync();

    test('it reaches for no providers', () {
      // The reason the previous background task had to be deleted. Keeping the
      // pass free of Riverpod is what lets it move to an isolate later without
      // being rewritten.
      expect(source, isNot(contains('riverpod')));
      expect(source, isNot(contains('ref.read')));
    });

    test('it runs no model', () {
      // A background agent that could invent a reason to buzz a pocket is not
      // one worth shipping.
      expect(source, isNot(contains('llama')));
      expect(source, isNot(contains('chatStream')));
    });
  });

  group('the fabricated notification service is gone', () {
    test('the file no longer exists', () {
      // It sent four notifications at once from hardcoded strings — "3 Tier A
      // visits await" was a literal, identical for every rep.
      expect(
        File('lib/features/notifications/smart_notifications_service.dart').existsSync(),
        isFalse,
      );
    });
  });
}
