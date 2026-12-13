import 'dart:io';
import 'package:image_picker/image_picker.dart';
import '../../core/rbac/permissions.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:pdfx/pdfx.dart';

import '../../core/api/expenses_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../auth/auth_notifier.dart';


import '../../shared/widgets/unsaved_changes_guard.dart';
import 'expense_category_label.dart';
final _inr = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);

PrBadgeTone expenseStatusTone(ExpenseStatus s) => switch (s) {
      ExpenseStatus.approved => PrBadgeTone.success,
      ExpenseStatus.rejected => PrBadgeTone.danger,
      ExpenseStatus.pending => PrBadgeTone.warning,
      ExpenseStatus.withdrawn => PrBadgeTone.neutral,
    };

Color expenseStatusColor(ExpenseStatus s) => switch (s) {
      ExpenseStatus.approved => AppColors.success,
      ExpenseStatus.rejected => AppColors.danger,
      ExpenseStatus.pending => AppColors.warning,
      ExpenseStatus.withdrawn => AppColors.textMutedLight,
    };

/// One claim: read it, view its receipt, decide on it, or edit your own.
class ExpenseDetailSheet extends ConsumerStatefulWidget {
  const ExpenseDetailSheet({required this.expense, super.key});
  final Expense expense;

  @override
  ConsumerState<ExpenseDetailSheet> createState() => _ExpenseDetailSheetState();
}

class _ExpenseDetailSheetState extends ConsumerState<ExpenseDetailSheet> {
  bool _busy = false;
  bool _editing = false;
  String? _error;
  File? _newReceipt;

  final _comment = TextEditingController();
  late final TextEditingController _amount =
      TextEditingController(text: widget.expense.amount.toStringAsFixed(0));
  late final TextEditingController _notes =
      TextEditingController(text: widget.expense.notes ?? '');
  late String _category = widget.expense.category.toLowerCase();
  late DateTime _date = widget.expense.date;

  static const _categories = [
    'travel_fares', 'meals', 'lodging', 'samples', 'entertainment', 'misc'
  ];

  @override
  void dispose() {
    _comment.dispose();
    _amount.dispose();
    _notes.dispose();
    super.dispose();
  }

  bool get _canApprove {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    final hasReviewerRole =
        (ref.watch(permissionsProvider).valueOrNull?.can('expenses',AccessLevel.full)??false) || (widget.expense.approvalRoute != null && const ['manager','admin','super_admin'].contains(user?.role));
    return hasReviewerRole &&
        user?.id != null &&
        widget.expense.currentApproverId == user!.id &&
        widget.expense.repId != user.id;
  }

