import 'package:flutter/material.dart';

import '../../core/api/tour_plan_api.dart';
import '../../core/theme/tokens.dart';

/// Colour scheme for a work type, mirroring web's `WTS` table.
class WorkTypeStyle {
  const WorkTypeStyle(this.color, this.label, this.icon);
  final Color color;
  final String label;
  final IconData icon;

  Color fill(Brightness b) => color.withValues(alpha: b == Brightness.dark ? 0.20 : 0.12);
  Color border(Brightness b) => color.withValues(alpha: b == Brightness.dark ? 0.45 : 0.30);
}

const Map<String, WorkTypeStyle> workTypeStyles = {
  'field': WorkTypeStyle(AppColors.brand500, 'Field', Icons.directions_walk),
  'office': WorkTypeStyle(AppColors.textMutedLight, 'Admin Activity', Icons.business_center_outlined),
  'meeting': WorkTypeStyle(AppColors.sales500, 'Meeting', Icons.groups_outlined),
  'training': WorkTypeStyle(AppColors.warning, 'Training', Icons.school_outlined),
  'travel': WorkTypeStyle(AppColors.success, 'Travel', Icons.route_outlined),
  'leave': WorkTypeStyle(AppColors.warning, 'Leave', Icons.beach_access_outlined),
  'holiday': WorkTypeStyle(AppColors.success, 'Holiday', Icons.celebration_outlined),
};

WorkTypeStyle styleFor(String workType) =>
    workTypeStyles[workType] ?? workTypeStyles['field']!;

/// Month calendar of planned days.
///
/// Mobile previously rendered the plan as a flat list, so a rep could not see
/// the shape of their month — which weeks were empty, whether a working day
/// fell on a weekend — and could only append days, never open one.
class TourCalendar extends StatelessWidget {
  const TourCalendar({
    required this.month,
    required this.days,
    required this.editable,
    required this.onDayTap,
    this.blankEditableFrom,
    this.lockedBefore,
    super.key,
  });

  /// `YYYY-MM`.
  final String month;
  final List<TourPlanDay> days;
  final bool editable;
  /// Server-calculated tenant-local first date on which an empty approved
  /// calendar cell may be proposed as an added-day amendment.
  final String? blankEditableFrom;
  final String? lockedBefore;

  /// Fires with the tapped date and the day already planned on it, if any.
  final void Function(DateTime date, TourPlanDay? existing) onDayTap;

