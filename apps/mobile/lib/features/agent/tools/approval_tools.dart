/// What is waiting on the person holding the phone.
///
/// The first tool in this app that is about someone else's work. Every other
/// tool answers "what have *I* done"; this answers "what is blocked on me",
/// which is the question a manager opens the app to ask.
///
/// It reads the `dcr` module, which `sync_notifier` populates from the
/// snapshot's `pendingDcrs` — so the rows are pending by construction and this
/// does not have to guess at a status field whose spelling has changed between
/// API versions.
library;

import 'agent_tool.dart';
import 'tool_args.dart';
import 'tool_fields.dart';

/// Reports awaiting review.
class PendingApprovalsTool implements AgentTool {
  @override
  String get name => 'pending_approvals';

  @override
  String get description =>
      'Reports waiting for my approval — DCRs submitted by my team that I have not reviewed.';

  @override
  List<ToolParam> get params => const [
        ToolParam(
          name: 'days',
          description: 'Only those submitted within this many days. Defaults to all.',
          type: ToolParamType.integer,
        ),
      ];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    // The snapshot caches pending DCRs, so a manager usually has this locally.
    // The path covers the fresh-install case and, more importantly, an admin
    // whose queue lives entirely on the server.
    //
    // `repScopeWhere` decides whose reports come back. Nothing here says who is
    // asking, and nothing here should: a device that also filtered by role
    // would be a second answer to the same question.
    final fetched = await ctx.rows(
      'dcr',
      path: '/dcr',
      query: {'status': 'submitted', 'limit': 100},
    );
    final rows = fetched.rows;
    if (rows.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: 'your approval queue',
        cachedMessage: 'Nothing is waiting for your approval on this device.',
      );
    }

    // A window is optional here, unlike every other tool. An approval queue is
    // not a period — a report submitted three weeks ago is more of a problem
    // than one from this morning, not less, so the default is everything.
    final days = args['days'] == null ? null : toolArgInt(args, 'days', fallback: 30);
    final cutoff = days == null
        ? null
        : toolStartOfDay(ctx.now).subtract(Duration(days: days - 1));

    final pending = rows.where((row) {
      if (cutoff == null) return true;
      final when = toolDate(row, const ['submittedAt', 'createdAt', 'date']);
      return when == null || !when.isBefore(cutoff);
    }).toList();

    if (pending.isEmpty) {
      return ToolResult.empty('Nothing submitted in the last $days days is waiting.');
    }

    // Oldest first. The queue's problem is its tail, not its head: a report
    // that has waited a fortnight is the one costing someone their claim.
    pending.sort((a, b) {
      final left = toolDate(a, const ['submittedAt', 'createdAt', 'date']);
      final right = toolDate(b, const ['submittedAt', 'createdAt', 'date']);
      if (left == null || right == null) return 0;
      return left.compareTo(right);
    });

    final oldest = toolDate(pending.first, const ['submittedAt', 'createdAt', 'date']);
    final waitingDays = oldest == null
        ? null
        : toolStartOfDay(ctx.now).difference(toolStartOfDay(oldest)).inDays;

    return ToolResult(
      summary: waitingDays != null && waitingDays > 0
          ? '${pending.length} report${pending.length == 1 ? '' : 's'} waiting, '
              'the oldest for $waitingDays day${waitingDays == 1 ? '' : 's'}.'
          : '${pending.length} report${pending.length == 1 ? '' : 's'} waiting for review.',
      truncated: pending.length > toolRowCap,
      rows: pending.take(toolRowCap).map((row) {
        final when = toolDate(row, const ['submittedAt', 'createdAt', 'date']);
        return ToolRow(
          id: toolString(row, const ['id']),
          title: toolString(row, const ['repName', 'userName', 'submittedBy', 'name']) ??
              'Report',
          subtitle: toolString(row, const ['territory', 'territoryName', 'status']),
          trailing: when == null ? null : toolDayLabel(when),
        );
      }).toList(),
    );
  }
}
