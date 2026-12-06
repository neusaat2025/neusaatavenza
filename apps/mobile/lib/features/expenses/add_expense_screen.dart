import 'dart:async';
import 'dart:io';


import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import 'package:intl/intl.dart';

import 'package:flutter_animate/flutter_animate.dart';

import '../../core/api/expenses_api.dart';
import '../../core/theme/tokens.dart';
import '../../features/ai/expense_ai/expense_classifier_service.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_ai_callout.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_field.dart';
import '../../shared/widgets/unsaved_changes_guard.dart';
import 'expense_category_label.dart';
import 'expense_submit_error.dart';
import '../../core/rbac/permissions.dart';

class AddExpenseScreen extends ConsumerStatefulWidget {
  const AddExpenseScreen({super.key, this.asSheet = false});
  final bool asSheet;
  @override
  ConsumerState<AddExpenseScreen> createState() => _AddExpenseScreenState();
}

class _AddExpenseScreenState extends ConsumerState<AddExpenseScreen> {
  final _formKey = GlobalKey<FormState>();
  final _amountCtrl = TextEditingController();
  final _noteCtrl = TextEditingController();

  String _category = 'travel_fares';
  DateTime _date = DateTime.now();
  File? _receipt;
  bool _submitting = false;
  bool _uploading = false;
  bool _aiFilled = false;
  bool _classifying = false;
  Timer? _debounce;
  String? _aiSuggestedCategory;

  static const _categories = [
    'travel_fares',
    'meals',
    'lodging',
    'samples',
    'entertainment',
    'misc'
  ];

  @override
  void initState() {
    super.initState();
    _noteCtrl.addListener(_onNoteChanged);
  }

  /// Receipt reading and category suggestions are AI features: off while the
  /// company (or the product) has AI switched off.
  bool get _aiOn => ref.read(permissionsProvider).valueOrNull?.canAi() == true;

  void _onNoteChanged() {
    _debounce?.cancel();
    if (!_aiOn) return;
    final text = _noteCtrl.text.trim();
    if (text.length < 4) {
      if (_aiSuggestedCategory != null) {
        setState(() => _aiSuggestedCategory = null);
      }
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 600), () async {
      final result = await ref.read(expenseClassifierProvider).classify(text);
      if (!mounted) return;
      final mapped = _mapCategory(result.category);
      if (mapped != null && mapped != _category) {
        setState(() => _aiSuggestedCategory = mapped);
      } else if (mapped == _category) {
        setState(() => _aiSuggestedCategory = null);
      }
    });
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _noteCtrl.removeListener(_onNoteChanged);
    _amountCtrl.dispose();
    _noteCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickReceipt() async {
    final picker = ImagePicker();
    final picked = await picker.pickImage(
      source: ImageSource.camera,
      imageQuality: 82,
      maxWidth: 1600,
    );
    if (picked == null) {
      final fallback = await picker.pickImage(
          source: ImageSource.gallery, imageQuality: 82, maxWidth: 1600);
      if (fallback != null) {
        setState(() => _receipt = File(fallback.path));
        if (_aiOn) await _runAiFill(File(fallback.path));
      }
      return;
    }
    setState(() => _receipt = File(picked.path));
    if (_aiOn) await _runAiFill(File(picked.path));
  }

  Future<void> _runAiFill(File image) async {
    setState(() => _classifying = true);
    try {
      final out = await ref.read(expenseClassifierProvider).fromReceipt(image);
      if (!mounted) return;
      setState(() {
        if (out.result.amount != null && _amountCtrl.text.trim().isEmpty) {
          _amountCtrl.text = out.result.amount!.toString();
        }
        // Offer the receipt's category instead of replacing the rep's choice.
        final mapped = _mapCategory(out.result.category);
        _aiSuggestedCategory = mapped != null && mapped != _category ? mapped : null;
        if (_noteCtrl.text.trim().isEmpty &&
            out.result.justification.isNotEmpty) {
          _noteCtrl.text = out.result.justification;
        }
        _aiFilled = true;
      });
    } catch (e) {
      if (mounted) {
        showAppSnack(context, 'AI couldn\'t read receipt — fill manually',
            error: true);
      }
    } finally {
      if (mounted) setState(() => _classifying = false);
    }
  }

