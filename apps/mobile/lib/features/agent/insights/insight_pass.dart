/// Running the rules unprompted and alerting on what matters.
///
/// Written as a plain function over an [InsightContext] and two seams rather
/// than a service that reaches for providers, because of a lesson already
/// recorded in this codebase: `daily_brief_workmanager.dart` documents a
/// background task that was removed for needing the Riverpod tree, having woken
/// every device daily to run an empty function.
///
/// So the pass takes what it needs as arguments. That makes it callable from a
/// widget today and from a background isolate later without rewriting it, and —
/// more usefully — testable without either.
///
/// **No model runs here.** Every finding is a tool result read from SQLite, and
/// the decision to interrupt is severity, budget and cooldown. A background
/// agent that could invent a reason to buzz someone's pocket is not one worth
/// shipping.
library;

import 'insight.dart';
import 'insight_alerts.dart';
import 'insight_engine.dart';

/// What a pass did, so a caller can log it or show it.
typedef PassResult = ({List<Insight> found, List<Insight> alerted});

/// Run the rules, then raise whatever has earned an interruption.
///
/// [readHistory] and [writeHistory] are seams rather than a store, for the same
/// reason as everything else here: the pass should not know whether history
/// lives in preferences, a table, or a test's map.
///
/// [notify] is called once per alert and may throw — a notification channel
/// that is blocked, a plugin unavailable in this isolate. That must not lose
/// the findings, so it is caught per alert and the history is only written for
/// alerts that actually went out.
Future<PassResult> runInsightPass({
  required InsightContext ctx,
  required List<InsightRule> rules,
  required Future<AlertHistory> Function() readHistory,
  required Future<void> Function(AlertHistory) writeHistory,
  required Future<void> Function(Insight) notify,
}) async {
  final found = await runInsightRules(ctx, rules: rules);
  if (found.isEmpty) return (found: const <Insight>[], alerted: const <Insight>[]);

  final now = ctx.now;
  var history = pruneAlertHistory(await readHistory(), now);
  final candidates = alertsToRaise(found, history: history, now: now);

  final sent = <Insight>[];
  for (final insight in candidates) {
    try {
      await notify(insight);
      history = withAlertSent(history, insight.kind, now);
      sent.add(insight);
    } catch (_) {
      // A notification that could not be delivered is not recorded as sent, so
      // the same finding can try again on the next pass rather than being
      // silently consumed by the cooldown.
    }
  }

  if (sent.isNotEmpty) await writeHistory(history);
  return (found: found, alerted: sent);
}