  bool get _isOwn {
    final id = ref.watch(authNotifierProvider).valueOrNull?.user?.id;
    return id != null && widget.expense.repId == id;
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _run(Future<void> Function() action, String success) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
      if (mounted) {
        Navigator.of(context).pop(true);
        showAppSnack(context, success);
      }
    } catch (e) {
      if (mounted) setState(() => _error = _reason(e, 'Could not complete that action'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _saveEdit() async {
    final parsed = double.tryParse(_amount.text.trim());
    if (parsed == null || parsed <= 0) {
      setState(() => _error = 'Enter an amount above zero.');
      return;
    }
    if (parsed > ExpensesApi.maxClaimAmount) {
      // Mirrors the API's cap so the 400 never happens.
      setState(() => _error = 'A single claim cannot exceed ₹1,00,000.');
      return;
    }
    if (_category == 'travel_fares' && (_notes.text.trim().isEmpty || (_newReceipt == null && !widget.expense.hasReceipt))) {
      setState(() => _error = 'Attach a receipt and enter the business purpose.');
      return;
    }
    await _run(
      () async {
        final api = ref.read(expensesApiProvider);
        final receipt = _newReceipt == null ? null : await api.uploadReceipt(_newReceipt!);
        await api.edit(
            widget.expense.id,
            receiptUrl: receipt,
            resubmit: !widget.expense.isPending,
            expectedRevision: widget.expense.revision,
            category: _category,
            amount: parsed,
            date: _date,
            notes: _notes.text.trim(),
          );
      },
      widget.expense.isPending ? 'Claim updated' : 'Claim resubmitted',
    );
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final e = widget.expense;

    return UnsavedChangesGuard(
        controllers: [_comment, _amount, _notes],
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(_editing ? 'Edit claim' : _inr.format(e.amount),
                            style: AppTextStyles.headingLg),
                        Text(
                          '${expenseCategoryLabel(e.category.toLowerCase())}'
                          ' · ${DateFormat('d MMM yyyy').format(e.date)}',
                          style: AppTextStyles.bodySm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                      ],
                    ),
                  ),
                  PrBadge(e.needsInformation ? 'More information needed' : e.status.label, tone: expenseStatusTone(e.status)),
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              Flexible(
                child: SingleChildScrollView(
                  child: _editing ? _editForm(scheme) : _view(e, scheme),
                ),
              ),
              if (_canApprove && e.isPending && !_editing) ...[
                const SizedBox(height: AppSpacing.md),
                TextField(
                  controller: _comment,
                  maxLines: 2,
                  decoration: const InputDecoration(
                    labelText: 'Comment (required when requesting information)',
                    hintText: 'Shown to the rep with your decision',
                  ),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!,
                    style: AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              _actions(e),
            ],
          ),
        ),
      ),
      );
  }

  Widget _view(Expense e, ColorScheme scheme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (e.approvalRoute != null) ...[
            _sectionLabel('Approval sequence', scheme),
            for (final entry in (e.approvalRoute!['stages'] as List).asMap().entries)
              Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text('${entry.value['stage']}: ${entry.value['name']} - ${entry.key < e.approvalStage ? 'Completed' : entry.key == e.approvalStage && e.isPending ? 'Awaiting review' : 'Upcoming'}')),
            const SizedBox(height: AppSpacing.sm),
          ],
          if (e.approvalHistory.isNotEmpty) ExpansionTile(title: const Text('Approval history'), children: [
            for (final event in e.approvalHistory) ListTile(dense: true, title: Text('Revision ${event['revision']}: ${event['action']}'), subtitle: Text('${event['actorId'] ?? ''} | ${event['at'] ?? ''}\n${event['comment'] ?? ''}')),
          ]),
          if (e.payrollStatus != null) ...[
            _row(Icons.payments_outlined, 'HRMS delivery', '${e.payrollStatus!['status']} ${e.payrollStatus!['lastErrorCode'] ?? ''}'.replaceAll('_', ' '), scheme),
            if (e.payrollStatus!['financialState'] is Map) _row(Icons.account_balance_outlined, 'Payment status', '${e.payrollStatus!['financialState']['state'] ?? 'Awaiting allocation'}'.replaceAll('_', ' '), scheme),
          ],
          if (e.paymentLabel != null)
            _row(e.paymentHeld ? Icons.hourglass_empty : Icons.payments_outlined, 'Payment', e.paymentLabel!, scheme),
          if ((e.repName ?? '').isNotEmpty)
            _row(Icons.person_outline, 'Rep', e.repName!, scheme),
          if (e.doctorName != null)
            _row(
                Icons.medical_services_outlined,
                'Visit',
                [e.doctorName, e.city].whereType<String>().join(' · '),
                scheme),
          if (e.isAllowance)
            _row(
                Icons.route_outlined,
                'Travel allowance',
                [
                  if (e.distanceKm != null) '${e.distanceKm!.toStringAsFixed(0)} km',
                  if (e.ratePerKm != null) '@ ${_inr.format(e.ratePerKm)}/km',
                ].join(' '),
                scheme),
          if (e.submittedAt != null)
            _row(Icons.schedule_outlined, 'Submitted',
                DateFormat('d MMM yyyy · h:mm a').format(e.submittedAt!), scheme),
          if ((e.notes ?? '').isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            _sectionLabel('Notes', scheme),
            const SizedBox(height: 4),
            Text(e.notes!, style: AppTextStyles.bodySm),
          ],
          if ((e.approverComment ?? '').isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            _sectionLabel('Manager comment', scheme),
            const SizedBox(height: 4),
            Text(e.approverComment!, style: AppTextStyles.bodySm),
          ],
          if ((e.withdrawalReason ?? '').isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            _sectionLabel('Withdrawal reason', scheme),
            const SizedBox(height: 4),
            Text(e.withdrawalReason!, style: AppTextStyles.bodySm),
          ],
          const SizedBox(height: AppSpacing.md),
          _sectionLabel('Receipt', scheme),
          const SizedBox(height: 4),
          if (!e.hasReceipt)
            Text('No receipt attached.',
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
          else
            _ReceiptView(expense: e),
        ],
      );

  Widget _editForm(ColorScheme scheme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          DropdownButtonFormField<String>(
            initialValue: _category,
            decoration: const InputDecoration(labelText: 'Category'),
            items: [
              for (final c in [if(widget.expense.category=='travel')'travel',..._categories])
                DropdownMenuItem(
                    value: c,
                    child: Text(expenseCategoryLabel(c))),
            ],
            onChanged: _busy ? null : (v) => setState(() => _category = v ?? _category),
          ),
          const SizedBox(height: AppSpacing.sm),
          TextField(
            controller: _amount,
            enabled: !_busy,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))],
            decoration: const InputDecoration(labelText: 'Amount (₹)'),
            onChanged: (_) => setState(() => _error = null),
          ),
          const SizedBox(height: AppSpacing.sm),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.event_outlined),
            title: Text(DateFormat('d MMM yyyy').format(_date),
                style: AppTextStyles.bodyMd),
            subtitle: Text('Claim date',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            trailing: const Icon(Icons.chevron_right),
            onTap: _busy
                ? null
                : () async {
                    final now = DateTime.now();
                    final picked = await showDatePicker(
                      context: context,
                      initialDate: _date,
                      firstDate: DateTime(now.year - 1),
                      lastDate: now,
                    );
                    if (picked != null && mounted) setState(() => _date = picked);
                  },
          ),
          TextField(
            controller: _notes,
            enabled: !_busy,
            maxLines: 3,
            decoration: InputDecoration(labelText: _category == 'travel_fares' ? 'Business purpose *' : 'Notes'),
          ),
          const SizedBox(height: AppSpacing.sm),
          TextButton.icon(
            icon: const Icon(Icons.attach_file),
            label: Text(_newReceipt != null ? 'Replacement receipt attached' : 'Attach or replace receipt'),
            onPressed: _busy ? null : () async {
              final image = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 85);
              if (image != null && mounted) setState(() => _newReceipt = File(image.path));
            },
          ),
        ],
      );

  Widget _actions(Expense e) {
    if (_editing) {
      return Row(
        children: [
          Expanded(
            child: PrButton('Cancel',
                variant: PrButtonVariant.ghost,
                onPressed: _busy ? null : () => setState(() => _editing = false)),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            flex: 2,
            child: PrButton(e.isPending ? 'Save changes' : 'Resubmit', loading: _busy, onPressed: _saveEdit),
          ),
        ],
      );
    }

    // A manager decides; the owning rep edits — and only while pending.
    if (_canApprove && e.isPending) {
      return Column(mainAxisSize: MainAxisSize.min, children: [
        PrButton('Request more information', variant: PrButtonVariant.secondary, loading:_busy, onPressed:()=>_requestInformation(e)),
        const SizedBox(height: AppSpacing.sm),
        Row(children: [
          Expanded(
            child: PrButton('Reject',
                variant: PrButtonVariant.destructive,
                loading: _busy,
                onPressed: () => _run(
                      () => ref.read(expensesApiProvider).reject(e.id,
                          comment: _comment.text.trim()),
                      'Claim rejected',
                    )),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: PrButton('Approve',
                loading: _busy,
                onPressed: () => _run(
                      () => ref.read(expensesApiProvider).approve(e.id,
                          comment: _comment.text.trim()),
                      'Approval recorded; refresh to see the next stage',
                    )),
          ),
        ],
      )]);
    }

    if (_isOwn && e.isPending) {
      return Row(
        children: [
          Expanded(
            child: PrButton('Withdraw',
                variant: PrButtonVariant.destructive,
                onPressed: _busy ? null : () => _withdraw(e)),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            flex: 2,
            child: PrButton('Edit claim',
                icon: const Icon(Icons.edit_outlined, size: 16),
                onPressed: () => setState(() => _editing = true)),
          ),
        ],
      );
    }

    if (_isOwn && [ExpenseStatus.rejected, ExpenseStatus.withdrawn].contains(e.status)) {
      return PrButton('Revise and resubmit', onPressed: () => setState(() => _editing = true));
    }
    return PrButton('Close',
        variant: PrButtonVariant.secondary,
        fullWidth: true,
        onPressed: () => Navigator.of(context).pop(false));
  }

  Future<void> _requestInformation(Expense e) async {
    final comment=_comment.text.trim();
    if(comment.length<5){ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content:Text('Explain what information is needed in the comment (at least 5 characters).')));return;}
    await _run(()=>ref.read(expensesApiProvider).requestInformation(e.id,comment:comment),'Returned to employee for more information');
  }

  Future<void> _withdraw(Expense expense) async {
    final controller = TextEditingController();
    final reason = await showDialog<String>(context: context, builder: (dialogContext) => StatefulBuilder(
      builder: (context, update) => AlertDialog(
        title: const Text('Withdraw this claim?'),
        content: TextField(controller: controller, autofocus: true, maxLines: 3,
          decoration: const InputDecoration(labelText: 'Reason *'), onChanged: (_) => update(() {})),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext), child: const Text('Keep submitted')),
          FilledButton(onPressed: controller.text.trim().isEmpty ? null : () => Navigator.pop(dialogContext, controller.text.trim()), child: const Text('Withdraw')),
        ],
      ),
    ));
    controller.dispose();
    if (reason == null || !mounted) return;
    await _run(() => ref.read(expensesApiProvider).withdraw(expense.id, revision: expense.revision, reason: reason), 'Claim withdrawn');
  }

  Widget _sectionLabel(String text, ColorScheme scheme) => Text(
        text.toUpperCase(),
        style: AppTextStyles.labelSm.copyWith(
          fontWeight: FontWeight.w800,
          letterSpacing: 1.2,
          color: scheme.onSurfaceVariant,
        ),
      );

  Widget _row(IconData icon, String label, String value, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(bottom: AppSpacing.sm),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, size: 15, color: scheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label.toUpperCase(),
                      style: AppTextStyles.labelSm.copyWith(
                        letterSpacing: 0.8,
                        color: scheme.onSurfaceVariant,
                      )),
                  Text(value, style: AppTextStyles.bodySm),
                ],
              ),
            ),
          ],
        ),
      );
}

