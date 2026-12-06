import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/reports_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/unsaved_changes_guard.dart';

/// Preset periods, so the common case is one tap rather than two date pickers.
///
/// Restored from the original sheet along with its boundary tests. The edges are
/// the whole risk: a report that quietly starts a day late is not obviously
/// wrong on screen, it is wrong in the workbook someone forwards to a director.
/// `resolve` takes "now" as an argument precisely so those edges can be pinned
/// rather than depending on the hour the suite runs.
enum ReportRange { thisMonth, lastMonth, last7, last30, custom }

extension ReportRangeX on ReportRange {
  String get label => switch (this) {
        ReportRange.thisMonth => 'This month',
        ReportRange.lastMonth => 'Last month',
        ReportRange.last7 => 'Last 7 days',
        ReportRange.last30 => 'Last 30 days',
        ReportRange.custom => 'Custom',
      };

  /// The `(from, to)` this preset means today, or null for [custom].
  ///
  /// Both dates are midnight local. A `from` carrying the current time of day
  /// would exclude everything that happened earlier on its own first day.
  (DateTime, DateTime)? resolve(DateTime now) {
    final today = DateTime(now.year, now.month, now.day);

    switch (this) {
      case ReportRange.thisMonth:
        return (DateTime(now.year, now.month, 1), today);

      case ReportRange.lastMonth:
        // Stepping back one day from the 1st lands on the last day of the
        // previous month, which handles both the year wrap and February's
        // length without any month arithmetic.
        final lastDay =
            DateTime(now.year, now.month, 1).subtract(const Duration(days: 1));
        return (
          DateTime(lastDay.year, lastDay.month, 1),
          DateTime(lastDay.year, lastDay.month, lastDay.day),
        );

      case ReportRange.last7:
        // Inclusive of today, so six days back rather than seven.
        return (today.subtract(const Duration(days: 6)), today);

      case ReportRange.last30:
        return (today.subtract(const Duration(days: 29)), today);

      case ReportRange.custom:
        // Nothing until the rep picks dates.
        return null;
    }
  }
}

/// Filters for one report, rendered from what that report says it needs.
///
/// The sheet used to hold a dropdown of five hardcoded report types and a fixed
/// from/to pair. It now takes the report as an argument and renders only the
/// controls it declares, so a catalogue of sixty does not become sixty forms.
///
/// **Month leads and a date range is the fallback.** Indian pharma runs on
/// monthly cycles, and offering only a free from/to pair makes the common case
/// the awkward one.
///
/// Pops `true` when the report was queued, so the caller can move the rep to
/// Downloads; pops nothing when the file was shared directly.
class GenerateReportSheet extends ConsumerStatefulWidget {
  const GenerateReportSheet(
      {required this.report, this.workspace = 'standard', super.key});

  final ReportEntry report;
  final String workspace;

  @override
  ConsumerState<GenerateReportSheet> createState() =>
      _GenerateReportSheetState();
}

class _GenerateReportSheetState extends ConsumerState<GenerateReportSheet> {
  late DateTime _month = DateTime(DateTime.now().year, DateTime.now().month);
  late DateTime _from = DateTime(DateTime.now().year, DateTime.now().month);
  late DateTime _to = DateTime.now();
  late ReportFormat _format = widget.report.defaultFormat;

  /// True when the rep has switched to a free date range.
  bool _useRange = false;

  /// Which preset period is selected, in range mode.
  ReportRange _range = ReportRange.thisMonth;
  String? _status;
  String? _movementType;
  String? _productId;
  String? _batchId;
  String? _locationType;
  String? _exceptionState;
  List<ReportFilterOption> _products = const [];
  List<ReportFilterOption> _batches = const [];
  bool _loadingOptions = false;

  bool _busy = false;
  String? _error;

  bool get _hasMonth => widget.report.filters.contains('month');
  bool get _hasRange => widget.report.filters.contains('dateRange');
  bool get _showPeriod => _hasMonth || _hasRange;

  /// Whether the period controls should show a month or a range.
  bool get _monthMode => _hasMonth && !(_useRange && _hasRange);

  /// Anything the rep changed. Feeds the unsaved-changes guard, so backing out
  /// of a half-configured report asks first.
  late final _extras = FormExtras(() => [
        _month,
        _from,
        _to,
        _format,
        _useRange,
        _range,
        _status,
        _movementType,
        _productId,
        _batchId,
        _locationType,
        _exceptionState
      ]);

