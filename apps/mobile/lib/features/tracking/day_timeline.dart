import 'package:flutter/material.dart';
import '../../shared/format/ist_time.dart';
import 'package:latlong2/latlong.dart';

import '../../core/api/tracking_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/map/safe_map.dart';
import '../../shared/widgets/pr_badge.dart';

/// Badge colour for a visit or stop status.
///
/// One definition, used by the timeline and by anything else that renders a
/// visit state — the alternative is two switches that drift the first time a
/// new status is added server-side.
PrBadgeTone visitStatusTone(String status) => switch (status) {
      'completed' => PrBadgeTone.success,
      'in_progress' || 'checked_in' => PrBadgeTone.info,
      'planned' || 'arrived' => PrBadgeTone.brand,
      'missed' || 'skipped' => PrBadgeTone.danger,
      _ => PrBadgeTone.neutral,
    };

/// What kind of thing happened.
enum DayEventKind { checkIn, checkOut, visit, breakGap, milestone }

/// One entry in a day's timeline.
@immutable
class DayEvent {
  const DayEvent({
    required this.kind,
    required this.at,
    required this.title,
    this.subtitle,
    this.badge,
    this.badgeTone = PrBadgeTone.neutral,
    this.position,
  });

  final DayEventKind kind;
  final DateTime at;
  final String title;
  final String? subtitle;
  final String? badge;
  final PrBadgeTone badgeTone;

  /// Where on the map this happened. Null means the entry is not tappable —
  /// a break has no single location.
  final LatLng? position;

  IconData get icon => switch (kind) {
        DayEventKind.checkIn => Icons.login_rounded,
        DayEventKind.checkOut => Icons.logout_rounded,
        DayEventKind.visit => Icons.place_rounded,
        DayEventKind.breakGap => Icons.free_breakfast_outlined,
        DayEventKind.milestone => Icons.flag_outlined,
      };

  Color get color => switch (kind) {
        DayEventKind.checkIn => AppColors.success,
        DayEventKind.checkOut => AppColors.danger,
        DayEventKind.visit => AppColors.brand500,
        DayEventKind.breakGap => AppColors.warning,
        DayEventKind.milestone => AppColors.info,
      };
}