/// Renders an attached receipt.
///
/// `/expenses/:id/receipt` streams from tenant-private storage behind auth and
/// is scoped to the owning rep, so the bytes have to come through the
/// authenticated client rather than a plain image URL.
class _ReceiptView extends ConsumerStatefulWidget {
  const _ReceiptView({required this.expense});
  final Expense expense;

  @override
  ConsumerState<_ReceiptView> createState() => _ReceiptViewState();
}

class _ReceiptViewState extends ConsumerState<_ReceiptView> {
  /// Built once from the fetched bytes and reused. Creating it inside build()
  /// leaked a native document handle on every rebuild — and the sheet rebuilds
  /// on each keystroke in the comment field.
  PdfControllerPinch? _pdf;

  @override
  void dispose() {
    _pdf?.dispose();
    super.dispose();
  }

  PdfControllerPinch _controllerFor(Uint8List data) =>
      _pdf ??= PdfControllerPinch(document: PdfDocument.openData(data));

  @override
  Widget build(BuildContext context) {
    final expense = widget.expense;
    final scheme = Theme.of(context).colorScheme;
    final bytes = ref.watch(expenseReceiptProvider(expense.id));

    return ClipRRect(
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: SizedBox(
        height: 240,
        child: bytes.when(
          loading: () => const Center(
            child: SizedBox(
                width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2)),
          ),
          error: (e, _) => Center(
            child: Padding(
              padding: const EdgeInsets.all(AppSpacing.md),
              child: Text('Could not load the receipt.',
                  textAlign: TextAlign.center,
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
            ),
          ),
          data: (data) => expense.receiptIsPdf
              ? PdfViewPinch(controller: _controllerFor(data))
              : InteractiveViewer(
                  maxScale: 5,
                  child: Image.memory(data, fit: BoxFit.contain),
                ),
        ),
      ),
    );
  }
}
