import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/elearning_api.dart';
import '../../core/api/api_failure.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';

/// Create a course.
///
/// Tester finding TC18: mobile had no "New course" where web offers one to
/// admins. `ElearningApi.createCourse` already existed — it was simply never
/// reachable from the UI, so the capability was written and unused.
///
/// Deliberately creates the course only. Content and questions are a separate,
/// longer authoring flow that web already does well on a large screen, and the
/// API refuses to publish a course with no questions anyway — so this hands the
/// rest off rather than half-building it on a phone.
class NewCourseSheet extends ConsumerStatefulWidget {
  const NewCourseSheet({this.initial, super.key});

  /// The course being amended. Null creates a new one.
  final Course? initial;

  @override
  ConsumerState<NewCourseSheet> createState() => _NewCourseSheetState();
}

class _NewCourseSheetState extends ConsumerState<NewCourseSheet> {
  final _title = TextEditingController();
  final _description = TextEditingController();
  final _passScore = TextEditingController(text: '60');
  LearningPeriod _period = LearningPeriod.monthly;

  /// Who the course is for. A set because one course routinely targets reps
  /// *and* their managers, which a single value could not express.
  final Set<LearningAudience> _audiences = {LearningAudience.all};
  bool _saving = false;
  String? _error;

  bool get _isEdit => widget.initial != null;

  @override
  void initState() {
    super.initState();
    final initial = widget.initial;
    if (initial == null) return;
    _title.text = initial.title;
    _description.text = initial.description ?? '';
    _passScore.text = initial.passScore.toString();
    _period = initial.period;
    _audiences
      ..clear()
      ..addAll(initial.audiences);
  }

  @override
  void dispose() {
    _title.dispose();
    _description.dispose();
    _passScore.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final title = _title.text.trim();
    if (title.length < 2) {
      setState(
          () => _error = 'Course title must contain at least 2 characters.');
      return;
    }
    if (_description.text.trim().length > 2000) {
      setState(() => _error = 'Description cannot exceed 2000 characters.');
      return;
    }
    // This is a machine key validated by the API, not free-form copy. Preserve
    // an edited course's existing period only while its type is unchanged;
    // otherwise derive a guaranteed-valid current month/quarter/year key.
    final initial = widget.initial;
    final label = initial != null && initial.period == _period
        ? initial.periodLabel
        : _period.keyFor(DateTime.now());

    final pass = int.tryParse(_passScore.text.trim());
    if (pass == null || pass < 0 || pass > 100) {
      setState(() =>
          _error = 'Pass score must be a whole number between 0 and 100.');
      return;
    }

    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final existing = widget.initial;
      if (existing != null) {
        await ref.read(elearningApiProvider).updateCourse(
              existing.id,
              title: title,
              description: _description.text.trim(),
              period: _period,
              periodLabel: label,
              passScore: pass,
              audiences: _audiences.toList(),
            );
        if (!mounted) return;
        Navigator.of(context).pop(true);
        return;
      }
      final id = await ref.read(elearningApiProvider).createCourse(
            title: title,
            description: _description.text.trim(),
            period: _period,
            periodLabel: label,
            passScore: pass,
            audiences: _audiences.toList(),
          );
      if (!mounted) return;
      if (id == null) {
        // A 2xx with no id means the row was not created. Saying so beats
        // closing the sheet and letting the list look unchanged.
        setState(
            () => _error = 'The course was not created. Please try again.');
        return;
      }
      Navigator.of(context).pop(true);
    } catch (error) {
      if (mounted) {
        setState(() => _error = ApiFailure.from(error).userMessage);
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return UnsavedChangesGuard(
      controllers: [_title, _description, _passScore],
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(_isEdit ? 'Edit course' : 'New course',
                  style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text(
                'Create the course here, then add content and questions to publish it.',
                style: AppTextStyles.bodySm
                    .copyWith(color: scheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.lg),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextField(
                        controller: _title,
                        enabled: !_saving,
                        autofocus: true,
                        textCapitalization: TextCapitalization.sentences,
                        decoration: const InputDecoration(
                          labelText: 'Title *',
                          hintText: 'Cardiology portfolio refresher',
                        ),
                        onChanged: (_) => setState(() => _error = null),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      TextField(
                        controller: _description,
                        enabled: !_saving,
                        maxLines: 3,
                        textCapitalization: TextCapitalization.sentences,
                        decoration:
                            const InputDecoration(labelText: 'Description'),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      DropdownButtonFormField<LearningPeriod>(
                        initialValue: _period,
                        decoration: const InputDecoration(labelText: 'Period'),
                        items: [
                          for (final period in LearningPeriod.values)
                            DropdownMenuItem(
                                value: period, child: Text(period.label)),
                        ],
                        onChanged: _saving
                            ? null
                            : (value) =>
                                setState(() => _period = value ?? _period),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      InputDecorator(
                        decoration: const InputDecoration(
                          labelText: 'Course period',
                          helperText:
                              'Automatically uses the current selected period.',
                        ),
                        child: Text(formatPeriodLabel(
                          widget.initial != null &&
                                  widget.initial!.period == _period
                              ? widget.initial!.periodLabel
                              : _period.keyFor(DateTime.now()),
                        )),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      TextField(
                        controller: _passScore,
                        enabled: !_saving,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(
                          labelText: 'Pass score (%)',
                          helperText: 'The mark a learner must reach to pass.',
                          suffixText: '%',
                        ),
                      ),
                      const SizedBox(height: AppSpacing.md),
                      _AudiencePicker(
                        selected: _audiences,
                        enabled: !_saving,
                        onChanged: () => setState(() {}),
                      ),
                    ],
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.sm),
                Text(_error!,
                    style:
                        AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              PrButton(
                _saving
                    ? (_isEdit ? 'Saving…' : 'Creating…')
                    : (_isEdit ? 'Save changes' : 'Create course'),
                fullWidth: true,
                loading: _saving,
                onPressed: _saving ? null : _save,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Who a course is for, as a multi-select.
///
/// `Everyone` is exclusive: a course for everybody *and* managers is a course
/// for everybody, and the server collapses the pair anyway — so offering both
/// selected at once would show a state the server will not store.
class _AudiencePicker extends StatelessWidget {
  const _AudiencePicker({
    required this.selected,
    required this.enabled,
    required this.onChanged,
  });

  final Set<LearningAudience> selected;
  final bool enabled;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Audience', style: AppTextStyles.labelMd.copyWith(color: muted)),
        const SizedBox(height: 6),
        Wrap(
          spacing: AppSpacing.sm,
          runSpacing: 6,
          children: [
            for (final audience in LearningAudience.values)
              FilterChip(
                label: Text(audience.label),
                selected: selected.contains(audience),
                onSelected: !enabled
                    ? null
                    : (isOn) {
                        if (audience == LearningAudience.all) {
                          selected
                            ..clear()
                            ..add(LearningAudience.all);
                        } else {
                          selected.remove(LearningAudience.all);
                          if (isOn) {
                            selected.add(audience);
                          } else {
                            selected.remove(audience);
                          }
                          // Never leave nothing selected: a course for nobody
                          // is not a state worth being able to save.
                          if (selected.isEmpty)
                            selected.add(LearningAudience.all);
                        }
                        onChanged();
                      },
              ),
          ],
        ),
      ],
    );
  }
}