  @override
  void initState() {
    super.initState();
    if (widget.report.filters.contains('products') ||
        widget.report.filters.contains('batches')) {
      Future<void>.microtask(_loadOptions);
    }
  }

  Future<void> _loadOptions({String? productId}) async {
    setState(() => _loadingOptions = true);
    try {
      final api = ref.read(reportsApiProvider);
      final results = await Future.wait([
        if (widget.report.filters.contains('products')) api.products(),
        if (widget.report.filters.contains('batches'))
          api.batches(productId: productId),
      ]);
      if (!mounted) return;
      var index = 0;
      setState(() {
        if (widget.report.filters.contains('products')) {
          _products = results[index++];
        }
        if (widget.report.filters.contains('batches')) {
          _batches = results[index];
        }
        _loadingOptions = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _loadingOptions = false;
        _error = error is ReportError
            ? error.message
            : 'Could not load report filter options.';
      });
    }
  }

  ReportFilterValues _filters() {
    if (_monthMode) {
      return ReportFilterValues(
        month: '${_month.year.toString().padLeft(4, '0')}-'
            '${_month.month.toString().padLeft(2, '0')}',
        status: _status,
        productIds: _productId == null ? null : [_productId!],
        batchIds: _batchId == null ? null : [_batchId!],
        movementTypes: _movementType == null ? null : [_movementType!],
        locationTypes: _locationType == null ? null : [_locationType!],
        exceptionState: _exceptionState,
      );
    }
    // Resolved now rather than when the chip was tapped: a sheet left open
    // across midnight would otherwise send yesterday's window.
    final preset = _range.resolve(DateTime.now());
    return ReportFilterValues(
      from: preset?.$1 ?? _from,
      to: preset?.$2 ?? _to,
      status: _status,
      productIds: _productId == null ? null : [_productId!],
      batchIds: _batchId == null ? null : [_batchId!],
      movementTypes: _movementType == null ? null : [_movementType!],
      locationTypes: _locationType == null ? null : [_locationType!],
      exceptionState: _exceptionState,
    );
  }

