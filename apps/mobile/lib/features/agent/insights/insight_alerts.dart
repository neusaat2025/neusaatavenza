/// Deciding what is allowed to interrupt someone.
///
/// Kept apart from the rules and from the engine because it answers a different
/// question. Ranking asks *what belongs at the top of a screen the rep chose to
/// open*; this asks *what is worth buzzing a pocket during a clinic visit*. The
/// second bar is much higher, and conflating them is how an assistant becomes
/// something people switch off.
///
/// Nothing here is a model decision. Whether to interrupt is deterministic and
/// auditable: severity, a per-day budget, and a cooldown. The model may one day
/// write the sentence; it may never choose to send it.
library;

import 'insight.dart';

/// The most a rep will be interrupted in a day.
///
/// Three. The service this replaces fired four at once from hardcoded strings,
/// which is how a notification channel gets muted in week one — and a muted
/// channel is worse than no channel, because the genuinely urgent one is now
/// silent too.
const int kDailyAlertBudget = 3;

/// How long before the same finding may interrupt again.
///
/// Long, on purpose. The findings are mostly conditions rather than events —
/// "coverage is behind" is true all week — so a short cooldown would turn one
/// standing fact into a daily alarm.
const Duration kAlertCooldown = Duration(hours: 20);

/// What has already been sent, so the same thing is not sent twice.
///
/// Deliberately small: a kind and when it last fired. Findings themselves are
/// **not** stored, because they are derived from data that changes — a rep who
/// logged the visit five minutes ago should not be shown a stored finding
/// saying they have not. Recomputing is cheap and always true.
typedef AlertHistory = Map<String, DateTime>;

/// Which findings have earned an interruption right now.
///
/// Returns them in severity order and never more than the remaining budget.
List<Insight> alertsToRaise(
  List<Insight> insights, {
  required AlertHistory history,
  required DateTime now,
}) {
  final sentToday = history.values.where((at) => _sameDay(at, now)).length;
  final remaining = kDailyAlertBudget - sentToday;
  if (remaining <= 0) return const [];

  final eligible = insights.where((insight) {
    if (!insight.severity.mayNotify) return false;
    final last = history[insight.kind];
    if (last == null) return true;
    return now.difference(last) >= kAlertCooldown;
  }).toList();

  // Severity order, so a budget of one spends it on the most urgent thing
  // rather than whichever rule happened to run first.
  eligible.sort((a, b) => a.severity.index.compareTo(b.severity.index));
  return eligible.take(remaining).toList();
}

/// Record that a finding was sent.
AlertHistory withAlertSent(AlertHistory history, String kind, DateTime at) =>
    {...history, kind: at};

/// Drop history that can no longer affect a decision.
///
/// Anything older than the cooldown is inert, and keeping it would let the
/// daily budget be consumed by yesterday's entries.
AlertHistory pruneAlertHistory(AlertHistory history, DateTime now) => {
      for (final entry in history.entries)
        if (now.difference(entry.value) < kAlertCooldown) entry.key: entry.value,
    };

bool _sameDay(DateTime a, DateTime b) =>
    a.year == b.year && a.month == b.month && a.day == b.day;

/// The text of an alert.
///
/// The title already carries the number — that is a requirement of every rule —
/// so the notification says exactly what the screen says. No second phrasing,
/// no summarising, nothing a model wrote: a rep who taps the notification must
/// find the sentence they were shown.
({String title, String body}) alertText(Insight insight) =>
    (title: insight.title, body: insight.detail);
