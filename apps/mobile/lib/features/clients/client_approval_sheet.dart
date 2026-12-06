import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/proposed_location_map.dart';
import 'client_decision_sheet.dart';
import 'client_fields.dart';

/// Reviewing one client change request.
///
/// A bottom sheet rather than a panel appended to the bottom of the list, which
/// is what this used to be: tapping a row rendered the review below every other
/// row, so deciding a request meant scrolling past the queue to reach it and
/// scrolling back to find the next one. The same sheet the client directory
/// uses for a record — a grabber, a flick down to dismiss, capped so the list
/// stays visible behind as context.
///
/// **Both sides of the request open this same sheet**, which is the constraint
/// that shapes it. A rep sees their own submission and needs to know what was
/// asked of them and who has it; the approver sees the same request and needs
/// enough to decide. Rather than two screens that drift apart, the header states
/// which side you are on, and the actions are whatever the server says you may
/// do — `permittedActions` is already computed per person, so the sheet never
/// has to guess.
class ClientApprovalSheet extends StatefulWidget {
  const ClientApprovalSheet({
    required this.request,
    required this.onAct,
    super.key,
  });

  /// The full detail payload from `/client-change-requests/:id`.
  final Map<String, dynamic> request;

  /// Runs an action, completing when the request has been sent.
  ///
  /// Awaited, so this sheet can show its own progress. It deliberately does not
  /// take the caller's loading flag: the sheet is a separate route that never
  /// rebuilds when the screen behind it does, so a flag read at construction
  /// time is frozen for the life of the sheet. It was opened while the screen
  /// was still fetching the request, which left every button spinning and
  /// unusable for good.
  final Future<void> Function(
    String action,
    Map<String, dynamic> draft,
    String comment,
    String? approverId,
  ) onAct;

  static Future<void> show(
    BuildContext context, {
    required Map<String, dynamic> request,
    required Future<void> Function(String, Map<String, dynamic>, String, String?) onAct,
  }) =>
      showModalBottomSheet<void>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        useSafeArea: true,
        // Transparent so the sheet's own rounded surface is what is dragged.
        backgroundColor: Colors.transparent,
        builder: (_) => ClientApprovalSheet(request: request, onAct: onAct),
      );

  @override
  State<ClientApprovalSheet> createState() => _ClientApprovalSheetState();
}

class _ClientApprovalSheetState extends State<ClientApprovalSheet> {
  static const _labels = {
    'approve': 'Approve',
    'reject': 'Reject',
    'return': 'Return for changes',
    'withdraw': 'Withdraw',
    'resubmit': 'Resubmit',
    'escalate': 'Escalate one level',
    'assign': 'Assign reviewer',
    'copy': 'Copy as new submission',
    'pending': 'Awaiting approval',
    'returned': 'Returned for changes',
    'approved': 'Approved',
    'rejected': 'Rejected',
    'withdrawn': 'Withdrawn',
  };

  String _label(String value) =>
      _labels[value] ??
      value
          .replaceAllMapped(RegExp(r'([a-z])([A-Z])'), (m) => '${m[1]} ${m[2]}')
          .replaceFirstMapped(RegExp('^.'), (m) => m[0]!.toUpperCase());

  Map<String, dynamic> get _proposed =>
      Map<String, dynamic>.from(
          (widget.request['reviewProposed'] ?? widget.request['proposed']) as Map? ?? {});

  Map<String, dynamic> get _current => Map<String, dynamic>.from(
      (widget.request['current'] ?? widget.request['original']) as Map? ?? {});

  List<String> get _actions =>
      (widget.request['permittedActions'] as List? ?? const []).cast<String>();

  /// Whether this person may rewrite the proposal before sending it on.
  ///
  /// Only the submitter, and only while it is back with them: an approver who
  /// disagrees returns it rather than editing it, so the person accountable for
  /// the record is the one who wrote it.
  bool get _editable => _actions.contains('resubmit') || _actions.contains('copy');

