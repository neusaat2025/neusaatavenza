/// A thing the agent noticed without being asked.
///
/// The distinction from an answer is that nobody asked for it. That makes the
/// bar higher, not lower: an unrequested card competes for attention with the
/// rep's actual job, so it has to be about something true, specific and
/// actionable, and it has to be able to prove itself.
///
/// Every insight therefore carries [evidence] — the rows a tool returned — and
/// a [route] to where it can be dealt with. A finding that says "coverage is
/// slipping" and cannot name the doctors, or can name them but not take you
/// there, is a notification with extra steps.
library;

import '../tools/agent_tool.dart';

/// How much of a rep's attention this is worth.
///
/// Ordered, and the order is used for ranking. Kept to four because a scale
/// with more rungs than that gets used inconsistently by whoever writes the
/// next rule, and the ranking stops meaning anything.
enum InsightSeverity {
  /// Something is wrong and losing value while it waits — unsent work, a visit
  /// that will have to be reconstructed from memory tomorrow.
  critical,

  /// Behind where they should be, with time left to fix it.
  high,

  /// Worth knowing today.
  normal,

  /// Context. Never notifies.
  low;

  /// Whether this is allowed to interrupt someone.
  ///
  /// Only the top two. A background agent that can notify at any severity ends
  /// up notifying at every severity.
  bool get mayNotify => this == critical || this == high;
}

class Insight {
  const Insight({
    required this.kind,
    required this.severity,
    required this.title,
    required this.detail,
    this.evidence = const [],
    this.route,
  });

  /// Stable rule identifier, e.g. `coverage.overdue`.
  ///
  /// Doubles as the deduplication key: the same rule firing again on the same
  /// day updates the existing row rather than stacking a second copy, so a
  /// background pass every two hours does not produce twelve identical cards.
  final String kind;

  final InsightSeverity severity;

  /// One line, and it must contain the number.
  ///
  /// "9 doctors not seen this month" rather than "coverage needs attention".
  /// The figure is the whole reason this is worth reading.
  final String title;

  /// What to do about it, in the rep's words.
  final String detail;

  /// The rows the finding came from, straight from the device's database.
  ///
  /// Shown under the card. This is what lets a rep check the claim rather than
  /// take it on faith, and it is the same data the tool returned — no model
  /// touched it.
  final List<ToolRow> evidence;

  /// Where to go to deal with it.
  final String? route;
}

/// What a rule needs to look at the device's data.
///
/// A thin wrapper over [ToolContext] rather than a new abstraction: rules read
/// exactly what the agent's tools read, through the same seams, so a rule can
/// never see something a rep could not have asked about.
class InsightContext {
  const InsightContext({
    required this.tools,
    required this.registry,
    required this.role,
  });

  final ToolContext tools;
  final ToolRegistry registry;

  /// Lowercased role, so a rule set can be chosen without a switch in every rule.
  final String role;

  DateTime get now => tools.now;

  /// Run a tool, or return null if it could not run.
  ///
  /// Swallowed per rule rather than per pass: one unsynced module should cost
  /// the one card it affects, not the whole screen.
  /// Null means the question could not be answered — distinct from an answer of
  /// zero, which every rule here treats as meaningful.
  ///
  /// A tool that threw and a tool that could not reach either the cache or the
  /// server are the same thing to a rule, so both collapse to null. Without the
  /// second case a failed read would present as an empty result, and a rule
  /// would confidently raise "no visits logged today" on a morning it simply
  /// could not see.
  Future<ToolResult?> run(String tool, [Map<String, Object?> args = const {}]) async {
    try {
      final result = await registry.run(tools, tool, args);
      if (result.freshness == DataFreshness.unavailable) return null;
      return result;
    } catch (_) {
      return null;
    }
  }
}

/// A rule is a pure question asked of the device's data.
///
/// Returns zero or one insight — zero being by far the commonest and entirely
/// normal. A rule that always finds something is not a rule, it is a banner.
typedef InsightRule = Future<Insight?> Function(InsightContext ctx);