  static const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  @override
  Widget build(BuildContext context) {
    final brightness = Theme.of(context).brightness;
    final scheme = Theme.of(context).colorScheme;

    final parts = month.split('-');
    final year = int.tryParse(parts.first) ?? DateTime.now().year;
    final mo = parts.length > 1 ? (int.tryParse(parts[1]) ?? DateTime.now().month) : DateTime.now().month;

    final totalDays = DateTime(year, mo + 1, 0).day;
    // DateTime.weekday is 1=Mon..7=Sun, so a Monday-first grid offsets by w-1.
    final startOffset = DateTime(year, mo, 1).weekday - 1;

    final now = DateTime.now();
    final todayKey = dateKey(DateTime(now.year, now.month, now.day));
    final byDate = {for (final d in days) d.key: d};

    final cells = <int?>[
      ...List<int?>.filled(startOffset, null),
      ...List<int>.generate(totalDays, (i) => i + 1),
    ];
    while (cells.length % 7 != 0) {
      cells.add(null);
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            for (var i = 0; i < _weekdays.length; i++)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Text(
                    _weekdays[i],
                    textAlign: TextAlign.center,
                    style: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.6,
                      color: i >= 5 ? AppColors.warning : scheme.onSurfaceVariant,
                    ),
                  ),
                ),
              ),
          ],
        ),
        GridView.count(
          crossAxisCount: 7,
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          mainAxisSpacing: 4,
          crossAxisSpacing: 4,
          childAspectRatio: 0.82,
          children: [
            for (var idx = 0; idx < cells.length; idx++)
              _cell(context, cells[idx], idx, year, mo, startOffset, byDate, todayKey, brightness, scheme),
          ],
        ),
        const SizedBox(height: AppSpacing.md),
        _Legend(editable: editable, historicalTypes: days.map((d) => d.workType).toSet()),
      ],
    );
  }

  Widget _cell(
    BuildContext context,
    int? day,
    int idx,
    int year,
    int mo,
    int startOffset,
    Map<String, TourPlanDay> byDate,
    String todayKey,
    Brightness brightness,
    ColorScheme scheme,
  ) {
    if (day == null) return const SizedBox.shrink();

    final date = DateTime(year, mo, day);
    final key = dateKey(date);
    final planned = byDate[key];
    final isToday = key == todayKey;
    final isWeekend = (startOffset + day - 1) % 7 >= 5;
    final wts = planned == null ? null : styleFor(planned.workType);

    // A planned day stays tappable when the plan is locked so it can be read;
    // an empty one is only tappable while editing.
    final dateEditable = editable &&
        (lockedBefore == null || key.compareTo(lockedBefore!) >= 0);
    final blankAmendmentAllowed = planned == null && blankEditableFrom != null &&
        key.compareTo(blankEditableFrom!) >= 0;
    final tappable = dateEditable || planned != null || blankAmendmentAllowed;

    final background = wts != null
        ? wts.fill(brightness)
        : isWeekend
            ? scheme.onSurface.withValues(alpha: 0.04)
            : Colors.transparent;

    return Semantics(
      button: tappable,
      label: planned == null
          ? '$day, no plan'
          : '$day, ${workTypeLabel(planned.workType)}, ${planned.stopCount} stops',
      child: Material(
        color: background,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadius.md),
          onTap: tappable ? () => onDayTap(date, planned) : null,
          child: Opacity(
            opacity: tappable ? 1 : 0.45,
            child: Container(
              padding: const EdgeInsets.all(4),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(AppRadius.md),
                border: Border.all(
                  color: isToday
                      ? AppColors.brand500
                      : wts?.border(brightness) ?? scheme.outlineVariant.withValues(alpha: 0.5),
                  width: isToday ? 2 : 1,
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '$day',
                    style: AppTextStyles.labelSm.copyWith(
                      fontWeight: FontWeight.w700,
                      color: wts?.color ??
                          (isToday
                              ? AppColors.brand500
                              : isWeekend
                                  ? AppColors.warning
                                  : scheme.onSurfaceVariant),
                    ),
                  ),
                  if (planned != null) ...[
                    const Spacer(),
                    Icon(wts!.icon, size: 11, color: wts.color),
                    if (planned.stopCount > 0)
                      Text(
                        '${planned.stopCount}',
                        style: AppTextStyles.labelSm.copyWith(
                          fontSize: 9,
                          height: 1.1,
                          fontWeight: FontWeight.w700,
                          color: wts.color,
                        ),
                      ),
                  ] else if (dateEditable || blankAmendmentAllowed) ...[
                    const Spacer(),
                    Icon(Icons.add, size: 11, color: scheme.onSurfaceVariant.withValues(alpha: 0.4)),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Legend extends StatelessWidget {
  const _Legend({required this.editable, required this.historicalTypes});
  final bool editable;
  final Set<String> historicalTypes;

  @override
  Widget build(BuildContext context) {
    final brightness = Theme.of(context).brightness;
    final scheme = Theme.of(context).colorScheme;
    return Wrap(
      spacing: AppSpacing.md,
      runSpacing: 6,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        for (final entry in workTypeStyles.entries.where((entry) =>
            kWorkTypes.contains(entry.key) || historicalTypes.contains(entry.key)))
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 10,
                height: 10,
                decoration: BoxDecoration(
                  color: entry.value.fill(brightness),
                  border: Border.all(color: entry.value.border(brightness)),
                  borderRadius: BorderRadius.circular(3),
                ),
              ),
              const SizedBox(width: 5),
              Text(entry.value.label,
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            ],
          ),
        if (editable)
          Text('· Tap any day to plan it',
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
      ],
    );
  }
}
