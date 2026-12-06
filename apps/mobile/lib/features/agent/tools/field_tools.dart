/// Tools for the three questions a rep asks between calls.
///
/// Split from `local_tools.dart` to keep each file readable, not because they
/// differ in kind: same seam, same read-defensively rule, same "the database
/// answers" contract.
///
/// These are the ones that earn the offline architecture. A rep in a car park
/// asking *"do I have CardioMax left?"* is exactly where the signal is worst and
/// exactly when the answer matters, and it comes back from SQLite in
/// milliseconds with no model and no network.
library;

import 'agent_tool.dart';
import 'tool_fields.dart';
import 'tool_args.dart';

/// What is left on the sample shelf.
class SampleStockTool implements AgentTool {
  @override
  String get name => 'sample_stock';

  @override
  String get description =>
      'Samples I have left — stock on hand, what I can hand over, sample balance.';

  @override
  List<ToolParam> get params => const [
        ToolParam(
          name: 'product',
          description: 'Narrow to one product by name. Optional.',
        ),
      ];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final filter = toolArgString(args, 'product')?.toLowerCase();
    // Sample stock is never in the bootstrap snapshot — only doctors, products,
    // visits, DCRs and territories are — so before this endpoint was wired the
    // honest answer was always "nothing cached". That is the gap this closes.
    //
    // `/samples/stock` scopes by the rep's visible territories server side, so
    // this asks for everything the signed-in user may see and filters by product
    // here, rather than sending a hint about who is asking.
    //
    // The response is a shelf per territory holding the product lines; `[].`
    // flattens to the lines, which carry productName, onHand and batchNo — the
    // field names this tool already reads.
    final fetched = await ctx.rows(
      'samples',
      path: '/samples/stock',
      key: 'items[].lines',
    );
    final rows = fetched.rows;
    if (rows.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: 'your sample stock',
        cachedMessage: 'I have no sample stock cached on this device yet.',
      );
    }

    final lines = rows.where((row) {
      if (filter == null || filter.isEmpty) return true;
      final name = toolString(row, const ['productName', 'product', 'name'])?.toLowerCase();
      return name != null && name.contains(filter);
    }).toList();

    if (lines.isEmpty) {
      return ToolResult.empty(
        'No sample stock matches "$filter".',
        freshness: fetched.freshness,
      );
    }

    // Zero-quantity lines are kept rather than filtered out. "CardioMax: 0" is
    // the answer to "do I have CardioMax"; dropping the row would leave the rep
    // unable to tell out-of-stock from not-carried.
    final total = lines.fold<int>(
      0,
      (sum, row) => sum + (toolInt(row, const ['quantity', 'onHand', 'available']) ?? 0),
    );

    return ToolResult(
      summary: '$total unit${total == 1 ? '' : 's'} across '
          '${lines.length} line${lines.length == 1 ? '' : 's'} on this device.',
      truncated: lines.length > toolRowCap,
      rows: lines.take(toolRowCap).map((row) {
        final qty = toolInt(row, const ['quantity', 'onHand', 'available']) ?? 0;
        final batch = toolString(row, const ['batchNo', 'batch']);
        return ToolRow(
          id: toolString(row, const ['id', 'productId']),
          title: toolString(row, const ['productName', 'product', 'name']) ?? 'Product',
          subtitle: batch == null ? null : 'Batch $batch',
          trailing: '$qty',
        );
      }).toList(),
    );
  }
}

/// Today's planned stops.
class TodaysPlanTool implements AgentTool {
  @override
  String get name => 'todays_plan';

  @override
  String get description =>
      'My plan for today — who I am meant to see, my beat, what is left to do.';

