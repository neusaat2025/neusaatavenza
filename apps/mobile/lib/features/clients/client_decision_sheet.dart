import 'package:flutter/material.dart';

import '../../core/api/api_failure.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/unsaved_changes_guard.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/territory_picker.dart';
import 'client_fields.dart';

/// Taking one action on a client change request.
///
/// Split from the review sheet, and not for tidiness. Flutter's
/// `BottomSheet._handleDragEnd` calls `Navigator.pop` directly and never
/// consults `PopScope`, so a sheet you can flick away cannot also protect what
/// you have typed into it — the gesture people actually use is the one that
/// bypasses the guard. The review sheet is therefore read-only and freely
/// draggable, and everything you type lives here instead, where the sheet is
/// pinned open and asks before discarding.
///
/// It doubles as the confirmation. A separate "Approve this request?" dialog
/// asked the question in one place and collected the reason in another; here the
/// reason, the reviewer and the decision are the same step.
class ClientDecisionSheet extends StatefulWidget {
  const ClientDecisionSheet({
    required this.action,
    required this.actionLabel,
    required this.request,
    required this.editable,
    required this.onSubmit,
    super.key,
  });

  final String action;
  final String actionLabel;
  final Map<String, dynamic> request;

  /// Whether this action rewrites the proposal — resubmit and copy do, every
  /// decision an approver takes does not.
  final bool editable;
  final Future<void> Function(ClientDecision decision) onSubmit;

  /// Collect a decision, or null if the person backed out.
  static Future<bool?> show(
    BuildContext context, {
    required String action,
    required String actionLabel,
    required Map<String, dynamic> request,
    required bool editable,
    required Future<void> Function(ClientDecision decision) onSubmit,
  }) =>
      showModalBottomSheet<bool>(
        context: context,
        useRootNavigator: true,
        isScrollControlled: true,
        useSafeArea: true,
        // Pinned. This sheet holds typed work, and a drag dismiss would take it
        // without asking — see the class comment.
        enableDrag: false,
        backgroundColor: Colors.transparent,
        builder: (_) => ClientDecisionSheet(
          action: action,
          actionLabel: actionLabel,
          request: request,
          editable: editable,
          onSubmit: onSubmit,
        ),
      );

  @override
  State<ClientDecisionSheet> createState() => _ClientDecisionSheetState();
}

/// What the reviewer decided, ready to send.
class ClientDecision {
  const ClientDecision({required this.comment, this.approverId, this.proposed});

  final String comment;
  final String? approverId;

  /// Present only when the action rewrites the proposal.
  final Map<String, dynamic>? proposed;
}

class _ClientDecisionSheetState extends State<ClientDecisionSheet> {
  final _comment = TextEditingController();
  final _commentFocus = FocusNode();
  bool _commentAttempted = false;
  final _fields = <String, TextEditingController>{};
  late final Map<String, dynamic> _draft =
      Map<String, dynamic>.from(widget.request['proposed'] as Map? ?? {});
  List<({String title, List<String> keys})> _groups = const [];
  String? _approver;
  bool _submitting = false;
  String? _submitError;

  /// Actions that send work back or move it to somebody else, and so have to
  /// carry a reason. Approving needs no explanation; refusing always does.
  static const _needsComment = {'reject', 'return', 'escalate', 'assign'};

  bool get _requiresComment => _needsComment.contains(widget.action);
  bool get _requiresApprover => widget.action == 'assign';

  @override
  void initState() {
    super.initState();
    if (widget.editable) {
      // Only the columns a person is meant to type into, in the order the
      // review sheet reads them. Iterating the raw draft put a text field on
      // the primary key, the tenant id, the row version and the timestamps.
      _groups = editableClientFieldGroups(_draft);
      for (final group in _groups) {
        for (final key in group.keys) {
          if (_draft[key] is bool) continue;
          _fields[key] =
              TextEditingController(text: _draft[key]?.toString() ?? '');
        }
      }
    }
  }

  @override
  void dispose() {
    _comment.dispose();
    _commentFocus.dispose();
    for (final c in _fields.values) {
      c.dispose();
    }
    super.dispose();
  }

  /// What this action will do, in a sentence, before it is done.
  String get _consequence => switch (widget.action) {
        'approve' =>
          'The proposed details are published to the client record immediately.',
        'reject' => 'The request is closed. Nothing is published.',
        'return' =>
          'The request goes back to the person who filed it, with your reason.',
        'withdraw' => 'Your request is closed. Nothing is published.',
        'resubmit' => 'Your updated proposal goes back for approval.',
        'escalate' => 'The request moves one level up the reporting line.',
        'assign' => 'The request moves to the reviewer you name.',
        'copy' => 'A new request is opened from these details.',
        _ => 'This decision is recorded in the request history.',
      };

