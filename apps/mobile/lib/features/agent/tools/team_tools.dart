/// What the team did, for the people responsible for the team.
///
/// Every other tool in this app answers "what have I done" or "what is blocked
/// on me". These answer "what is my team doing", which until now the device
/// simply could not say: the bootstrap snapshot carries doctors, products,
/// visits, DCRs and territories, and nothing about other reps' days. That was
/// recorded as a known limit needing a sync change to close. It needed an
/// endpoint instead — `/team/status` has been there the whole time.
///
/// **These are server-only on purpose.** No cache module sits behind them, so
/// offline they answer "I could not reach the server", which is true. The
/// alternative — keeping other reps' movements on a manager's handset — puts
/// the team's day on a device that may be lost, to answer a question that is
/// only ever asked with a signal anyway.
///
/// Neither tool filters by role. Both endpoints are
/// `requireRole(["manager", "admin", "super_admin"])`, so a rep asking gets a
/// 403, which arrives here as "could not look" rather than as another rep's
/// data. The server decides; the device does not get a second opinion.
library;

import 'agent_tool.dart';
import 'tool_args.dart';
import 'tool_fields.dart';

/// Who is out, and how far through their day.
class TeamStatusTool implements AgentTool {
  @override
  String get name => 'team_status';

  @override
  String get description =>
      'My team today — who has started, calls made against plan, reports unfiled.';

  @override
  List<ToolParam> get params => const [];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final fetched = await ctx.rows('team_status', path: '/team/status', key: 'reps');
    final reps = fetched.rows;

    if (reps.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: "your team's day",
        cachedMessage: 'I have nobody on your team to report on.',
      );
    }

    int done(Map<String, dynamic> r) => toolInt(r, const ['visitsToday']) ?? 0;
    int planned(Map<String, dynamic> r) => toolInt(r, const ['plannedToday']) ?? 0;
    int unfiled(Map<String, dynamic> r) => toolInt(r, const ['dcrPending']) ?? 0;

    // Not started first, then furthest behind. A manager reading three lines
    // before locking the phone should get the three that need a call, and
    // "has not begun" outranks "is behind" whatever the arithmetic says.
    final ranked = [...reps]..sort((a, b) {
        final aStarted = done(a) > 0, bStarted = done(b) > 0;
        if (aStarted != bStarted) return aStarted ? 1 : -1;
        final aLeft = planned(a) - done(a), bLeft = planned(b) - done(b);
        if (aLeft != bLeft) return bLeft.compareTo(aLeft);
        return unfiled(b).compareTo(unfiled(a));
      });

    final calls = reps.fold<int>(0, (n, r) => n + done(r));
    final notStarted = reps.where((r) => done(r) == 0).length;
    final pending = reps.fold<int>(0, (n, r) => n + unfiled(r));

    final parts = <String>[
      '$calls call${calls == 1 ? '' : 's'} logged by ${reps.length} rep'
          '${reps.length == 1 ? '' : 's'} today',
      if (notStarted > 0) '$notStarted not started',
      if (pending > 0) '$pending report${pending == 1 ? '' : 's'} unfiled',
    ];

    return ToolResult(
      summary: '${parts.join(' · ')}.',
      freshness: fetched.freshness,
      truncated: ranked.length > toolRowCap,
      rows: ranked.take(toolRowCap).map((r) {
        final made = done(r), plan = planned(r), owed = unfiled(r);
        return ToolRow(
          id: toolString(r, const ['userId', 'id']),
          title: toolString(r, const ['name']) ?? 'Rep',
          // A plan of zero is a real state — a rep working an unplanned day —
          // and reads worse as "3/0" than as the count on its own.
          subtitle: plan > 0 ? '$made of $plan planned' : '$made call${made == 1 ? '' : 's'}',
          trailing: made == 0
              ? 'not started'
              : owed > 0
                  ? '$owed unfiled'
                  : null,
        );
      }).toList(),
    );
  }
}

/// Doctors the team as a whole has let slip.
class TeamCoverageTool implements AgentTool {
  @override
  String get name => 'team_coverage_gaps';

  @override
  String get description =>
      'Doctors my whole team has neglected — coverage gaps across the territory.';

  @override
  List<ToolParam> get params => const [];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final fetched = await ctx.rows(
      'team_coverage',
      path: '/team/coverage-gaps',
      key: 'gaps',
    );
    final gaps = fetched.rows;

