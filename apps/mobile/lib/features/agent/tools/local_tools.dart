/// The tools the agent can actually run, over the device's own cache.
///
/// Every one of these works with no network and no model. That is the point: a
/// rep in a clinic basement asking "what's left today?" gets an answer from
/// SQLite in milliseconds, and the same tools serve the model tier later.
///
/// A note on payload shapes. `entity_cache` stores whatever the API returned as
/// JSON, so field names vary between modules and across API versions. Every
/// read here goes through [_str] / [_num], which try several spellings and fall
/// back rather than throwing — a tool that crashes on one unexpected row is
/// worse than one that shows the row with a blank subtitle.
library;

import 'agent_tool.dart';
import 'approval_tools.dart';
import 'team_tools.dart';
import 'field_tools.dart';
import 'tool_fields.dart';
import 'tool_args.dart';

// ---------------------------------------------------------------------------

/// Doctors with no recorded visit in a window.
///
/// The question that made the old agent's limits obvious: it could not answer
/// this at all, because it had never been shown a visit.
/// A visit that actually happened.
///
/// The `visits` cache module is filled from the bootstrap snapshot's
/// `upcomingVisits`, which is `scheduledAt >= now` — visits that have **not**
/// happened yet. Every tool here asks about work done, so without this filter
/// the cache answers a different question than the one asked and answers it
/// confidently: a doctor booked for next Tuesday counts as covered, and calls
/// planned for this afternoon are reported as calls made this morning.
///
/// Rows with no status are kept. Older cached payloads and some list endpoints
/// omit it, and dropping them would trade an over-count for an under-count.
bool toolVisitHappened(Map<String, dynamic> row) {
  final status = toolString(row, const ['status'])?.toLowerCase();
  if (status == null) return true;
  return status == 'completed' || status == 'done' || status == 'visited';
}

class CoverageGapsTool implements AgentTool {
  @override
  String get name => 'coverage_gaps';

  @override
  String get description =>
      'Doctors I have not visited recently — coverage gaps, who I am missing, who is overdue a call.';

  @override
  List<ToolParam> get params => const [
        ToolParam(
          name: 'days',
          description: 'How far back counts as visited. Defaults to 30.',
          type: ToolParamType.integer,
        ),
      ];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final days = toolArgInt(args, 'days', fallback: 30);
    final cutoff = toolStartOfDay(ctx.now).subtract(Duration(days: days));

    // The snapshot does cache doctors, so this is usually a local read. The
    // path matters for a fresh install, and for an admin whose tenant has
    // thousands of doctors none of which reached this handset.
    //
    // 100 is the server's ceiling on this route — `limit` is `.max(100)` and
    // Zod rejects the whole request above it, so asking for 200 would 400 and
    // read back as "could not look".
    final fetchedDoctors = await ctx.rows(
      'doctors',
      path: '/doctors',
      query: {'limit': 100},
    );
    final doctors = fetchedDoctors.rows;
    if (doctors.isEmpty) {
      // Not the same as "you have covered everyone", and saying so would be a
      // lie told confidently. An unsynced cache is the likelier cause offline.
      return emptyFor(
        fetchedDoctors.freshness,
        subject: 'your doctor list',
        cachedMessage:
            'I have no doctors cached on this device yet, so I cannot tell you what is uncovered.',
      );
    }

    // Only completed calls count as coverage, and only inside the window — both
    // pushed to the server so a year of history is not pulled down to be thrown
    // away here.
    //
    // `accept` is what stops the cache answering this: it holds upcoming visits,
    // and counting a doctor as covered because someone is booked to see them
    // next week is the confident-wrong-answer this layer exists to avoid.
    final visits = (await ctx.rows(
      'visits',
      path: '/visits',
      query: {
        'from': toolIsoDay(cutoff),
        'status': 'completed',
        'limit': 100,
      },
      accept: toolVisitHappened,
    ))
        .rows;
    final seen = <String>{};
    for (final visit in visits) {
      final when = toolDate(visit, const ['scheduledAt', 'date', 'completedAt', 'visitDate']);
      if (when == null || when.isBefore(cutoff)) continue;
      final id = toolString(visit, const ['doctorId', 'doctor_id']);
      if (id != null) seen.add(id);
    }

    final missed = doctors.where((d) {
      final id = toolString(d, const ['id', 'doctorId']);
      return id != null && !seen.contains(id);
    }).toList();

    if (missed.isEmpty) {
      return ToolResult.empty('Every doctor on this device has been visited in the last $days days.');
    }

    return ToolResult(
      summary: '${missed.length} of ${doctors.length} doctors have no visit in the last $days days.',
      truncated: missed.length > toolRowCap,
      rows: missed.take(toolRowCap).map((d) {
        final tier = toolString(d, const ['tier', 'category']);
        final territory = toolString(d, const ['territory', 'city']);
        return ToolRow(
          id: toolString(d, const ['id', 'doctorId']),
          title: toolString(d, const ['name', 'doctorName']) ?? 'Unnamed doctor',
          subtitle: [territory, toolString(d, const ['specialty'])]
              .whereType<String>()
              .join(' · '),
          trailing: tier == null ? null : 'Class $tier',
        );
      }).toList(),
    );
  }
}

/// Visits recorded in a period.
class VisitsTool implements AgentTool {
  @override
  String get name => 'visits_in_period';

  @override
  String get description =>
      'Calls I have made — visits today, this week or this month, and how many.';

