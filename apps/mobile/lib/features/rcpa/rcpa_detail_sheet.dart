import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/rcpa_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import 'rcpa_screen.dart' show rcpaQtyColor, rcpaQtyTone;

import '../../shared/widgets/unsaved_changes_guard.dart';
/// One entry: read it, edit it, or remove it — web's row drawer.
///
/// Mobile used to hang edit and delete icons directly off the list card, so
/// the fields the API returns but the card had no room for — chemist, source,
/// product, notes — were never visible anywhere.
class RcpaDetailSheet extends ConsumerStatefulWidget {
  const RcpaDetailSheet({required this.entry, super.key});
  final RcpaEntry entry;

  @override
  ConsumerState<RcpaDetailSheet> createState() => _RcpaDetailSheetState();
}

class _RcpaDetailSheetState extends ConsumerState<RcpaDetailSheet> {
  bool _editing = false;
  bool _busy = false;
  String? _error;

  late final TextEditingController _brand =
      TextEditingController(text: widget.entry.brand);
  late final TextEditingController _company =
      TextEditingController(text: widget.entry.company);
  late final TextEditingController _notes =
      TextEditingController(text: widget.entry.notes ?? '');
  late final TextEditingController _qtyController =
      TextEditingController(text: '${widget.entry.qtyPerMonth}');
  late int _qty = widget.entry.qtyPerMonth;

  @override
  void dispose() {
    _brand.dispose();
    _company.dispose();
    _notes.dispose();
    _qtyController.dispose();
    super.dispose();
  }

  /// Matches web: brand and company must stay non-empty, quantity above zero.
  bool get _valid =>
      _brand.text.trim().isNotEmpty && _company.text.trim().isNotEmpty && _qty > 0;

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _save() async {
    if (!_valid) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(rcpaApiProvider).update(
            widget.entry.id,
            brand: _brand.text.trim(),
            company: _company.text.trim(),
            qtyPerMonth: _qty,
            notes: _notes.text.trim(),
          );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = _reason(e, 'Could not save the changes.'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _delete() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete this entry?'),
        content: Text(
          '${widget.entry.brand} for ${widget.entry.doctorName} will be removed '
          'from the audit permanently.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref.read(rcpaApiProvider).delete(widget.entry.id);
      if (mounted) {
        Navigator.of(context).pop(true);
        showAppSnack(context, 'Entry deleted');
      }
    } catch (e) {
      if (mounted) {
        setState(() => _busy = false);
        showAppSnack(context, _reason(e, 'Could not delete that entry'), error: true);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final e = widget.entry;

    return UnsavedChangesGuard(
        controllers: [_brand, _company, _notes, _qtyController],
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
                        Text(_editing ? 'Edit entry' : e.brand,
                            style: AppTextStyles.headingLg,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis),
                        Text(e.doctorName,
                            style: AppTextStyles.bodySm
                                .copyWith(color: scheme.onSurfaceVariant)),
                      ],
                    ),
                  ),
                  if (e.isOwn) const PrBadge('Ours', tone: PrBadgeTone.brand),
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              Flexible(
                child: SingleChildScrollView(
                  child: _editing ? _editForm(scheme) : _view(e, scheme),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!,
                    style: AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              _actions(),
            ],
          ),
        ),
      ),
      );
  }

  Widget _view(RcpaEntry e, ColorScheme scheme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Rx hero — the number the whole audit turns on.
          Container(
            padding: const EdgeInsets.symmetric(vertical: AppSpacing.md),
            decoration: BoxDecoration(
              color: rcpaQtyColor(e.qtyPerMonth).withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Column(
              children: [
                Text('${e.qtyPerMonth}',
                    style: AppTextStyles.displayMd.copyWith(
                      color: rcpaQtyColor(e.qtyPerMonth),
                      fontWeight: FontWeight.w800,
                    )),
                Text('Rx / month',
                    style:
                        AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          _row(Icons.medication_outlined, 'Brand', e.brand, scheme),
          _row(Icons.business_outlined, 'Company', e.company, scheme),
          _row(Icons.category_outlined, 'Source',
              e.isOwn ? 'Our product' : 'Competitor', scheme),
          if (e.productName != null)
            _row(Icons.inventory_2_outlined, 'Product', e.productName!, scheme),
          if (e.chemistName != null)
            _row(Icons.storefront_outlined, 'Chemist audited', e.chemistName!, scheme),
          _row(Icons.event_outlined, 'Logged',
              DateFormat('d MMMM yyyy').format(e.date), scheme),
          if ((e.notes ?? '').isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            Text('NOTES',
                style: AppTextStyles.labelSm.copyWith(
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1,
                  color: scheme.onSurfaceVariant,
                )),
            const SizedBox(height: 4),
            Text(e.notes!, style: AppTextStyles.bodySm),
          ],
        ],
      );

  Widget _editForm(ColorScheme scheme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            controller: _brand,
            enabled: !_busy,
            decoration: const InputDecoration(labelText: 'Brand *'),
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: AppSpacing.sm),
          TextField(
            controller: _company,
            enabled: !_busy,
            decoration: const InputDecoration(labelText: 'Company *'),
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: AppSpacing.md),
          Text('PRESCRIPTIONS PER MONTH · $_qty RX',
              style: AppTextStyles.labelSm.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: 1,
                color: scheme.onSurfaceVariant,
              )),
          Row(
            children: [
              Expanded(
                child: Slider(
                  value: _qty.clamp(0, 100).toDouble(),
                  max: 100,
                  divisions: 100,
                  label: '$_qty',
                  onChanged: _busy
                      ? null
                      : (v) {
                          final next = v.round();
                          setState(() => _qty = next);
                          _qtyController.value = TextEditingValue(
                            text: '$next',
                            selection: TextSelection.collapsed(
                              offset: '$next'.length,
                            ),
                          );
                        },
                ),
              ),
              SizedBox(
                width: 64,
                child: TextField(
                  key: const ValueKey('edit-qty'),
                  controller: _qtyController,
                  enabled: !_busy,
                  textAlign: TextAlign.center,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: const InputDecoration(isDense: true),
                  onChanged: (raw) {
                    final parsed = int.tryParse(raw);
                    setState(() => _qty = parsed ?? 0);
                  },
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          TextField(
            controller: _notes,
            enabled: !_busy,
            maxLines: 3,
            maxLength: 1000,
            decoration: const InputDecoration(labelText: 'Notes'),
          ),
        ],
      );

  Widget _actions() {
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
            child: PrButton('Save changes',
                loading: _busy, onPressed: _valid ? _save : null),
          ),
        ],
      );
    }
    return Row(
      children: [
        Expanded(
          child: PrButton('Delete',
              variant: PrButtonVariant.destructive,
              loading: _busy,
              onPressed: _delete),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          flex: 2,
          child: PrButton('Edit',
              icon: const Icon(Icons.edit_outlined, size: 16),
              onPressed: _busy ? null : () => setState(() => _editing = true)),
        ),
      ],
    );
  }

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
            if (label == 'Brand')
              PrBadge('${widget.entry.qtyPerMonth}',
                  tone: rcpaQtyTone(widget.entry.qtyPerMonth)),
          ],
        ),
      );
}