  bool get _isNew => widget.request['operation'] == 'create';

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.9,
      minChildSize: 0.4,
      maxChildSize: 0.95,
      builder: (context, controller) => Material(
        color: theme.colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: ListView(
          controller: controller,
          padding: EdgeInsets.zero,
          children: [
            _grabber(theme),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.lg),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _header(theme),
                  const SizedBox(height: AppSpacing.md),
                  _standing(theme),
                  const SizedBox(height: AppSpacing.lg),
                  ..._locationSection(theme),
                  _changes(theme),
                  if (_actions.isNotEmpty) ..._decision(theme),
                  const SizedBox(height: AppSpacing.xl),
                  _history(theme),
                  // A modal sheet is laid out against the screen and does not
                  // shrink when the keyboard opens the way a Scaffold body
                  // does, so this padding is the only thing keeping the comment
                  // field and the decision buttons above it. `sheetBottomInset`
                  // is the keyboard or the navigation bar, whichever is taller,
                  // so the last row clears both.
                  SizedBox(height: AppSpacing.xl + sheetBottomInset(context)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _grabber(ThemeData theme) => Center(
        child: Container(
          width: 40,
          height: 4,
          margin: const EdgeInsets.symmetric(vertical: AppSpacing.md),
          decoration: BoxDecoration(
            color: theme.dividerColor,
            borderRadius: BorderRadius.circular(AppRadius.full),
          ),
        ),
      );

  Widget _header(ThemeData theme) {
    final name = _proposed['name']?.toString() ?? widget.request['clientType'].toString();
    final status = widget.request['status'].toString();

    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(name, style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text(
                '${_label(widget.request['clientType'].toString())} · '
                '${_isNew ? 'New client' : 'Edit'} · ${widget.request['reference']}',
                style: AppTextStyles.bodySm
                    .copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ],
          ),
        ),
        const SizedBox(width: AppSpacing.sm),
        PrBadge(_label(status), tone: _tone(status)),
      ],
    );
  }

  PrBadgeTone _tone(String status) => switch (status) {
        'approved' => PrBadgeTone.success,
        'rejected' => PrBadgeTone.danger,
        'returned' => PrBadgeTone.warning,
        'withdrawn' => PrBadgeTone.neutral,
        _ => PrBadgeTone.info,
      };

