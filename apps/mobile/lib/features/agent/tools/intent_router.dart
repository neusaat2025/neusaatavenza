/// Tier 0 — answering without a model at all.
///
/// Most of what a rep asks an agent is one of a small number of questions,
/// phrased a dozen ways. Matching those deterministically is instant, free,
/// perfectly reliable, and works in the three situations where the model tier
/// cannot run at all:
///
/// * the model is still downloading, or was never installed;
/// * the device is thermally throttled, or the battery is low;
/// * the phone is too weak to decode at a usable speed.
///
/// It is also the honest baseline. A 270M model's tool selection has to beat
/// *this* to be worth its 289 MB, its battery and its heat — not beat nothing.
/// Building it first means that comparison is measurable rather than assumed.
///
/// Deliberately conservative: a rule fires only when the phrasing is
/// unambiguous. Anything it is unsure of falls through to the model tier, and
/// the cost of falling through is a slower answer rather than a wrong one.
library;

import 'agent_tool.dart';

/// A matched intent, ready to run.
class RoutedIntent {
  const RoutedIntent({required this.tool, required this.args, required this.pattern});

  final String tool;
  final Map<String, Object?> args;

  /// Which rule fired. Logged with the run so a bad answer can be traced to the
  /// pattern that produced it rather than blamed on "the AI".
  final String pattern;
}

class _Rule {
  const _Rule(this.id, this.tool, this.matchers, {this.args = const {}});

  final String id;
  final String tool;

  /// All must appear somewhere in the normalised question. Kept as word sets
  /// rather than one regex so a rule reads as the thing it means.
  final List<List<String>> matchers;
  final Map<String, Object?> args;

  bool matches(String text) => matchers.every(
        (alternatives) => alternatives.any((word) => text.contains(word)),
      );
}

/// Punctuation and spacing removed, so "Who haven't I seen?" and
/// "who havent i seen" are the same question.
String normalise(String question) => question
    .toLowerCase()
    .replaceAll(RegExp(r"[^a-z0-9\s]"), ' ')
    .replaceAll(RegExp(r'\s+'), ' ')
    .trim();

