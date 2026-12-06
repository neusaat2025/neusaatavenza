/// What the agent notices for someone who reviews other people's work.
///
/// A short list, and deliberately so. Every tool this app has reads what is
/// cached on *this* device, and a manager's device caches their own visits,
/// their own samples, and the DCR queue waiting on them — not their team's
/// activity. Team-level monitoring ("who has not started today", "who is behind
/// plan") needs a team-scoped sync that does not exist yet.
///
/// Rather than invent those findings from data that is not there, this covers
/// what is genuinely known and leaves the rest for when the data arrives. A
/// rule that guesses at a rep's day is worse than no rule: a manager who acts
/// on it is acting on nothing.
library;

import 'insight.dart';
import 'rep_rules.dart';

/// Reports waiting on this manager.
///
/// The one thing a manager's device genuinely knows about other people's work,
/// because `sync_notifier` caches the pending DCR queue.
Future<Insight?> approvalsWaiting(InsightContext ctx) async {
  final result = await ctx.run('pending_approvals');
  if (result == null || result.rows.isEmpty) return null;

  final count = result.rows.length;
  // Weighted by age rather than volume. Twenty reports submitted this morning
  // is a busy day; one that has waited a fortnight is somebody's expense claim
  // sitting unpaid, and the tool's summary already says which this is.
  final stale = result.summary.contains('day');
  final severity = stale
      ? InsightSeverity.high
      : count >= 10
          ? InsightSeverity.high
          : InsightSeverity.normal;

  return Insight(
    kind: 'approvals.dcr',
    severity: severity,
    title: result.summary,
    detail: 'Clearing the oldest first keeps the team paid and the data current.',
    evidence: result.rows,
    route: '/manager/dcr-approval',
  );
}

/// Rules for someone who reviews.
///
/// Includes the rep rules that are still true of a manager's own device: their
/// unsent work is still unsent, and a manager who carries a territory still has
/// coverage to keep.
const List<InsightRule> managerRules = [
  syncStuck,
  approvalsWaiting,
  coverageSlipping,
  expensesPending,
];

/// Rules for admin and owner.
///
/// The same queue and the same sync, without the field-work rules — an owner
/// has no plan of their own to be behind on, and a card telling them so would
/// be noise on every screen they open.
///
/// Everything an owner actually wants here — territory movement, target pacing,
/// compliance exposure — is server-side aggregate data that this device does
/// not hold. It belongs in this file the day a tool can read it.
const List<InsightRule> executiveRules = [
  syncStuck,
  approvalsWaiting,
];