  /// Who is waiting on whom, said in a sentence rather than left to be inferred
  /// from two names either side of an arrow.
  ///
  /// This is the one place the sheet reads differently depending on who opened
  /// it, and it is deliberately the *first* thing under the title: the question
  /// both sides open this with is "is this mine to do something about".
  Widget _standing(ThemeData theme) {
    final mine = _actions.contains('approve') || _actions.contains('reject');
    final waiting = widget.request['status'] == 'pending';
    final workflow = widget.request['workflow'] is Map ? Map<String, dynamic>.from(widget.request['workflow'] as Map) : const <String, dynamic>{};
    final approver = workflow['holder'] is Map
        ? Map<String, dynamic>.from(workflow['holder'] as Map)['name']?.toString()
        : widget.request['approverName']?.toString();
    final submitter = widget.request['submitterName']?.toString() ?? 'A colleague';

    final (String text, IconData icon, Color colour) = switch (true) {
      _ when mine && waiting => (
          'Waiting on you. $submitter submitted this for your approval.',
          Icons.pending_actions_outlined,
          AppColors.brand500,
        ),
      _ when _actions.contains('resubmit') => (
          'Returned to you for changes. Update it and send it back.',
          Icons.undo_rounded,
          AppColors.warning,
        ),
      _ when waiting => (
          'Waiting on ${approver ?? 'an administrator'}. You will be told when it is decided.',
          Icons.schedule_outlined,
          theme.colorScheme.onSurfaceVariant,
        ),
      _ => (
          'Decided by ${approver ?? 'an administrator'}. No action is needed.',
          Icons.check_circle_outline,
          theme.colorScheme.onSurfaceVariant,
        ),
    };

    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: colour.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Row(
        children: [
          Icon(icon, size: 20, color: colour),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Text(text, style: AppTextStyles.bodySm.copyWith(color: colour)),
          ),
        ],
      ),
    );
  }

  List<Widget> _locationSection(ThemeData theme) {
    final map = ProposedLocationMap.from(
      _proposed,
      current: _isNew ? null : _current,
      height: 190,
    );
    if (map == null) return const [];
    return [
      const Text('Location', style: AppTextStyles.headingSm),
      const SizedBox(height: AppSpacing.sm),
      map,
      const SizedBox(height: AppSpacing.lg),
    ];
  }

  /// What this request says about the client, grouped for reading.
  ///
  /// The record arrives as a full database row — around thirty columns for a
  /// doctor, most of them null on any given record — so it is filtered and
  /// grouped by `client_fields.dart` before it gets here. What is left is short
  /// enough to read in one pass, which is the point: an approver who has to
  /// expand a list of "30 fields" to find the one that moved is not reviewing
  /// anything.
  ///
  /// Changed fields are not hoisted out of their groups. An address that gained
  /// a pincode belongs beside the rest of the address, not in a separate diff
  /// block that leaves the reviewer to reassemble it — the group is the context
  /// that makes the change judgeable. The count in the section title says how
  /// many there are, and each one carries its own marker.
  Widget _changes(ThemeData theme) {
    final serverChanges = (widget.request['changes'] as List? ?? const [])
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList();
    final groups = serverChanges.isEmpty
        ? groupClientFields(proposed: _proposed, current: _current, isNew: _isNew)
        : _serverChangeGroups(serverChanges);
    final changes = changedFieldCount(groups);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Text(
              _isNew ? 'Proposed details' : 'Details',
              style: AppTextStyles.headingSm,
            ),
            if (!_isNew) ...[
              const SizedBox(width: AppSpacing.sm),
              PrBadge(
                changes == 0
                    ? 'No changes'
                    : '$changes change${changes == 1 ? '' : 's'}',
                tone: changes == 0 ? PrBadgeTone.neutral : PrBadgeTone.warning,
              ),
            ],
          ],
        ),
        const SizedBox(height: AppSpacing.sm),
        if (groups.isEmpty)
          Text(
            'This request carries no details.',
            style: AppTextStyles.bodySm
                .copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
        for (final group in groups) _group(theme, group),
      ],
    );
  }

  List<ClientFieldGroup> _serverChangeGroups(List<Map<String, dynamic>> rows) {
    final grouped = <String, List<ClientField>>{};
    for (final row in rows) {
      final title = row['group']?.toString() ?? 'Other details';
      (grouped[title] ??= []).add(ClientField(
        key: row['key']?.toString() ?? '',
        label: row['label']?.toString() ?? 'Field',
        value: showFieldValue(row['proposed']),
        previous: row['changed'] == true ? showFieldValue(row['previous']) : null,
        changed: row['changed'] == true,
      ));
    }
    return [for (final entry in grouped.entries) ClientFieldGroup(title: entry.key, fields: entry.value)];
  }

  Widget _group(ThemeData theme, ClientFieldGroup group) => Padding(
        padding: const EdgeInsets.only(bottom: AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              group.title.toUpperCase(),
              style: AppTextStyles.overline
                  .copyWith(color: theme.colorScheme.onSurfaceVariant),
            ),
            const SizedBox(height: AppSpacing.xs),
            Container(
              decoration: BoxDecoration(
                color: theme.colorScheme.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(AppRadius.md),
              ),
              clipBehavior: Clip.antiAlias,
              child: Column(
                children: [
                  for (var i = 0; i < group.fields.length; i++) ...[
                    if (i > 0) Divider(height: 1, color: theme.dividerColor),
                    _field(theme, group.fields[i]),
                  ],
                ],
              ),
            ),
          ],
        ),
      );

  /// One label and its value, side by side.
  ///
  /// Label left, value right, on one line where it fits: a column of aligned
  /// labels can be skimmed for the field you came to check, which a stack of
  /// label-above-value blocks cannot. A changed row is tinted and keeps the
  /// published value struck through directly beneath the proposed one, because
  /// the two only mean anything read together.
  Widget _field(ThemeData theme, ClientField field) => Container(
        color: field.changed
            ? AppColors.warning.withValues(alpha: 0.08)
            : Colors.transparent,
        padding: const EdgeInsets.symmetric(
            horizontal: AppSpacing.md, vertical: AppSpacing.sm),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
              width: 116,
              child: Text(
                field.label,
                style: AppTextStyles.labelSm
                    .copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  if (field.previous != null)
                    Text(
                      field.previous!,
                      textAlign: TextAlign.end,
                      style: AppTextStyles.bodySm.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                        decoration: TextDecoration.lineThrough,
                      ),
                    ),
                  Text(
                    field.value,
                    textAlign: TextAlign.end,
                    style: AppTextStyles.bodyMd.copyWith(
                      fontWeight:
                          field.changed ? FontWeight.w600 : FontWeight.w400,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      );

  /// The actions this person may take, and nothing they can type.
  ///
  /// Every field the decision needs — the reason, the reviewer, an edited
  /// proposal — lives in `ClientDecisionSheet`, which opens pinned. Flutter
  /// pops a draggable sheet without consulting `PopScope`, so anything typed
  /// here would be thrown away by the very gesture this sheet exists to
  /// support.
  List<Widget> _decision(ThemeData theme) => [
        const SizedBox(height: AppSpacing.lg),
        Text(
          _actions.contains('approve') ? 'Your decision' : 'What you can do',
          style: AppTextStyles.headingSm,
        ),
        const SizedBox(height: AppSpacing.sm),
        Wrap(
          spacing: AppSpacing.sm,
          runSpacing: AppSpacing.sm,
          children: [
            for (final action in _actions)
              PrButton(
                _label(action),
                variant: switch (action) {
                  'approve' || 'resubmit' => PrButtonVariant.primary,
                  'reject' => PrButtonVariant.destructive,
                  _ => PrButtonVariant.secondary,
                },
                onPressed: () => _decide(action),
              ),
          ],
        ),
      ];

  /// Collect the decision, then hand it to the caller to send.
  Future<void> _decide(String action) async {
    final completed = await ClientDecisionSheet.show(
      context,
      action: action,
      actionLabel: _label(action),
      request: widget.request,
      // Only the submitter rewrites a proposal. An approver who disagrees
      // returns it, so the person accountable for the record is the one who
      // wrote it.
      editable: _editable && (action == 'resubmit' || action == 'copy'),
      onSubmit: (decision) => widget.onAct(
        action,
        decision.proposed ?? _proposed,
        decision.comment,
        decision.approverId,
      ),
    );
    if (completed == true && mounted) Navigator.of(context).pop();
  }

  Widget _history(ThemeData theme) {
    final entries = (widget.request['history'] as List? ?? const []);
    if (entries.isEmpty) return const SizedBox.shrink();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text('History', style: AppTextStyles.headingSm),
        const SizedBox(height: AppSpacing.sm),
        for (final entry in entries) _historyEntry(theme, Map<String, dynamic>.from(entry as Map)),
      ],
    );
  }

  Widget _historyEntry(ThemeData theme, Map<String, dynamic> entry) {
    // The comment column carries a JSON snapshot for machine-written entries
    // and plain text for the rest, so both shapes have to be survivable.
    Map<String, dynamic> snapshot = {};
    var text = entry['comment']?.toString() ?? '';
    try {
      snapshot = Map<String, dynamic>.from(jsonDecode(text) as Map);
      text = snapshot['text']?.toString() ?? '';
    } catch (_) {
      // Plain text: keep it as written.
    }

    final when = DateTime.tryParse(entry['createdAt']?.toString() ?? '');

    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 8,
            height: 8,
            margin: const EdgeInsets.only(top: 6, right: AppSpacing.md),
            decoration: BoxDecoration(
              color: theme.colorScheme.onSurfaceVariant,
              shape: BoxShape.circle,
            ),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '${_label(entry['action']?.toString() ?? '')} · ${entry['actorName'] ?? ''}',
                  style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600),
                ),
                if (when != null)
                  Text(
                    DateFormat.yMMMd().add_jm().format(when.toLocal()),
                    style: AppTextStyles.bodySm
                        .copyWith(color: theme.colorScheme.onSurfaceVariant),
                  ),
                if (text.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: AppSpacing.xs),
                    child: Text(text, style: AppTextStyles.bodySm),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