/// Merge a day's work sessions, visits and breaks into one ordered narrative.
///
/// The old panel showed visits only, which left the two things a manager checks
/// first — when the rep started and when they stopped — unrepresented, and made
/// a two-hour gap between visits indistinguishable from a two-minute one.
List<DayEvent> buildDayTimeline(DailyTrail day) {
  final events = <DayEvent>[];

  for (final segment in day.segments) {
    final start = segment.startedAt;
    if (start != null) {
      final at = segment.trail.isNotEmpty ? segment.trail.first : null;
      events.add(DayEvent(
        kind: DayEventKind.checkIn,
        at: start,
        title: day.segments.length > 1 ? 'Checked in (${segment.sequence})' : 'Checked in',
        subtitle: '${segment.distanceKm.toStringAsFixed(1)} km travelled this session',
        position: at == null ? null : safeLatLng(at.lat, at.lng),
      ));
    }

    final end = segment.effectiveEndAt ?? segment.endedAt;
    if (end != null && !segment.isOpen) {
      final at = segment.trail.isNotEmpty ? segment.trail.last : null;
      events.add(DayEvent(
        kind: DayEventKind.checkOut,
        at: end,
        title: day.segments.length > 1 ? 'Checked out (${segment.sequence})' : 'Checked out',
        subtitle: '${segment.activeMin ~/ 60}h ${segment.activeMin % 60}m on duty',
        badge: segment.status == 'auto_closed' ? 'no checkout' : null,
        badgeTone: PrBadgeTone.warning,
        position: at == null ? null : safeLatLng(at.lat, at.lng),
      ));
    }
  }

  // The gap between one check-out and the next check-in is a break, and saying
  // how long it was is the point — that is the number a manager questions.
  for (var i = 1; i < day.segments.length; i++) {
    final previousEnd = day.segments[i - 1].effectiveEndAt ?? day.segments[i - 1].endedAt;
    final nextStart = day.segments[i].startedAt;
    if (previousEnd == null || nextStart == null) continue;
    final minutes = nextStart.difference(previousEnd).inMinutes;
    if (minutes <= 0) continue;
    events.add(DayEvent(
      kind: DayEventKind.breakGap,
      at: previousEnd,
      title: 'Break',
      subtitle: '${minutes ~/ 60 > 0 ? '${minutes ~/ 60}h ' : ''}${minutes % 60}m '
          'until ${formatIst(nextStart, pattern: 'h:mm a')}',
    ));
  }

  for (final visit in day.visits) {
    // A visit with no recorded arrival has no place on a chronology; it is
    // still listed by the stop list, which is ordered by plan rather than time.
    final at = visit.arrivedAt ?? visit.scheduledAt;
    if (at == null) continue;
    final dwell = visit.dwellMinutes;
    events.add(DayEvent(
      kind: DayEventKind.visit,
      at: at,
      title: visit.name,
      subtitle: [
        if (visit.arrivedAt == null) 'planned',
        if (visit.departedAt != null && visit.departedAt != visit.arrivedAt)
          'left ${formatIst(visit.departedAt!, pattern: 'h:mm a')}',
        if (dwell != null) '$dwell min on site',
      ].join(' · '),
      badge: visit.status.replaceAll('_', ' '),
      badgeTone: visitStatusTone(visit.status),
      position: safeLatLng(visit.lat, visit.lng),
    ));
  }

  // Furthest point of the day: a cheap, genuinely useful milestone — it answers
  // "how far out did they actually get?" without another request.
  final furthest = _furthestPoint(day);
  if (furthest != null) {
    events.add(DayEvent(
      kind: DayEventKind.milestone,
      at: furthest.$1.at,
      title: 'Furthest point',
      subtitle: '${furthest.$2.toStringAsFixed(1)} km from where the day started',
      position: safeLatLng(furthest.$1.lat, furthest.$1.lng),
    ));
  }

  events.sort((a, b) => a.at.compareTo(b.at));
  return events;
}

/// The trail point furthest from the day's first fix, with that distance in km.
(TrailPoint, double)? _furthestPoint(DailyTrail day) {
  if (day.trail.length < 2) return null;
  final origin = day.trail.first;
  const distance = Distance();
  TrailPoint? best;
  var bestKm = 0.0;
  for (final point in day.trail) {
    final km = distance.as(
      LengthUnit.Kilometer,
      LatLng(origin.lat, origin.lng),
      LatLng(point.lat, point.lng),
    );
    if (km > bestKm) {
      bestKm = km;
      best = point;
    }
  }
  // Under a kilometre is not a milestone, it is noise.
  if (best == null || bestKm < 1) return null;
  return (best, bestKm);
}

/// One timeline row, with the connecting rail drawn between entries.
class DayTimelineTile extends StatelessWidget {
  const DayTimelineTile({required this.event, this.onTap, super.key});

  final DayEvent event;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.sm),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
              width: 58,
              child: Text(
                formatIst(event.at, pattern: 'h:mm a'),
                style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
            ),
            Column(
              children: [
                Container(
                  width: 26,
                  height: 26,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: event.color.withValues(alpha: 0.14),
                    shape: BoxShape.circle,
                  ),
                  child: Icon(event.icon, size: 14, color: event.color),
                ),
              ],
            ),
            const SizedBox(width: AppSpacing.md),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          event.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600),
                        ),
                      ),
                      if (event.badge != null) PrBadge(event.badge!, tone: event.badgeTone),
                    ],
                  ),
                  if (event.subtitle != null && event.subtitle!.isNotEmpty)
                    Text(
                      event.subtitle!,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                ],
              ),
            ),
            if (onTap != null)
              Icon(Icons.my_location_rounded, size: 15, color: theme.colorScheme.onSurfaceVariant),
          ],
        ),
      ),
    );
  }
}
