import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/visits_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_button.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Reschedule or re-target a planned visit.
///
/// Mirrors web's `/visits/[id]/edit`, which exposes exactly the three fields
/// `PATCH /visits/:id` accepts — doctor, scheduled date/time, notes. Mobile had
/// no edit at all, so a rep who mistyped a time had to delete and re-create.
class VisitEditSheet extends ConsumerStatefulWidget {
  const VisitEditSheet({required this.visit, super.key});
  final Visit visit;

  @override
  ConsumerState<VisitEditSheet> createState() => _VisitEditSheetState();
}

class _VisitEditSheetState extends ConsumerState<VisitEditSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_scheduledAt, _doctorId]);


  late DateTime _scheduledAt = widget.visit.scheduledAt;
  late String _doctorId = widget.visit.doctorId;
  late String _doctorName = widget.visit.doctorName;
  late final TextEditingController _notes =
      TextEditingController(text: widget.visit.notes ?? '');

  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _notes.dispose();
    super.dispose();
  }

  /// The API rejects a visit whose time has passed, so block it here rather
  /// than letting the save fail with a 409.
  String? get _scheduleError =>
      _scheduledAt.isAfter(DateTime.now()) ? null : 'Choose a future date and time.';

  bool get _dirty =>
      _doctorId != widget.visit.doctorId ||
      _scheduledAt != widget.visit.scheduledAt ||
      _notes.text.trim() != (widget.visit.notes ?? '').trim();

  Future<void> _pickDateTime() async {
    final now = DateTime.now();
    final date = await showDatePicker(
      context: context,
      initialDate: _scheduledAt.isBefore(now) ? now : _scheduledAt,
      firstDate: now,
      lastDate: DateTime(now.year + 2),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(_scheduledAt),
    );
    if (time == null || !mounted) return;
    setState(() {
      _scheduledAt = DateTime(date.year, date.month, date.day, time.hour, time.minute);
      _error = null;
    });
  }

  Future<void> _pickDoctor() async {
    final selected = await showModalBottomSheet<Doctor>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => const _DoctorPicker(),
    );
    if (selected == null || !mounted) return;
    setState(() {
      _doctorId = selected.id;
      _doctorName = selected.name;
    });
  }

  Future<void> _save() async {
    final scheduleError = _scheduleError;
    if (scheduleError != null) {
      setState(() => _error = scheduleError);
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref.read(visitsApiProvider).update(
            widget.visit.id,
            doctorId: _doctorId == widget.visit.doctorId ? null : _doctorId,
            scheduledAt: _scheduledAt,
            notes: _notes.text.trim(),
          );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      final message = e is DioException && e.response?.data is Map
          ? (e.response!.data as Map)['message']?.toString()
          : null;
      if (mounted) {
        setState(() => _error = message ?? 'Could not save the changes.');
        showAppSnack(context, message ?? 'Could not save the changes.', error: true);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // Doctor visits are the only kind web can re-target, because PATCH accepts
    // `doctorId` alone.
    final canChangeTarget = widget.visit.visitType == 'doctor';

    return UnsavedChangesGuard(
        controllers: [_notes],
        alsoDirty: () => _extras.isDirty,
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Edit visit', style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text('Changes take effect immediately for the rep.',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
              const SizedBox(height: AppSpacing.lg),
              if (canChangeTarget)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.person_outline),
                  title: Text(_doctorName, style: AppTextStyles.bodyMd),
                  subtitle: Text('Doctor',
                      style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: _saving ? null : _pickDoctor,
                ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.event_outlined),
                title: Text(DateFormat('EEE, d MMM yyyy · h:mm a').format(_scheduledAt),
                    style: AppTextStyles.bodyMd),
                subtitle: Text('Scheduled',
                    style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
                trailing: const Icon(Icons.chevron_right),
                onTap: _saving ? null : _pickDateTime,
              ),
              const SizedBox(height: AppSpacing.sm),
              TextField(
                controller: _notes,
                enabled: !_saving,
                maxLines: 3,
                decoration: const InputDecoration(
                  labelText: 'Notes',
                  hintText: 'Optional notes for this visit',
                ),
                onChanged: (_) => setState(() {}),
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
                        loading: _saving,
                        onPressed: _dirty && _scheduleError == null ? _save : null),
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

/// Searchable doctor list for re-targeting a planned visit.
class _DoctorPicker extends ConsumerStatefulWidget {
  const _DoctorPicker();

  @override
  ConsumerState<_DoctorPicker> createState() => _DoctorPickerState();
}

class _DoctorPickerState extends ConsumerState<_DoctorPicker> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final async = ref.watch(doctorsQueryProvider(_query));
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextField(
              autofocus: true,
              decoration: const InputDecoration(
                hintText: 'Search doctors…',
                prefixIcon: Icon(Icons.search),
              ),
              onChanged: (v) => setState(() => _query = v),
            ),
            const SizedBox(height: AppSpacing.sm),
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 320),
              child: async.when(
                loading: () => const Center(
                  child: Padding(
                    padding: EdgeInsets.all(AppSpacing.lg),
                    child: SizedBox(
                        width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
                  ),
                ),
                error: (e, _) => Padding(
                  padding: const EdgeInsets.all(AppSpacing.md),
                  child: Text('Could not load doctors',
                      style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
                ),
                data: (doctors) => doctors.isEmpty
                    ? Padding(
                        padding: const EdgeInsets.all(AppSpacing.lg),
                        child: Text('No doctors match',
                            textAlign: TextAlign.center,
                            style: AppTextStyles.bodySm
                                .copyWith(color: scheme.onSurfaceVariant)),
                      )
                    : ListView.builder(
                        shrinkWrap: true,
                        itemCount: doctors.length,
                        itemBuilder: (context, i) {
                          final d = doctors[i];
                          return ListTile(
                            dense: true,
                            title: Text(d.name, style: AppTextStyles.bodySm),
                            subtitle: Text(
                              [d.specialty, d.city].whereType<String>().join(' · '),
                              style: AppTextStyles.labelSm
                                  .copyWith(color: scheme.onSurfaceVariant),
                            ),
                            onTap: () => Navigator.of(context).pop(d),
                          );
                        },
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
