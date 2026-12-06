import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dcr_api.dart';
import '../../core/api/visits_api.dart' show colleaguesProvider;
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Edit an own draft report.
///
/// Exposes exactly the four fields `PATCH /dcr/:id` accepts. Mobile had no
/// editing at all, so a rep who miscounted visits or forgot to credit a
/// teammate had to get the report rejected to correct it.
class DcrEditSheet extends ConsumerStatefulWidget {
  const DcrEditSheet({required this.dcr, super.key});
  final DcrDetailModel dcr;

  @override
  ConsumerState<DcrEditSheet> createState() => _DcrEditSheetState();
}

class _DcrEditSheetState extends ConsumerState<DcrEditSheet> {
  late int _visits = widget.dcr.visitsCount;
  late final Set<String> _jointWith = {for (final t in widget.dcr.jointWith) t.id};
  late bool _hasDeviation = widget.dcr.hasDeviation;
  late final TextEditingController _reason =
      TextEditingController(text: widget.dcr.deviationReason ?? '');

  bool _saving = false;
  String? _error;

  /// The API caps joint-work teammates at 10.
  static const _maxTeammates = 10;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  bool get _dirty =>
      _visits != widget.dcr.visitsCount ||
      _hasDeviation != widget.dcr.hasDeviation ||
      _reason.text.trim() != (widget.dcr.deviationReason ?? '').trim() ||
      !_sameTeam;

  bool get _sameTeam {
    final original = {for (final t in widget.dcr.jointWith) t.id};
    return original.length == _jointWith.length && original.containsAll(_jointWith);
  }

  Future<void> _save() async {
    if (_hasDeviation && _reason.text.trim().isEmpty) {
      setState(() => _error = 'Give a reason for deviating from the plan.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref.read(dcrApiProvider).edit(
            widget.dcr.id,
            visitsCount: _visits,
            jointWithIds: _jointWith.toList(),
            hasDeviation: _hasDeviation,
            deviationReason: _reason.text.trim(),
          );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      final message = e is DioException && e.response?.data is Map
          ? (e.response!.data as Map)['message']?.toString()
          : null;
      if (mounted) setState(() => _error = message ?? 'Could not save the changes.');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // Self is excluded server-side; excluding here avoids offering it at all.
    final colleagues = (ref.watch(colleaguesProvider).valueOrNull ?? const [])
        .where((c) => c.id != widget.dcr.repId)
        .toList();

    return UnsavedChangesGuard(
        controllers: [_reason],
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Edit report', style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text('Only a draft can be changed.',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
              const SizedBox(height: AppSpacing.lg),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('Visits',
                                    style: AppTextStyles.bodyMd
                                        .copyWith(fontWeight: FontWeight.w600)),
                                Text('Calls made on this report',
                                    style: AppTextStyles.labelSm
                                        .copyWith(color: scheme.onSurfaceVariant)),
                              ],
                            ),
                          ),
                          IconButton.filledTonal(
                            visualDensity: VisualDensity.compact,
                            onPressed:
                                _visits <= 0 ? null : () => setState(() => _visits -= 1),
                            icon: const Icon(Icons.remove, size: 18),
                            tooltip: 'Fewer visits',
                          ),
                          SizedBox(
                            width: 44,
                            child: Text('$_visits',
                                textAlign: TextAlign.center,
                                style: AppTextStyles.headingSm),
                          ),
                          IconButton.filledTonal(
                            visualDensity: VisualDensity.compact,
                            onPressed: () => setState(() => _visits += 1),
                            icon: const Icon(Icons.add, size: 18),
                            tooltip: 'More visits',
                          ),
                        ],
                      ),
                      const Divider(height: AppSpacing.lg),
                      Text('JOINT WORK',
                          style: AppTextStyles.labelSm.copyWith(
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1,
                            color: scheme.onSurfaceVariant,
                          )),
                      const SizedBox(height: 4),
                      if (colleagues.isEmpty)
                        Text('No teammates available to credit.',
                            style: AppTextStyles.bodySm
                                .copyWith(color: scheme.onSurfaceVariant))
                      else
                        Wrap(
                          spacing: 6,
                          runSpacing: 6,
                          children: [
                            for (final c in colleagues)
                              FilterChip(
                                label: Text(c.name),
                                selected: _jointWith.contains(c.id),
                                onSelected: (on) => setState(() {
                                  if (on) {
                                    if (_jointWith.length >= _maxTeammates) {
                                      _error = 'At most $_maxTeammates teammates.';
                                      return;
                                    }
                                    _jointWith.add(c.id);
                                  } else {
                                    _jointWith.remove(c.id);
                                  }
                                  _error = null;
                                }),
                                labelStyle: AppTextStyles.labelSm,
                              ),
                          ],
                        ),
                      const Divider(height: AppSpacing.lg),
                      SwitchListTile(
                        contentPadding: EdgeInsets.zero,
                        value: _hasDeviation,
                        onChanged: (v) => setState(() {
                          _hasDeviation = v;
                          _error = null;
                        }),
                        title: Text('Deviated from tour plan',
                            style: AppTextStyles.bodyMd
                                .copyWith(fontWeight: FontWeight.w600)),
                        subtitle: Text('Flag if the day differed from the plan',
                            style: AppTextStyles.labelSm
                                .copyWith(color: scheme.onSurfaceVariant)),
                      ),
                      if (_hasDeviation)
                        TextField(
                          controller: _reason,
                          maxLines: 3,
                          maxLength: 500,
                          decoration: const InputDecoration(
                            labelText: 'Reason for deviation',
                            hintText: 'What changed, and why',
                          ),
                          onChanged: (_) => setState(() {}),
                        ),
                    ],
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!,
                    style: AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(
                    child: PrButton('Cancel',
                        variant: PrButtonVariant.ghost,
                        onPressed: _saving ? null : () => Navigator.maybePop(context)),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    flex: 2,
                    child: PrButton('Save changes',
                        loading: _saving, onPressed: _dirty ? _save : null),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      );
  }
}