  bool get _dirty =>
      _comment.text.trim().isNotEmpty ||
      _fields.entries.any((e) => e.value.text != (_draft[e.key]?.toString() ?? ''));

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final navigator = Navigator.of(context);
        if (_dirty &&
            !await confirmDiscard(
              context,
              title: 'Discard this decision?',
              message: 'What you have written here has not been sent yet.',
            )) {
          return;
        }
        navigator.pop();
      },
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: widget.editable ? 0.9 : 0.6,
        minChildSize: 0.4,
        maxChildSize: 0.95,
        builder: (context, controller) => Material(
          color: theme.colorScheme.surface,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
          clipBehavior: Clip.antiAlias,
          child: ListView(
            controller: controller,
            padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
                AppSpacing.lg + sheetBottomInset(context)),
            children: [
              Text(widget.actionLabel, style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.xs),
              Text(
                _consequence,
                style: AppTextStyles.bodySm
                    .copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.lg),

              if (_submitError != null) ...[
                Semantics(
                  liveRegion: true,
                  child: Container(
                    padding: const EdgeInsets.all(AppSpacing.md),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.errorContainer,
                      borderRadius: BorderRadius.circular(AppRadius.md),
                    ),
                    child: Text(_submitError!, style: TextStyle(color: theme.colorScheme.onErrorContainer)),
                  ),
                ),
                const SizedBox(height: AppSpacing.md),
              ],

              if (widget.editable) ...[
                // Grouped the same way the review reads the record, so a
                // submitter fixing what came back is looking at the same
                // arrangement of fields the approver commented on.
                for (final group in _groups) ...[
                  Text(
                    group.title.toUpperCase(),
                    style: AppTextStyles.overline
                        .copyWith(color: theme.colorScheme.onSurfaceVariant),
                  ),
                  const SizedBox(height: AppSpacing.sm),
                  for (final key in group.keys)
                    if (_draft[key] is bool)
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(fieldLabel(key), style: AppTextStyles.bodySm),
                        value: _draft[key] == true,
                        onChanged: (v) => setState(() => _draft[key] = v),
                      )
                    else
                      Padding(
                        padding: const EdgeInsets.only(bottom: AppSpacing.md),
                        child: TextField(
                          controller: _fields[key],
                          keyboardType: _draft[key] is num
                              ? TextInputType.number
                              : null,
                          decoration: InputDecoration(
                              labelText: fieldLabel(key), isDense: true),
                        ),
                      ),
                  const SizedBox(height: AppSpacing.sm),
                ],
                Text(
                  'TERRITORY',
                  style: AppTextStyles.overline
                      .copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
                const SizedBox(height: AppSpacing.sm),
                TerritoryPicker(
                  value: _draft['territoryId']?.toString(),
                  onChanged: (v) => setState(() {
                    _draft['territoryId'] = v;
                    _draft['orgPlacement'] = null;
                  }),
                ),
                const SizedBox(height: AppSpacing.lg),
              ],

              if (_requiresApprover) ...[
                DropdownButtonFormField<String>(
                  initialValue: _approver,
                  decoration: const InputDecoration(labelText: 'Reviewer'),
                  items: [
                    for (final c in (widget.request['candidates'] as List? ?? const []))
                      DropdownMenuItem(
                        value: c['id'].toString(),
                        child: Text(c['name'].toString()),
                      ),
                  ],
                  onChanged: (v) => setState(() => _approver = v),
                ),
                const SizedBox(height: AppSpacing.md),
              ],

              TextField(
                controller: _comment,
                focusNode: _commentFocus,
                maxLength: 2000,
                maxLines: 3,
                autofocus: _requiresComment,
                onChanged: (value) => setState(() {
                  if (value.trim().isNotEmpty) _commentAttempted = false;
                }),
                decoration: InputDecoration(
                  labelText: _requiresComment ? 'Reason / comment *' : 'Comment (optional)',
                  errorText: _commentAttempted && _comment.text.trim().isEmpty
                      ? 'Reason or comment is required'
                      : null,
                  helperText: _requiresComment
                      ? 'The person who filed this will read it'
                      : null,
                ),
              ),
              const SizedBox(height: AppSpacing.md),

              Row(
                children: [
                  Expanded(
                    child: PrButton(
                      'Cancel',
                      variant: PrButtonVariant.secondary,
                      // Routed through the same PopScope as the drag, so backing
                      // out asks about unsent text exactly once, however it is
                      // done.
                      onPressed: () => Navigator.of(context).maybePop(),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.md),
                  Expanded(
                    child: PrButton(
                      widget.actionLabel,
                      variant: widget.action == 'reject'
                          ? PrButtonVariant.destructive
                          : PrButtonVariant.primary,
                      loading: _submitting,
                      onPressed: (!_submitting && (!_requiresApprover || _approver != null))
                          ? () async {
                              if (_requiresComment && _comment.text.trim().isEmpty) {
                                setState(() => _commentAttempted = true);
                                _commentFocus.requestFocus();
                                return;
                              }
                              final decision = ClientDecision(
                                  comment: _comment.text.trim(),
                                  approverId: _approver,
                                  proposed: widget.editable ? _collect() : null,
                                );
                              setState(() {
                                _submitting = true;
                                _submitError = null;
                              });
                              try {
                                await widget.onSubmit(decision);
                                if (!mounted) return;
                                Navigator.of(this.context).pop(true);
                              } catch (error) {
                                if (mounted) {
                                  setState(() {
                                  _submitting = false;
                                  _submitError = ApiFailure.from(error).userMessage;
                                  });
                                }
                              }
                            }
                          : null,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// Fold the edited text back into the proposal, keeping each field's original
  /// type so a number does not silently become a string on the way out.
  Map<String, dynamic> _collect() {
    final out = Map<String, dynamic>.from(_draft);
    for (final entry in _fields.entries) {
      final original = _draft[entry.key];
      final text = entry.value.text;
      out[entry.key] = original is num ? num.tryParse(text) : text;
    }
    return out;
  }
}
