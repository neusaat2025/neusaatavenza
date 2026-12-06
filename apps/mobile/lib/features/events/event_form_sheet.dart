import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/events_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';
import '../../core/api/territories_api.dart';
import '../auth/auth_notifier.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// Create or edit an event. Mirrors `EventBody` in apps/api/src/routes/events.ts
/// and web's EventFormModal field-for-field: title, type, date & time, venue,
/// budget. Web does not expose principal here, so neither does this.
class EventFormSheet extends ConsumerStatefulWidget {
  const EventFormSheet({this.existing, super.key});

  /// The event being edited, in its list shape. Null means create.
  final CmeEvent? existing;

  @override
  ConsumerState<EventFormSheet> createState() => _EventFormSheetState();
}

class _EventFormSheetState extends ConsumerState<EventFormSheet> {
  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [_type, _startsAt, _visibility, _territoryIds.join(',')]);


  late final _title = TextEditingController(text: widget.existing?.title ?? '');
  late final _venue = TextEditingController(text: widget.existing?.venue ?? '');
  late final _budget = TextEditingController(
    // The edit form dropped the existing budget, so reopening an event and
    // saving silently wiped it.
    text: widget.existing?.budget == null
        ? ''
        : widget.existing!.budget!.toStringAsFixed(0),
  );

  late EventType _type = widget.existing?.type ?? EventType.cme;
  late DateTime _startsAt =
      widget.existing?.startsAt ?? _defaultStart();
  late String _visibility = widget.existing?.visibility ?? 'territories';
  late final Set<String> _territoryIds = {...?widget.existing?.territoryIds};
  bool _saving = false;
  String? _error;

  bool get _isEdit => widget.existing != null;

  /// Tomorrow at 10am — events are planned ahead, and "now" is never the
  /// answer for a CME.
  static DateTime _defaultStart() {
    final tomorrow = DateTime.now().add(const Duration(days: 1));
    return DateTime(tomorrow.year, tomorrow.month, tomorrow.day, 10);
  }

  @override
  void dispose() {
    _title.dispose();
    _venue.dispose();
    _budget.dispose();
    super.dispose();
  }

  bool get _canSave => _title.text.trim().isNotEmpty;

  Future<void> _pickDateTime() async {
    final date = await showDatePicker(
      context: context,
      initialDate: _startsAt,
      firstDate: DateTime.now().subtract(const Duration(days: 365)),
      lastDate: DateTime.now().add(const Duration(days: 730)),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(_startsAt),
    );
    if (!mounted) return;
    setState(() => _startsAt = DateTime(
          date.year,
          date.month,
          date.day,
          time?.hour ?? _startsAt.hour,
          time?.minute ?? _startsAt.minute,
        ));
  }

  Future<void> _save() async {
    final title = _title.text.trim();
    if (title.isEmpty) {
      setState(() => _error = 'Title is required.');
      return;
    }
    if (title.length > EventsApi.maxTitleLength) {
      setState(() => _error = 'Title cannot exceed ${EventsApi.maxTitleLength} characters.');
      return;
    }
    final venue = _venue.text.trim();
    if (venue.length > EventsApi.maxVenueLength) {
      setState(() => _error = 'Venue cannot exceed ${EventsApi.maxVenueLength} characters.');
      return;
    }
    final budgetText = _budget.text.trim();
    final budget = budgetText.isEmpty ? null : double.tryParse(budgetText);
    if (budgetText.isNotEmpty && (budget == null || budget < 0)) {
      setState(() => _error = 'Budget must be zero or more.');
      return;
    }
    if (_visibility == 'territories' && _territoryIds.isEmpty) {
      setState(() => _error = 'Select at least one territory.');
      return;
    }

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final api = ref.read(eventsApiProvider);
      if (_isEdit) {
        await api.update(
          widget.existing!.id,
          title: title,
          type: _type,
          startsAt: _startsAt,
          // Explicit nulls clear the columns, matching web's empty inputs.
          venue: venue.isEmpty ? null : venue,
          budget: budget,
          visibility: _visibility,
          territoryIds: _territoryIds.toList(),
        );
      } else {
        await api.create(
          title: title,
          type: _type,
          startsAt: _startsAt,
          venue: venue.isEmpty ? null : venue,
          budget: budget,
          visibility: _visibility,
          territoryIds: _territoryIds.toList(),
        );
      }
      if (mounted) Navigator.of(context).pop(true);
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = _reason(error));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  String _reason(Object error) {
    if (error is DioException) {
      if (error.response?.statusCode == 403) {
        return 'Only a manager or admin can create or change events.';
      }
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return _isEdit ? 'Could not update the event.' : 'Could not create the event.';
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final territories = ref.watch(operationalTerritoriesProvider);
    final isAdmin = ['admin', 'super_admin'].contains(ref.watch(authNotifierProvider).valueOrNull?.user?.role);
    return UnsavedChangesGuard(
        controllers: [_title, _venue, _budget],
        alsoDirty: () => _extras.isDirty,
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(_isEdit ? 'Edit event' : 'New event',
                  style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text(
                _isEdit
                    ? 'Update the event details.'
                    : 'Schedule a CME, camp, or conference.',
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.lg),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        controller: _title,
                        autofocus: !_isEdit,
                        maxLength: EventsApi.maxTitleLength,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'Title *',
                          hintText: 'Cardiology CME — Mumbai',
                          counterText: '',
                        ),
                        onChanged: (_) => setState(() => _error = null),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      _label('Type', scheme),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          for (final t in EventType.values)
                            ChoiceChip(
                              label: Text(t.label),
                              selected: _type == t,
                              showCheckmark: false,
                              selectedColor: AppColors.brand500,
                              labelStyle: AppTextStyles.labelSm.copyWith(
                                fontWeight: FontWeight.w600,
                                color: _type == t ? Colors.white : null,
                              ),
                              onSelected: (_) => setState(() => _type = t),
                            ),
                        ],
                      ),
                      const SizedBox(height: AppSpacing.md),
                      _label('Visibility', scheme),
                      SegmentedButton<String>(
                        segments: [
                          const ButtonSegment(value: 'territories', label: Text('Selected Headquarters'), icon: Icon(Icons.map_outlined)),
                          if (isAdmin) const ButtonSegment(value: 'company_wide', label: Text('Company-wide'), icon: Icon(Icons.apartment_outlined)),
                        ],
                        selected: {_visibility},
                        onSelectionChanged: _saving ? null : (value) => setState(() => _visibility = value.first),
                      ),
                      if (_visibility == 'territories') ...[
                        const SizedBox(height: AppSpacing.sm),
                        territories.when(
                          loading: () => const LinearProgressIndicator(),
                          error: (_, __) => Row(children: [
                            const Expanded(child: Text('Could not load your Headquarters.')),
                            TextButton(onPressed: () => ref.invalidate(operationalTerritoriesProvider), child: const Text('Retry')),
                          ]),
                          data: (items) => Wrap(
                            spacing: 6, runSpacing: 6,
                            children: [for (final territory in items) FilterChip(
                              label: Text(territory.name),
                              selected: _territoryIds.contains(territory.id),
                              onSelected: _saving ? null : (selected) => setState(() => selected ? _territoryIds.add(territory.id) : _territoryIds.remove(territory.id)),
                            )],
                          ),
                        ),
                      ],
                      const SizedBox(height: AppSpacing.md),
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        leading: const Icon(Icons.event_outlined),
                        title: Text(
                          DateFormat('EEE, d MMM yyyy · h:mm a').format(_startsAt),
                          style: AppTextStyles.bodyMd,
                        ),
                        subtitle: Text('Date & time *',
                            style: AppTextStyles.labelSm
                                .copyWith(color: scheme.onSurfaceVariant)),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: _saving ? null : _pickDateTime,
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      TextField(
                        controller: _venue,
                        maxLength: EventsApi.maxVenueLength,
                        textCapitalization: TextCapitalization.words,
                        decoration: const InputDecoration(
                          labelText: 'Venue',
                          hintText: 'Taj Lands End',
                          prefixIcon: Icon(Icons.place_outlined),
                          counterText: '',
                        ),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      TextField(
                        controller: _budget,
                        keyboardType:
                            const TextInputType.numberWithOptions(decimal: true),
                        inputFormatters: [
                          FilteringTextInputFormatter.allow(RegExp(r'[0-9.]')),
                        ],
                        decoration: const InputDecoration(
                          labelText: 'Budget (₹)',
                          prefixIcon: Icon(Icons.currency_rupee),
                        ),
                        onChanged: (_) => setState(() => _error = null),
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
                    child: PrButton(
                      _isEdit ? 'Save changes' : 'Create event',
                      loading: _saving,
                      onPressed: _canSave && !_saving ? _save : null,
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

  Widget _label(String text, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: Text(text.toUpperCase(),
            style: AppTextStyles.labelSm.copyWith(
              fontWeight: FontWeight.w800,
              letterSpacing: 1,
              color: scheme.onSurfaceVariant,
            )),
      );
}