    if (gaps.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: "your team's coverage",
        cachedMessage: 'No coverage gaps across your team right now.',
      );
    }

    int days(Map<String, dynamic> g) => toolInt(g, const ['daysSinceLastVisit']) ?? 0;
    String tier(Map<String, dynamic> g) =>
        (toolString(g, const ['tier']) ?? 'C').toUpperCase();

    // A-tier doctors left longest come first, because that is the order the
    // visits should be made in — not merely the order they are interesting in.
    final ranked = [...gaps]..sort((a, b) {
        final byTier = tier(a).compareTo(tier(b));
        return byTier != 0 ? byTier : days(b).compareTo(days(a));
      });

    final aTier = ranked.where((g) => tier(g) == 'A').length;

    return ToolResult(
      summary: '${gaps.length} doctor${gaps.length == 1 ? '' : 's'} uncovered'
          '${aTier > 0 ? ', $aTier of them Category A' : ''}.',
      freshness: fetched.freshness,
      truncated: ranked.length > toolRowCap,
      rows: ranked.take(toolRowCap).map((g) {
        final since = days(g);
        return ToolRow(
          id: toolString(g, const ['doctorId', 'id']),
          title: toolString(g, const ['doctorName', 'name']) ?? 'Doctor',
          subtitle: toolString(g, const ['reason']),
          // 9999 is the server's stand-in for "never visited". Printed as a day
          // count it reads as a data error and gets ignored.
          trailing: since >= 9999
              ? 'never visited'
              : 'Category ${tier(g)} · $since day${since == 1 ? '' : 's'}',
        );
      }).toList(),
    );
  }
}

/// Stock about to expire.
class ExpiryRiskTool implements AgentTool {
  @override
  String get name => 'expiry_risk';

  @override
  String get description =>
      'Stock nearing expiry — batches to move before they are written off.';

  @override
  List<ToolParam> get params => const [
        ToolParam(
          name: 'days',
          description: 'How far ahead to look. Defaults to 90.',
          type: ToolParamType.integer,
        ),
      ];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final days = toolArgInt(args, 'days', fallback: 90);
    final fetched = await ctx.rows(
      'expiry',
      path: '/inventory/expiry',
      query: {'days': days},
    );
    final batches = fetched.rows;

    if (batches.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: 'expiring stock',
        cachedMessage: 'Nothing expires in the next $days days.',
      );
    }

    // The server already sorts by expiry date and labels a severity. Both are
    // used as given rather than recomputed here, so the agent and the inventory
    // screen cannot disagree about what counts as critical.
    final critical =
        batches.where((b) => toolString(b, const ['severity']) == 'critical').length;

    return ToolResult(
      summary: '${batches.length} batch${batches.length == 1 ? '' : 'es'} expiring '
          'within $days days'
          '${critical > 0 ? ', $critical inside 30' : ''}.',
      freshness: fetched.freshness,
      truncated: batches.length > toolRowCap,
      rows: batches.take(toolRowCap).map((b) {
        final left = toolInt(b, const ['daysLeft']);
        final batchNo = toolString(b, const ['batchNo', 'batch']);
        return ToolRow(
          id: toolString(b, const ['id', 'batchId']),
          title: toolString(b, const ['productName', 'product', 'name']) ?? 'Product',
          subtitle: batchNo == null ? null : 'Batch $batchNo',
          trailing: left == null
              ? null
              : left <= 0
                  ? 'expired'
                  : '$left day${left == 1 ? '' : 's'}',
        );
      }).toList(),
    );
  }
}

/// Who is on the team at all.
///
/// Added because "how many MRs do we have" — a question an admin asked in the
/// first minute of using this — had no tool behind it. The model, given a list
/// with no fit and a grammar that demanded a choice, picked the nearest-looking
/// entry and answered with today's visit count. A missing tool does not read to
/// anyone as a missing tool; it reads as an agent that makes things up.
///
/// `/team` is scoped by `visibleRepIds`: an admin sees the tenant, a manager
/// their reports, and a rep exactly themselves. Headcount is therefore always
/// the headcount *that caller* is entitled to, with nothing asked of the device.
class TeamRosterTool implements AgentTool {
  @override
  String get name => 'team_roster';

  @override
  String get description =>
      'Who is on my team — how many reps I have, their territories, who is out.';

  @override
  List<ToolParam> get params => const [];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final fetched = await ctx.rows('team_roster', path: '/team');
    final reps = fetched.rows;

    if (reps.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: 'your team list',
        cachedMessage: 'I have nobody on your team to list.',
      );
    }

    // Counted before the row cap, so the headcount is the headcount even when
    // only twelve names are shown. This is the number being asked for.
    final online = reps.where((r) => toolString(r, const ['status']) == 'online').length;
    final territories = reps
        .map((r) => toolString(r, const ['territory']))
        .whereType<String>()
        .toSet();

    final parts = <String>[
      '${reps.length} rep${reps.length == 1 ? '' : 's'}',
      if (territories.isNotEmpty)
        'across ${territories.length} territor${territories.length == 1 ? 'y' : 'ies'}',
      if (online > 0) '$online active in the last two hours',
    ];

    return ToolResult(
      summary: '${parts.join(', ')}.',
      freshness: fetched.freshness,
      truncated: reps.length > toolRowCap,
      rows: reps.take(toolRowCap).map((r) {
        final today = toolInt(r, const ['todayVisits']) ?? 0;
        return ToolRow(
          id: toolString(r, const ['id']),
          title: toolString(r, const ['name']) ?? 'Rep',
          subtitle: toolString(r, const ['territory']),
          trailing: today > 0 ? '$today today' : toolString(r, const ['status']),
        );
      }).toList(),
    );
  }
}