/// The rules, most specific first.
///
/// Order matters: "how many visits today" must reach the visit rule before a
/// looser doctor rule can claim it.
const List<_Rule> _rules = [
  // ---- Headcount -----------------------------------------------------------
  // Before team.status: "how many reps do we have" and "how is my team doing"
  // share every word that matters except the counting one.
  _Rule(
    'team.roster',
    'team_roster',
    [
      ['how many', 'number of', 'count of', 'list of', 'who is on', 'whos on',
       'who are'],
      ['rep', 'reps', 'mr', 'mrs', 'team', 'field force', 'people', 'staff',
       'employee', 'employees'],
    ],
  ),

  // ---- The team ------------------------------------------------------------
  // First, and necessarily so. Every phrase below also contains the words the
  // personal rules match on — "which doctors has my team not visited" is a
  // coverage question by every word except the one that matters. Placed after
  // coverage it would answer about the manager's own calls, which for a manager
  // who carries no territory is almost always zero: a confident, wrong, and
  // entirely plausible-looking answer.
  _Rule(
    'team.coverage',
    'team_coverage_gaps',
    [
      ['team', 'my reps', 'the reps', 'my mrs', 'everyone', 'anyone'],
      ['coverage', 'gap', 'gaps', 'not visited', 'not been visited', 'uncovered',
       'neglect', 'neglected', 'not seen', 'been seen', 'missed'],
    ],
  ),
  // Before `team.coverage` would be wrong — a question naming both a gap and
  // the team is about coverage — but this must precede every personal rule.
  _Rule(
    'team.status',
    'team_status',
    [
      ['team', 'my reps', 'the reps', 'my mrs', 'field force'],
      ['status', 'doing', 'today', 'started', 'not started', 'yet to start',
       'behind', 'on track', 'out in the field', 'in the field', 'working',
       'active', 'progress', 'performing'],
    ],
  ),
  // 'who' without a team word, and deliberately paired with a much narrower
  // predicate list. The first draft let 'who' stand alongside 'today', which
  // swallowed "who am I seeing today" — a rep asking for their own plan, sent
  // to a manager's team report. Every phrase below is one nobody asks about
  // themselves: a person does not wonder who has not started their own day.
  _Rule(
    'team.status.who',
    'team_status',
    [
      ['who', 'anyone', 'everyone', 'nobody'],
      ['not started', 'yet to start', 'hasnt started', 'has not started',
       'havent started', 'behind plan', 'is behind', 'falling behind',
       'out in the field', 'still out', 'in the field'],
    ],
  ),

  // ---- Expiring stock ------------------------------------------------------
  // Before samples: "which samples are expiring" is an expiry question, and the
  // sample rule would otherwise answer it with a stock count that says nothing
  // about dates.
  _Rule(
    'stock.expiry',
    'expiry_risk',
    [
      ['expiry', 'expiring', 'expire', 'expires', 'expired', 'shelf life',
       'write off', 'write offs', 'near expiry'],
    ],
  ),

  // ---- Coverage gaps -------------------------------------------------------
  _Rule(
    'coverage.not_visited',
    'coverage_gaps',
    [
      ['doctor', 'doctors', 'dr'],
      // `miss` covers missed / missing / "did I miss" in one term, which the
      // golden set caught: three exact past-tense forms did not match the
      // present tense a rep actually types.
      // 'not been visited' is a separate entry from 'not visited': the words
      // are not adjacent, so the substring match fails on the phrasing a rep
      // used on a device — "which doctor have not been visited" fell through
      // to the model, which answered with today's visit count instead.
      ['not visited', 'havent visited', 'have not visited', 'not been visited',
       'been visited', 'not seen', 'havent seen', 'been seen', 'not covered',
       'miss', 'uncovered', 'overdue', 'due a call', 'pending visit'],
    ],
  ),
  _Rule(
    'coverage.gaps',
    'coverage_gaps',
    [
      ['coverage', 'gap', 'gaps'],
    ],
  ),

  // ---- Samples -------------------------------------------------------------
  // Before visits, because "samples I gave on my visits today" is a stock
  // question and would otherwise be claimed by the visit rule.
  _Rule(
    'samples.stock',
    'sample_stock',
    [
      ['sample', 'samples', 'stock'],
      ['have', 'left', 'remaining', 'balance', 'on hand', 'in hand', 'carry', 'carrying', 'stock'],
    ],
  ),

  // ---- Visits --------------------------------------------------------------
  _Rule(
    'visits.today',
    'visits_in_period',
    [
      ['visit', 'visits', 'call', 'calls', 'seen'],
      ['today', 'so far today', 'this morning'],
    ],
    args: {'days': 1},
  ),
  _Rule(
    'visits.week',
    'visits_in_period',
    [
      ['visit', 'visits', 'call', 'calls'],
      ['this week', 'last 7', 'past week', 'week'],
    ],
    args: {'days': 7},
  ),
  _Rule(
    'visits.month',
    'visits_in_period',
    [
      ['visit', 'visits', 'call', 'calls'],
      ['this month', 'last 30', 'past month', 'month'],
    ],
    args: {'days': 30},
  ),

  // ---- Today's plan --------------------------------------------------------
  _Rule(
    'plan.today',
    'todays_plan',
    [
      ['plan', 'beat', 'schedule', 'itinerary', 'supposed to be', 'where am i',
       'who am i seeing', 'next stop'],
      ['today', 'todays', 'my', 'left', 'remaining', 'supposed to be',
       'where am i', 'next'],
    ],
  ),

  // ---- Expenses ------------------------------------------------------------
  _Rule(
    'expenses.summary',
    'expense_summary',
    [
      ['expense', 'expenses', 'claim', 'claims', 'ta da', 'tada', 'reimburse'],
    ],
  ),

  // ---- Approvals -----------------------------------------------------------
  // Before sync, and deliberately without the word 'pending'. The sync rule
  // claims 'pending' — correctly, for "anything pending" — so this matches on
  // approval-specific words only, and the two cannot fight over a question.
  _Rule(
    'approvals.waiting',
    'pending_approvals',
    [
      ['approval', 'approvals', 'approve', 'sign off', 'signoff',
       'review', 'waiting on me', 'waiting for me'],
    ],
  ),

  // ---- Sync ---------------------------------------------------------------
  _Rule(
    'sync.pending',
    'pending_sync',
    [
      // "not been sent" is as common as "not sent"; matching only the latter
      // left a natural phrasing falling through for no reason. Kept as explicit
      // phrases rather than a bare `sent`, which would claim sentences about
      // samples sent to a doctor.
      ['sync', 'synced', 'upload', 'uploaded', 'pending', 'unsent',
       'not sent', 'been sent', 'offline queue'],
    ],
  ),
];

/// Match a question to a tool, or return null and let the model try.
///
/// Returning null is a normal, frequent outcome. This tier is not meant to
/// cover everything — it is meant to cover the common questions instantly and
/// get out of the way.
RoutedIntent? routeIntent(String question) {
  final text = normalise(question);
  if (text.isEmpty) return null;

  for (final rule in _rules) {
    if (rule.matches(text)) {
      return RoutedIntent(tool: rule.tool, args: rule.args, pattern: rule.id);
    }
  }
  return null;
}

/// Every tool a rule can name.
///
/// Exposed so a test can assert the router never routes to a tool that is not
/// registered — a typo there is a question that silently answers "I don't have a
/// way to answer that yet", which reads to a rep as the feature being broken.
Set<String> routedToolNames() => _rules.map((r) => r.tool).toSet();

/// The number of rules, for the coverage report a human reads.
int get intentRuleCount => _rules.length;

/// Whether the registry can serve every route.
bool routerIsSatisfiedBy(ToolRegistry registry) =>
    routedToolNames().every((name) => registry.byName(name) != null);