  @override
  List<ToolParam> get params => const [];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    // Either module may hold the day depending on which screen last synced, so
    // both are tried rather than assuming one. `/daily-plan` is the fallback
    // when neither has been opened — which, since the plan is not in the
    // bootstrap snapshot, is the normal case rather than the exception.
    //
    // The endpoint forces `repId` to the caller for MRs and only honours a
    // passed `repId` for managers and admins, so asking for no rep is asking
    // for one's own day.
    //
    // `plannedStops` is named explicitly: the body also carries
    // `completedVisits`, and answering "where am I supposed to be" with the
    // stops already done would be a different question, answered confidently.
    var fetched = await ctx.rows('daily_plan');
    if (fetched.rows.isEmpty) fetched = await ctx.rows('tour_plan');
    if (fetched.rows.isEmpty) {
      fetched = await ctx.rows(
        'daily_plan',
        path: '/daily-plan',
        query: {'date': toolIsoDay(ctx.now)},
        key: 'plannedStops',
      );
    }
    final stops = fetched.rows;

    if (stops.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: "today's plan",
        cachedMessage: 'I have no plan cached for today on this device.',
      );
    }

    const doneStates = {'completed', 'done', 'visited'};
    final done = stops.where((s) {
      final status = toolString(s, const ['status'])?.toLowerCase();
      return status != null && doneStates.contains(status);
    }).length;
    final remaining = stops.length - done;

    return ToolResult(
      summary: remaining == 0
          ? 'All ${stops.length} planned stops are done.'
          : '$remaining of ${stops.length} planned stops still to go.',
      truncated: stops.length > toolRowCap,
      rows: stops.take(toolRowCap).map((s) {
        return ToolRow(
          id: toolString(s, const ['id']),
          title: toolString(s, const ['name', 'doctorName', 'customerName']) ?? 'Stop',
          subtitle: toolString(s, const ['visitType', 'type']),
          trailing: toolString(s, const ['status']),
        );
      }).toList(),
    );
  }
}

/// Expense claims on this device.
class ExpenseSummaryTool implements AgentTool {
  @override
  String get name => 'expense_summary';

  @override
  String get description =>
      'My expenses — what I have claimed, what is pending approval, TA DA totals.';

  @override
  List<ToolParam> get params => const [
        ToolParam(
          name: 'days',
          description: 'Window in days, counting back from today. Defaults to 30.',
          type: ToolParamType.integer,
        ),
      ];

  @override
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args) async {
    final days = toolArgInt(args, 'days', fallback: 30);
    // Inclusive of today, matching every other window in the tool layer.
    final cutoff = toolStartOfDay(ctx.now).subtract(Duration(days: days - 1));

    // `/expenses` runs `repScopeWhere`, so a rep gets their own claims, a
    // manager their team's, and neither has to be told which they are. The date
    // window is passed to the server as well as applied here, so a long history
    // is not pulled down to be thrown away.
    final fetched = await ctx.rows(
      'expenses',
      path: '/expenses',
      query: {'from': toolIsoDay(cutoff), 'limit': 100},
    );
    final claims = fetched.rows.where((e) {
      final when = toolDate(e, const ['date', 'expenseDate', 'createdAt']);
      return when != null && !when.isBefore(cutoff);
    }).toList();

    if (claims.isEmpty) {
      return emptyFor(
        fetched.freshness,
        subject: 'your expense claims',
        cachedMessage: 'No expense claims on this device in the last $days days.',
      );
    }

    var total = 0;
    var pending = 0;
    for (final claim in claims) {
      total += toolInt(claim, const ['amount', 'total']) ?? 0;
      if (toolString(claim, const ['status'])?.toLowerCase() == 'pending') pending += 1;
    }

    return ToolResult(
      // Whole rupees: a claim total on a phone is read, not reconciled, and the
      // paise are noise. The expense screen remains the place for exact figures.
      summary: pending > 0
          ? '₹$total claimed in the last $days days, $pending still pending approval.'
          : '₹$total claimed in the last $days days.',
      truncated: claims.length > toolRowCap,
      rows: claims.take(toolRowCap).map((claim) {
        final when = toolDate(claim, const ['date', 'expenseDate']);
        return ToolRow(
          id: toolString(claim, const ['id']),
          title: toolString(claim, const ['category', 'head']) ?? 'Expense',
          subtitle: [
            if (when != null) toolDayLabel(when),
            toolString(claim, const ['status']),
          ].whereType<String>().join(' · '),
          trailing: '₹${toolInt(claim, const ['amount', 'total']) ?? 0}',
        );
      }).toList(),
    );
  }
}