  String? _mapCategory(String c) {
    switch (c.toLowerCase()) {
      case 'travel':
        return 'travel_fares';
      case 'food':
      case 'meals':
        return 'meals';
      case 'lodging':
      case 'hotel':
        return 'lodging';
      case 'samples':
      case 'medicine':
        return 'samples';
      case 'entertainment':
      case 'event':
        return 'entertainment';
      case 'misc':
      case 'other':
        return 'misc';
      default:
        return null;
    }
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    if(_category=='travel_fares'&&(_receipt==null||_noteCtrl.text.trim().isEmpty)){showAppSnack(context,'Attach the travel bill and enter its business purpose. Claim kilometres under Travel by payroll period.',error:true);return;}
    setState(() => _submitting = true);
    try {
      final amount = double.parse(_amountCtrl.text.trim());
      final api = ref.read(expensesApiProvider);

      // Upload the receipt first if one is attached.
      //
      // This used to ask for a presigned S3 URL from a route that does not
      // exist, so the 404 escaped here and the *whole claim* failed — a rep who
      // photographed a bill could not file the expense at all. The API takes
      // the file directly; storage is only reachable on the internal network.
      String? receiptUrl;
      if (_receipt != null) {
        final ext = _receipt!.path.split('.').last.toLowerCase();
        if (!ExpensesApi.receiptExtensions.contains(ext)) {
          throw const FormatException('Receipts must be a JPG, PNG or PDF.');
        }
        if (await _receipt!.length() > ExpensesApi.maxReceiptBytes) {
          throw const FormatException('Receipt must be under 5 MB.');
        }
        setState(() => _uploading = true);
        try {
          receiptUrl = await api.uploadReceipt(_receipt!);
        } finally {
          if (mounted) setState(() => _uploading = false);
        }
      }

      final created = await api.create(
        amount: amount,
        category: _category,
        date: _date,
        notes: _noteCtrl.text.trim(),
        receiptUrl: receiptUrl,
      );
      if (created != null) {
        // The list screen watches a filtered page, not the plain list, so
        // invalidating only `expensesListProvider` left the new claim
        // invisible until a manual pull-to-refresh.
        ref.invalidate(expensesPageProvider);
        ref.invalidate(expensesListProvider);
        ref.invalidate(pendingExpenseCountProvider);
        if (mounted) {
          showAppSnack(context, 'Expense submitted');
          if (widget.asSheet) {
            Navigator.of(context).pop(true);
          } else {
            context.pop();
          }
        }
      } else if (mounted) {
        showAppSnack(context, 'Submit failed', error: true);
      }
    } on FormatException catch (e) {
      // Receipt validation, checked before upload so the file never leaves.
      if (mounted) showAppSnack(context, e.message, error: true);
    } catch (e) {
      // The API explains refusals precisely — an over-cap amount, a locked
      // account, an invalid claim — and those read far better than the
      // raw exception this used to print.
      if (mounted) showAppSnack(context, expenseSubmitError(e), error: true);
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final form = Scaffold(
      appBar: AppBar(
          title: Text(widget.asSheet ? 'New expense claim' : 'Add expense'),
          leading: widget.asSheet
              ? IconButton(
                  tooltip: 'Close',
                  icon: const Icon(Icons.close),
                  onPressed: _submitting || _uploading
                      ? null
                      : () => Navigator.of(context).maybePop())
              : null),
      body: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.all(AppSpacing.lg),
          children: [
            if (_aiFilled)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.md),
                child: PrAiCallout(
                  eyebrow: 'AI AUTO-FILL',
                  onDismiss: () => setState(() => _aiFilled = false),
                  child: const Text(
                      'Filled from your receipt — review the details before saving.'),
                )
                    .animate()
                    .fadeIn(duration: 240.ms)
                    .slideY(begin: -0.1, curve: Curves.easeOutExpo),
              ),
            if (_classifying)
              const Padding(
                padding: EdgeInsets.only(bottom: AppSpacing.md),
                child: LinearProgressIndicator(minHeight: 3),
              ),
            PrField(
              label: 'Amount',
              required: true,
              controller: _amountCtrl,
              keyboardType:
                  const TextInputType.numberWithOptions(decimal: true),
              prefixIcon: const Icon(Icons.currency_rupee),
              validator: (v) {
                final s = (v ?? '').trim();
                final n = double.tryParse(s);
                if (n == null || n <= 0) return 'Enter a valid amount';
                if (n > 100000) return 'Maximum ₹1,00,000 per claim';
                return null;
              },
            ),
            const SizedBox(height: AppSpacing.md),
            DropdownButtonFormField<String>(
              initialValue: _category,
              decoration: const InputDecoration(
                  labelText: 'Category',
                  prefixIcon: Icon(Icons.category_outlined)),
              items: _categories
                  .map((c) => DropdownMenuItem(value: c, child: Text(expenseCategoryLabel(c))))
                  .toList(),
              onChanged: (v) {
                setState(() {
                  _category = v ?? 'misc';
                  _aiSuggestedCategory = null;
                });
              },
            ),
            if (_aiSuggestedCategory != null)
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.sm),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: GestureDetector(
                    onTap: () => setState(() {
                      _category = _aiSuggestedCategory!;
                      _aiSuggestedCategory = null;
                    }),
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 10, vertical: 6),
                      decoration: BoxDecoration(
                        color: AppColors.brand500.withValues(alpha: 0.08),
                        borderRadius: BorderRadius.circular(AppRadius.full),
                        border: Border.all(
                            color: AppColors.brand500.withValues(alpha: 0.25)),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const Icon(Icons.auto_awesome,
                              size: 14, color: AppColors.brand500),
                          const SizedBox(width: 5),
                          Text(
                            'AI suggests: ${expenseCategoryLabel(_aiSuggestedCategory!)} · tap to apply',
                            style: AppTextStyles.labelMd.copyWith(
                                color: AppColors.brand500,
                                fontWeight: FontWeight.w600),
                          ),
                        ],
                      ),
                    ),
                  ),
                )
                    .animate()
                    .fadeIn(duration: 200.ms)
                    .scaleXY(begin: 0.92, curve: Curves.easeOutBack),
              ),
            const SizedBox(height: AppSpacing.md),
            Card(
              child: ListTile(
                leading: const Icon(Icons.calendar_today_outlined),
                title: const Text('Date'),
                subtitle: Text(DateFormat('EEE, d MMM yyyy').format(_date)),
                trailing: const Icon(Icons.chevron_right),
                onTap: () async {
                  final picked = await showDatePicker(
                    context: context,
                    initialDate: _date,
                    firstDate:
                        DateTime.now().subtract(const Duration(days: 90)),
                    lastDate: DateTime.now(),
                  );
                  if (picked != null) setState(() => _date = picked);
                },
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            PrField(
              label: 'Note',
              hint: 'Optional context for this claim',
              controller: _noteCtrl,
              maxLines: 3,
            ),
            const SizedBox(height: AppSpacing.lg),
            Text('Receipt',
                style: AppTextStyles.overline.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant)),
            const SizedBox(height: AppSpacing.sm),
            if (_receipt != null)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  child: Column(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(AppRadius.md),
                        child: Image.file(_receipt!,
                            height: 180,
                            width: double.infinity,
                            fit: BoxFit.cover),
                      ),
                      TextButton.icon(
                        onPressed: () => setState(() => _receipt = null),
                        icon: const Icon(Icons.delete_outline,
                            color: AppColors.danger),
                        label: const Text('Remove',
                            style: TextStyle(color: AppColors.danger)),
                      ),
                    ],
                  ),
                ),
              )
            else
              OutlinedButton.icon(
                onPressed: _pickReceipt,
                icon: const Icon(Icons.camera_alt_outlined),
                label: const Text('Attach receipt'),
              ),
            const SizedBox(height: AppSpacing.xl),
            if (_uploading)
              const Padding(
                padding: EdgeInsets.only(bottom: AppSpacing.sm),
                child: LinearProgressIndicator(minHeight: 3),
              ),
            PrButton(
              _uploading ? 'Uploading receipt…' : 'Submit expense',
              loading: _submitting || _uploading,
              fullWidth: true,
              onPressed: (_submitting || _uploading) ? null : _submit,
            ),
          ],
        ),
      ),
    );
    if (!widget.asSheet) return form;
    return UnsavedChangesGuard(
      controllers: [_amountCtrl, _noteCtrl],
      alsoDirty: () =>
          _receipt != null ||
          _category != 'travel' ||
          _date.toIso8601String().substring(0, 10) !=
              DateTime.now().toIso8601String().substring(0, 10),
      child: form,
    );
  }
}