  @override
  List<ToolParam> get params => const [
        ToolParam(
          name: 'days',
          description: 'Window in days, counting back from today. Defaults to 1 (today).',
          type: ToolParamType.integer,
        ),
      ];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final days = toolArgInt(args, 'days', fallback: 1);
    // Inclusive of today, so "last 7 days" is today plus the six before it.
    final cutoff = toolStartOfDay(ctx.now).subtract(Duration(days: days - 1));

    // Calls *made*, so planned ones are excluded on both sides of the seam: the
    // cache holds upcoming visits, and `/visits` returns every status unless
    // told otherwise. Counting "3 visits today" from three appointments still
    // in the diary is the kind of answer that gets quoted upward.
    final fetched = await ctx.rows(
      'visits',
      path: '/visits',
      query: {
        'from': toolIsoDay(cutoff),
        'status': 'completed',
        'limit': 100,
      },
      accept: toolVisitHappened,
    );
    final inWindow = fetched.rows.where((v) {
      final when = toolDate(v, const ['scheduledAt', 'date', 'completedAt', 'visitDate']);
      return when != null && !when.isBefore(cutoff);
    }).toList()
      ..sort((a, b) {
        final x = toolDate(a, const ['scheduledAt', 'date']) ?? DateTime(0);
        final y = toolDate(b, const ['scheduledAt', 'date']) ?? DateTime(0);
        return y.compareTo(x);
      });

    final period = days == 1 ? 'today' : 'in the last $days days';
    if (inWindow.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: 'your visits',
        cachedMessage: 'No visits recorded $period.',
      );
    }

    return ToolResult(
      summary: '${inWindow.length} visit${inWindow.length == 1 ? '' : 's'} recorded $period.',
      truncated: inWindow.length > toolRowCap,
      rows: inWindow.take(toolRowCap).map((v) {
        final when = toolDate(v, const ['scheduledAt', 'date']);
        return ToolRow(
          id: toolString(v, const ['id']),
          title: toolString(v, const ['doctorName', 'customerName', 'name']) ?? 'Visit',
          subtitle: toolString(v, const ['status']),
          trailing: when == null ? null : toolDayLabel(when),
        );
      }).toList(),
    );
  }
}

/// Work waiting to reach the server.
///
/// The one signal the old responsibility board did compute, kept because it is
/// genuinely the first thing a rep should be told when they open the app.
class PendingSyncTool implements AgentTool {
  @override
  String get name => 'pending_sync';

  @override
  String get description =>
      'Anything not yet synced — unsent work, failed uploads, whether I am up to date.';

  @override
  List<ToolParam> get params => const [];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final counts = await ctx.queueCounts();
    final waiting = counts.waiting;
    final stuck = counts.stuck;

    if (waiting == 0 && stuck == 0) {
      return const ToolResult.empty('Everything on this device has synced.');
    }

    return ToolResult(
      // Two different problems, and they need different actions: waiting clears
      // itself when signal returns, stuck needs the rep to look at it.
      summary: stuck > 0
          ? '$stuck item${stuck == 1 ? '' : 's'} need attention, $waiting still waiting to send.'
          : '$waiting item${waiting == 1 ? '' : 's'} waiting to send. They will go up when you have signal.',
      rows: [
        if (stuck > 0)
          ToolRow(title: 'Needs attention', trailing: '$stuck', subtitle: 'Failed or in conflict'),
        if (waiting > 0)
          ToolRow(title: 'Waiting to send', trailing: '$waiting', subtitle: 'Will sync automatically'),
      ],
    );
  }
}

/// Anything cached, by name.
class FindCustomerTool implements AgentTool {
  @override
  String get name => 'find_customer';

  @override
  String get description =>
      'Look up a doctor, chemist, stockist or product by name.';

  @override
  List<ToolParam> get params => const [
        ToolParam(
          name: 'query',
          description: 'The name, or part of it.',
          required: true,
        ),
      ];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final query = toolArgString(args, 'query') ?? '';
    if (query.isEmpty) {
      return const ToolResult.empty('Tell me a name to look for.');
    }

    // The FTS5 index that already backs the app's search bar. Real ranked
    // retrieval, no embedding model and no extra download — which is why the
    // agent's old `.take(8)` off an unranked cache was never necessary.
    final hits = await ctx.search(query, toolRowCap + 1);
    if (hits.isEmpty) {
      return ToolResult.empty('Nothing on this device matches "$query".');
    }

    return ToolResult(
      summary: '${hits.length > toolRowCap ? 'More than $toolRowCap' : hits.length} match${hits.length == 1 ? '' : 'es'} for "$query".',
      truncated: hits.length > toolRowCap,
      rows: hits.take(toolRowCap).map((h) {
        return ToolRow(
          id: h.id,
          title: h.label,
          subtitle: h.detail.isEmpty ? h.module : '${h.module} · ${h.detail}',
        );
      }).toList(),
    );
  }
}

/// Every tool this build exposes.
///
/// Read-only, all of them. A tool that would change something has to go through
/// the confirmation path instead, so nothing here can act on a rep's behalf.
List<AgentTool> buildLocalTools() => [
      CoverageGapsTool(),
      VisitsTool(),
      SampleStockTool(),
      TodaysPlanTool(),
      ExpenseSummaryTool(),
      PendingSyncTool(),
      FindCustomerTool(),
      // The first tool about someone else's work: what is blocked on the person
      // holding the phone, rather than what they have done.
      PendingApprovalsTool(),
      // Server-only, and offered to every role. A rep asking gets a 403 from
      // the endpoint, which reads back as "could not look" — so the list can
      // stay the same for everyone and the server keeps being the only place
      // that decides who sees what.
      TeamRosterTool(),
      TeamStatusTool(),
      TeamCoverageTool(),
      ExpiryRiskTool(),
    ];
