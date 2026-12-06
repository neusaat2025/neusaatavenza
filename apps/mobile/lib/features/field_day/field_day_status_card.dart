import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/field_day_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/pr_card.dart';
import 'field_day_action_button.dart';
import 'field_day_controller.dart';

class FieldDayStatusCard extends ConsumerWidget {
  const FieldDayStatusCard({super.key, this.compact = false});
  final bool compact;

  /// The one-line summary under the heading.
  ///
  /// Worked time is summed across check-ins rather than measured from the first
  /// one, so a rep who took two hours for lunch does not read as having worked
  /// through it.
  static String _detail(FieldDaySessionModel session,
      {required bool active, required bool paused}) {
    final worked = session.workedToday();
    final hours = worked.inHours;
    final minutes = worked.inMinutes % 60;
    final duration = hours > 0 ? '${hours}h ${minutes}m' : '${minutes}m';
    final sessions = session.sessionCount;
    final sessionLabel = sessions > 1 ? '  |  $sessions check-ins' : '';

    if (active) {
      final since = session.openSegment?.startedAt ?? session.startedAt;
      return 'Since ${DateFormat.jm().format(since.toLocal())}'
          '  |  ${session.completedStops}/${session.stops.length} stops'
          '  |  ${session.distanceKm.toStringAsFixed(1)} km'
          '  |  $duration worked$sessionLabel';
    }
    if (paused) {
      final at = session.effectiveCheckoutAt ?? session.endedAt;
      return 'Checked out ${at == null ? 'pending sync' : DateFormat.jm().format(at.toLocal())}'
          '  |  $duration worked$sessionLabel'
          '  |  Check in again to resume tracking';
    }
    final at = session.effectiveCheckoutAt;
    return 'Effective checkout ${at == null ? 'pending sync' : DateFormat.jm().format(at.toLocal())}'
        '  |  $duration worked$sessionLabel';
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final fieldDay = ref.watch(fieldDayControllerProvider);
    return fieldDay.when(
      loading: () => const PrCard(child: LinearProgressIndicator()),
      error: (error, _) => PrCard(
        accentColor: AppColors.danger,
        child: Row(children: [
          const Icon(Icons.error_outline_rounded, color: AppColors.danger),
          const SizedBox(width: AppSpacing.md),
          Expanded(
              child: Text(FieldDayController.readableError(error),
                  maxLines: 3, overflow: TextOverflow.ellipsis)),
          IconButton(
              onPressed: () => ref.invalidate(fieldDayControllerProvider),
              icon: const Icon(Icons.refresh_rounded),
              tooltip: 'Retry'),
        ]),
      ),
      data: (session) {
        if (compact) {
          return Padding(
              padding: const EdgeInsets.all(10),
              child: LayoutBuilder(builder: (context, box) {
                final title = session == null
                    ? 'Ready for your day'
                    : session.active
                        ? 'Your field day is active'
                        : session.paused
                            ? 'Checked out · Resume when ready'
                            : 'Workday complete';
                final label = Row(children: [
                  const Icon(Icons.badge_outlined,
                      color: AppColors.brand600, size: 22),
                  const SizedBox(width: 10),
                  Expanded(
                      child: Text(title,
                          style: Theme.of(context).textTheme.titleSmall))
                ]);
                final action =
                    FieldDayActionButton(session: session, expanded: false);
                return box.maxWidth < 420 ||
                        MediaQuery.textScalerOf(context).scale(14) > 22
                    ? Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [label, const SizedBox(height: 8), action])
                    : Row(children: [
                        Expanded(child: label),
                        const SizedBox(width: 12),
                        action
                      ]);
              }));
        }
        if (session == null) {
          return PrCard(
            accentColor: AppColors.brand500,
            child: Row(children: [
              Container(
                width: 44,
                height: 44,
                decoration: BoxDecoration(
                    color: AppColors.brand500.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(AppRadius.md)),
                child:
                    const Icon(Icons.badge_outlined, color: AppColors.brand600),
              ),
              const SizedBox(width: AppSpacing.md),
              const Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                    Text('Ready for field work',
                        style: AppTextStyles.headingSm),
                    SizedBox(height: 2),
                    Text('Verify your identity and begin route tracking.',
                        style: AppTextStyles.bodySm),
                  ])),
              const SizedBox(width: AppSpacing.md),
              const FieldDayActionButton(session: null, expanded: false),
            ]),
          );
        }
        final active = session.active;
        // `paused` is a rep on a break, not a finished day: they can and often
        // will check in again this afternoon. Only `completed` and
        // `auto_closed` are terminal, and both only happen at the local-day
        // boundary.
        final paused = session.paused;
        final statusTone = active
            ? StatusTone.success
            : paused
                ? StatusTone.info
                : session.status == 'auto_closed'
                    ? StatusTone.warning
                    : StatusTone.neutral;
        final accent = active
            ? AppColors.success
            : paused
                ? AppColors.warning
                : AppColors.brand500;
        return PrCard(
          accentColor: accent,
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Icon(
                active
                    ? Icons.my_location_rounded
                    : paused
                        ? Icons.pause_circle_outline_rounded
                        : Icons.task_alt_rounded,
                color: accent,
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Text(
                  active
                      ? 'Field day active'
                      : paused
                          ? 'Checked out'
                          : 'Field day ${session.status.replaceAll('_', ' ')}',
                  style: AppTextStyles.headingSm,
                ),
              ),
              StatusBadge(session.trackingHealth, tone: statusTone),
            ]),
            const SizedBox(height: AppSpacing.sm),
            Text(
              _detail(session, active: active, paused: paused),
              style: AppTextStyles.bodySm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
            // Always rendered. A `compact` flag used to suppress the action,
            // and My Day passed it whenever a day was active — so the screen a
            // rep works from was the one screen with no way to check out.
            const SizedBox(height: AppSpacing.md),
            FieldDayActionButton(session: session),
          ]),
        );
      },
    );
  }
}