  Future<void> _submit() async {
    if (!_monthMode && _range == ReportRange.custom && _from.isAfter(_to)) {
      setState(
          () => _error = 'The start date must be on or before the end date.');
      return;
    }

    setState(() {
      _busy = true;
      _error = null;
    });

    final api = ref.read(reportsApiProvider);
    try {
      if (widget.report.heavy) {
        await api.queue(widget.report, _format, _filters(),
            workspace: widget.workspace);
        if (!mounted) return;
        Navigator.of(context).pop(true);
        showAppSnack(
            context, 'Building your report — it will appear under Downloads');
      } else {
        await api.downloadAndShare(widget.report, _format, _filters(),
            workspace: widget.workspace);
        if (!mounted) return;
        Navigator.of(context).pop();
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e is ReportError ? e.message : 'Could not build that report.';
      });
    }
  }

  Future<void> _pickMonth() async {
    final picked = await showDatePicker(
      context: context,
      initialDate: _month,
      firstDate: DateTime(DateTime.now().year - 3),
      lastDate: DateTime.now(),
      // A month is chosen by picking any day in it; Flutter has no month picker,
      // and a custom one would be a lot of surface for one control.
      helpText: 'Pick any day in the month',
    );
    if (picked != null)
      setState(() => _month = DateTime(picked.year, picked.month));
  }

  Future<void> _pickDate({required bool isFrom}) async {
    final picked = await showDatePicker(
      context: context,
      initialDate: isFrom ? _from : _to,
      firstDate: DateTime(DateTime.now().year - 3),
      lastDate: DateTime.now(),
    );
    if (picked == null) return;
    setState(() {
      if (isFrom) {
        _from = picked;
      } else {
        _to = picked;
      }
      _error = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return UnsavedChangesGuard(
      alsoDirty: () => _extras.isDirty,
      title: 'Discard this report?',
      message: 'The period you picked has not been used yet.',
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(
            AppSpacing.lg,
            AppSpacing.lg,
            AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(widget.report.name, style: AppTextStyles.headingLg),
              const SizedBox(height: 4),
              Text(
                widget.report.description,
                style: AppTextStyles.bodySm
                    .copyWith(color: scheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.lg),
              if (_showPeriod) ...[
                if (_hasMonth && _hasRange)
                  SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment(value: false, label: Text('Month')),
                      ButtonSegment(value: true, label: Text('Date range')),
                    ],
                    selected: {_useRange},
                    showSelectedIcon: false,
                    onSelectionChanged: (s) =>
                        setState(() => _useRange = s.first),
                  ),
                const SizedBox(height: AppSpacing.md),
                if (_monthMode)
                  _PickerTile(
                    label: 'Month',
                    value: _monthLabel(_month),
                    icon: Icons.calendar_month_outlined,
                    onTap: _pickMonth,
                  )
                else ...[
                  Wrap(
                    spacing: AppSpacing.sm,
                    runSpacing: AppSpacing.xs,
                    children: [
                      for (final r in ReportRange.values)
                        ChoiceChip(
                          label: Text(r.label),
                          selected: _range == r,
                          showCheckmark: false,
                          onSelected: (_) => setState(() {
                            _range = r;
                            _error = null;
                          }),
                        ),
                    ],
                  ),
                  if (_range == ReportRange.custom) ...[
                    const SizedBox(height: AppSpacing.md),
                    _PickerTile(
                      label: 'From',
                      value: _dateLabel(_from),
                      icon: Icons.event_outlined,
                      onTap: () => _pickDate(isFrom: true),
                    ),
                    _PickerTile(
                      label: 'To',
                      value: _dateLabel(_to),
                      icon: Icons.event_outlined,
                      onTap: () => _pickDate(isFrom: false),
                    ),
                  ] else
                    Padding(
                      padding: const EdgeInsets.only(top: AppSpacing.sm),
                      child: Text(
                        _presetSummary(),
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant),
                      ),
                    ),
                ],
              ],
              if (widget.report.filters.contains('status')) ...[
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: _status,
                  decoration: const InputDecoration(labelText: 'Status'),
                  items: [
                    const DropdownMenuItem(
                        value: null, child: Text('All statuses')),
                    for (final option in widget.report.statusOptions)
                      DropdownMenuItem(
                          value: option['value'],
                          child: Text(
                              option['label'] ?? option['value'] ?? 'Status')),
                  ],
                  onChanged: (value) => setState(() => _status = value),
                ),
              ],
              if (widget.report.filters.contains('products')) ...[
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: _productId,
                  decoration: InputDecoration(
                    labelText: 'Product',
                    suffixIcon: _loadingOptions
                        ? const Padding(
                            padding: EdgeInsets.all(14),
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : null,
                  ),
                  items: [
                    const DropdownMenuItem(
                        value: null, child: Text('All products')),
                    for (final option in _products)
                      DropdownMenuItem(
                          value: option.value, child: Text(option.label)),
                  ],
                  onChanged: _loadingOptions
                      ? null
                      : (value) {
                          setState(() {
                            _productId = value;
                            _batchId = null;
                          });
                          if (widget.report.filters.contains('batches')) {
                            _loadOptions(productId: value);
                          }
                        },
                ),
              ],
              if (widget.report.filters.contains('batches')) ...[
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: _batchId,
                  decoration: const InputDecoration(labelText: 'Batch'),
                  items: [
                    const DropdownMenuItem(
                        value: null, child: Text('All batches')),
                    for (final option in _batches)
                      DropdownMenuItem(
                          value: option.value, child: Text(option.label)),
                  ],
                  onChanged: _loadingOptions
                      ? null
                      : (value) => setState(() => _batchId = value),
                ),
              ],
              if (widget.report.filters.contains('movementTypes')) ...[
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: _movementType,
                  decoration: const InputDecoration(labelText: 'Movement type'),
                  items: [
                    const DropdownMenuItem(
                        value: null, child: Text('All movement types')),
                    for (final value in const [
                      'receipt',
                      'reservation',
                      'release',
                      'dispatch',
                      'return',
                      'adjustment',
                      'write_off',
                      'quarantine',
                      'recalled'
                    ])
                      DropdownMenuItem(
                          value: value,
                          child: Text(value.replaceAll('_', ' '))),
                  ],
                  onChanged: (value) => setState(() => _movementType = value),
                ),
              ],
              if (widget.report.filters.contains('locations')) ...[
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: _locationType,
                  decoration: const InputDecoration(labelText: 'Location'),
                  items: const [
                    DropdownMenuItem(value: null, child: Text('All locations')),
                    DropdownMenuItem(
                        value: 'warehouse', child: Text('Warehouse')),
                    DropdownMenuItem(
                        value: 'territory', child: Text('Headquarter')),
                    DropdownMenuItem(
                        value: 'stockist', child: Text('Stockist')),
                  ],
                  onChanged: (value) => setState(() => _locationType = value),
                ),
              ],
              if (widget.report.filters.contains('exceptionState')) ...[
                const SizedBox(height: AppSpacing.md),
                DropdownButtonFormField<String>(
                  initialValue: _exceptionState,
                  decoration:
                      const InputDecoration(labelText: 'Exception state'),
                  items: const [
                    DropdownMenuItem(
                        value: null, child: Text('All exceptions')),
                    DropdownMenuItem(value: 'open', child: Text('Open')),
                    DropdownMenuItem(
                        value: 'resolved', child: Text('Resolved')),
                  ],
                  onChanged: (value) => setState(() => _exceptionState = value),
                ),
              ],
              if (widget.report.formats.length > 1) ...[
                const SizedBox(height: AppSpacing.md),
                SegmentedButton<ReportFormat>(
                  segments: [
                    for (final f in widget.report.formats)
                      ButtonSegment(
                        value: f,
                        label: Text(f.label),
                        icon: Icon(
                          f == ReportFormat.pdf
                              ? Icons.picture_as_pdf_outlined
                              : Icons.table_chart_outlined,
                        ),
                      ),
                  ],
                  selected: {_format},
                  showSelectedIcon: false,
                  onSelectionChanged: (s) => setState(() => _format = s.first),
                ),
                const SizedBox(height: 6),
                Text(
                  _format == ReportFormat.pdf
                      ? 'Formatted for printing and signing.'
                      : 'Opens in Excel as a filterable table.',
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant),
                ),
              ],
              if (widget.report.heavy) ...[
                const SizedBox(height: AppSpacing.md),
                Container(
                  padding: const EdgeInsets.all(AppSpacing.md),
                  decoration: BoxDecoration(
                    color: scheme.surfaceContainerHighest,
                    borderRadius: BorderRadius.circular(AppRadius.md),
                  ),
                  child: Text(
                    'This report builds in the background. It will appear under '
                    'Downloads when it is ready.',
                    style: AppTextStyles.bodySm
                        .copyWith(color: scheme.onSurfaceVariant),
                  ),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(
                  _error!,
                  style: AppTextStyles.bodySm.copyWith(color: AppColors.danger),
                ),
              ],
              const SizedBox(height: AppSpacing.xl),
              FilledButton(
                onPressed: _busy ? null : _submit,
                child: _busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                            strokeWidth: 2, color: Colors.white),
                      )
                    : Text(widget.report.heavy
                        ? 'Queue report'
                        : 'Generate and share'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  static const _months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];

  static String _monthLabel(DateTime d) => '${_months[d.month - 1]} ${d.year}';

  /// The dates a preset actually covers, spelled out.
  ///
  /// "Last month" is unambiguous to the person who picked it and not to the
  /// person reading the workbook a week later, so the window is shown.
  String _presetSummary() {
    final resolved = _range.resolve(DateTime.now());
    if (resolved == null) return '';
    return '${_dateLabel(resolved.$1)} to ${_dateLabel(resolved.$2)}';
  }

  static String _dateLabel(DateTime d) =>
      '${d.day.toString().padLeft(2, '0')} ${_months[d.month - 1].substring(0, 3)} ${d.year}';
}

class _PickerTile extends StatelessWidget {
  const _PickerTile({
    required this.label,
    required this.value,
    required this.icon,
    required this.onTap,
  });

  final String label;
  final String value;
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: InputDecorator(
          decoration: InputDecoration(
            labelText: label,
            prefixIcon: Icon(icon, size: 18, color: scheme.onSurfaceVariant),
          ),
          child: Text(value, style: AppTextStyles.bodyMd),
        ),
      ),
    );
  }
}
