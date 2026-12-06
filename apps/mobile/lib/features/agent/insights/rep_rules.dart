/// What the agent notices for a field rep.
///
/// Every rule here is a question the rep could have asked and mostly will not
/// think to. They run against the same seven tools the chat uses, so a finding
/// can always be checked by asking the same question directly and getting the
/// same number.
///
/// The rules are deliberately quiet. Each one returns null far more often than
/// it returns a card, and several are time-gated — telling someone at 08:40
/// that they have logged no visits is not an insight, it is the morning.
library;

import 'insight.dart';
import 'manager_rules.dart';

/// Doctors with no visit inside the coverage window.
///
/// The single most useful thing the device knows that a rep cannot see at a
/// glance, because it requires joining every doctor against every visit.
Future<Insight?> coverageSlipping(InsightContext ctx) async {
  final result = await ctx.run('coverage_gaps', const {'days': 30});
  if (result == null || result.rows.isEmpty) return null;

  // Scaled to how many, because "two doctors" and "thirty doctors" are not the
  // same message and should not arrive with the same weight.
  final count = result.rows.length;
  final severity = count >= 10
      ? InsightSeverity.high
      : count >= 4
          ? InsightSeverity.normal
          : InsightSeverity.low;

  return Insight(
    kind: 'coverage.overdue',
    severity: severity,
    title: '$count doctor${count == 1 ? '' : 's'} not seen in 30 days',
    detail: 'Plan them into this week while there is still time in the cycle.',
    evidence: result.rows,
    route: '/coverage',
  );
}

/// Nothing logged, well into the working day.
///
/// Time-gated on both ends. Before 11:00 an empty day is normal; after 20:00
/// the day is over and saying so helps nobody.
Future<Insight?> dayNotStarted(InsightContext ctx) async {
  final hour = ctx.now.hour;
  if (hour < 11 || hour >= 20) return null;

  final result = await ctx.run('visits_in_period', const {'days': 1});
  // A tool that could not read is not the same as a day with no visits, and
  // must not produce a card that says it is.
  if (result == null || result.rows.isNotEmpty) return null;

  return const Insight(
    kind: 'visits.none_today',
    severity: InsightSeverity.high,
    title: 'No visits logged yet today',
    detail: 'Log calls as you make them — a day reconstructed tonight loses the detail.',
    route: '/visits',
  );
}

/// Work that failed to send.
///
/// The most urgent thing on this list. Waiting work clears itself when signal
/// returns; stuck work sits there until someone looks, and the rep believes it
/// was submitted.
Future<Insight?> syncStuck(InsightContext ctx) async {
  final counts = await ctx.tools.queueCounts();
  if (counts.stuck == 0) return null;

  return Insight(
    kind: 'sync.stuck',
    severity: InsightSeverity.critical,
    title: '${counts.stuck} item${counts.stuck == 1 ? '' : 's'} failed to send',
    detail: 'These will not reach the office on their own. Open sync to retry them.',
    route: '/sync',
  );
}

/// A product on today's plan that there is no stock to hand over.
///
/// Only fires when both halves are known — a plan exists and stock is cached —
/// because "you have no samples" is unhelpful on a day with no calls planned.
Future<Insight?> outOfSamples(InsightContext ctx) async {
  final plan = await ctx.run('todays_plan');
  if (plan == null || plan.rows.isEmpty) return null;

  final stock = await ctx.run('sample_stock');
  if (stock == null || stock.rows.isEmpty) return null;

  final empty = stock.rows.where((row) => row.trailing == '0').toList();
  if (empty.isEmpty) return null;

  return Insight(
    kind: 'samples.empty',
    severity: InsightSeverity.normal,
    title: '${empty.length} sample line${empty.length == 1 ? '' : 's'} at zero',
    detail: 'Restock before your next call, or plan around what you are carrying.',
    evidence: empty,
    route: '/samples',
  );
}

/// A planned day that has not been touched.
///
/// Distinct from [dayNotStarted]: this one knows there was a plan, so it can
/// say how much of it is left rather than only that nothing has happened.
Future<Insight?> planUntouched(InsightContext ctx) async {
  final hour = ctx.now.hour;
  if (hour < 11 || hour >= 20) return null;

  final plan = await ctx.run('todays_plan');
  if (plan == null || plan.rows.isEmpty) return null;

  const doneStates = {'completed', 'done', 'visited'};
  final done = plan.rows
      .where((row) => doneStates.contains(row.trailing?.toLowerCase()))
      .length;
  if (done > 0) return null;

  return Insight(
    kind: 'plan.untouched',
    severity: InsightSeverity.high,
    title: 'None of today\'s ${plan.rows.length} planned stops are done',
    detail: 'Start with the nearest, or re-plan the day while there is time to.',
    evidence: plan.rows,
    route: '/daily-plan',
  );
}

/// Expenses sitting unclaimed.
///
/// Low severity on purpose. It is money the rep is owed, which matters, but it
/// is not time-critical and it should never outrank a doctor going unvisited.
Future<Insight?> expensesPending(InsightContext ctx) async {
  final result = await ctx.run('expense_summary', const {'days': 30});
  if (result == null || result.rows.isEmpty) return null;
  if (!result.summary.contains('pending')) return null;

  return Insight(
    kind: 'expenses.pending',
    severity: InsightSeverity.low,
    title: result.summary,
    detail: 'Approvals move faster when receipts are attached.',
    evidence: result.rows,
    route: '/expenses',
  );
}

/// The rep rule set, in no particular order — ranking happens later.
const List<InsightRule> repRules = [
  syncStuck,
  dayNotStarted,
  planUntouched,
  coverageSlipping,
  outOfSamples,
  expensesPending,
];

/// Rules for a role.
///
/// Lives here rather than in `manager_rules.dart` to avoid an import cycle:
/// the manager set reuses several rep rules, so the rep file cannot import it.
List<InsightRule> rulesForRole(String role) => switch (role.toLowerCase()) {
      'mr' || 'rep' => repRules,
      'manager' => managerRules,
      // super_admin, admin, owner — anyone whose day is not field work.
      _ => executiveRules,
    };
