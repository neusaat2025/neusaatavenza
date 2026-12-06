/// Running the rules and deciding what is worth showing.
///
/// The engine is deliberately dull: it runs every rule, drops the nulls, sorts
/// what is left, and caps the result. All the judgement lives in the rules,
/// where it can be read and tested one question at a time.
///
/// **No model is involved.** Every finding is a tool result — a count, a list,
/// a date — read from the device's own database. That is what makes it safe to
/// run this unprompted in the background: it cannot invent a reason to
/// interrupt someone.
library;

import 'insight.dart';

/// How many cards a screen shows before it stops being a list of priorities.
///
/// Five, because a rep scanning between calls reads the first two. A screen
/// that shows everything the rules found ranks nothing.
const int kInsightLimit = 5;

/// Run every rule for this role and return what matters, best first.
///
/// Rules run concurrently: they are independent SQLite reads and running them
/// in sequence would make a background pass six round trips deep for no reason.
/// One rule throwing costs that rule only — the pass still returns the rest,
/// because a screen with five of six findings is far better than none.
Future<List<Insight>> runInsightRules(
  InsightContext ctx, {
  required List<InsightRule> rules,
  int limit = kInsightLimit,
}) async {
  final results = await Future.wait(
    rules.map((rule) async {
      try {
        return await rule(ctx);
      } catch (_) {
        return null;
      }
    }),
  );

  final found = results.whereType<Insight>().toList();
  return rankInsights(found, limit: limit);
}

/// Order findings by how much they deserve the top of the screen.
///
/// Severity first, then rule order as a stable tie-break. Stability matters
/// more than it looks: a list that reshuffles between two passes with the same
/// underlying data reads as noise, and a rep stops trusting the order to mean
/// anything.
List<Insight> rankInsights(List<Insight> insights, {int limit = kInsightLimit}) {
  final ordered = [...insights];
  ordered.sort((a, b) {
    final bySeverity = a.severity.index.compareTo(b.severity.index);
    if (bySeverity != 0) return bySeverity;
    // Same severity: whichever can show its working goes first. A card with
    // named doctors under it is more useful than one with only a sentence.
    return b.evidence.length.compareTo(a.evidence.length);
  });
  return ordered.take(limit).toList();
}

/// The findings that have earned an interruption.
///
/// Separate from ranking on purpose. What is worth putting on a screen a rep
/// chose to open and what is worth buzzing their pocket are different
/// questions, and conflating them is how an assistant becomes something people
/// switch off.
List<Insight> notifiable(List<Insight> insights) =>
    insights.where((insight) => insight.severity.mayNotify).toList();
