import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';

import '../../core/api/territories_api.dart';
import '../../core/api/tracking_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/format/ist_time.dart';

Color presenceColor(RepPresence p) => switch (p) {
      RepPresence.online => AppColors.success,
      RepPresence.away => AppColors.warning,
      RepPresence.offline => AppColors.textMutedLight,
      RepPresence.onBreak => AppColors.info,
    };

PrBadgeTone presenceTone(RepPresence p) => switch (p) {
      RepPresence.online => PrBadgeTone.success,
      RepPresence.away => PrBadgeTone.warning,
      RepPresence.offline => PrBadgeTone.neutral,
      RepPresence.onBreak => PrBadgeTone.info,
    };

/// "Just now", "12m ago", "2h 5m ago" — the same wording web uses.
String relativeTime(DateTime at) {
  final minutes = DateTime.now().difference(at).inMinutes;
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return '${minutes}m ago';
  return '${minutes ~/ 60}h ${minutes % 60}m ago';
}

/// Apply the on-device filters and order the result.
///
/// Territory is deliberately not handled here: `/tracking/live` takes a
/// `territoryId` and scopes server-side, so filtering it again on the loaded
/// page would be wrong the moment a rep moved between territories.
List<LiveRep> visibleReps(
  List<LiveRep> all, {
  String search = '',
  RepPresence? presence,
}) {
  final q = search.trim().toLowerCase();
  final out = all.where((r) {
    if (presence != null && r.status != presence) return false;
    if (q.isEmpty) return true;
    return r.name.toLowerCase().contains(q) ||
        (r.territory?.name ?? '').toLowerCase().contains(q);
  }).toList();
  // Most-recently-seen first: an online rep is more actionable than one last
  // heard from yesterday. A rep who has checked in but has no fix yet sorts to
  // the top rather than the bottom — they are the most live thing on the
  // screen, and burying them under yesterday's rows is the behaviour this
  // whole change exists to remove.
  out.sort((a, b) {
    final aWaiting = a.liveState == LiveState.awaitingLocation;
    final bWaiting = b.liveState == LiveState.awaitingLocation;
    if (aWaiting != bWaiting) return aWaiting ? -1 : 1;
    final aSeen = a.lastSeen;
    final bSeen = b.lastSeen;
    if (aSeen == null && bSeen == null) return a.name.compareTo(b.name);
    if (aSeen == null) return 1;
    if (bSeen == null) return -1;
    return bSeen.compareTo(aSeen);
  });
  return out;
}

/// The team list beside the live map: counters, filters and rep cards.
class LiveTeamPanel extends StatelessWidget {
  const LiveTeamPanel({
    required this.reps,
    required this.totalCount,
    required this.summary,
    required this.territories,
    required this.search,
    required this.presence,
    required this.territoryId,
    required this.selectedId,
    required this.onSearch,
    required this.onPresence,
    required this.onTerritory,
    required this.onClear,
    required this.onSelect,
    required this.onViewDay,
    required this.onViewAlerts,
    super.key,
  });

  /// Already filtered by [visibleReps].
  final List<LiveRep> reps;
  final int totalCount;
  final TrackingSummary summary;
  final List<OperationalTerritory> territories;

  final String search;
  final RepPresence? presence;
  final String? territoryId;
  final String? selectedId;

  final ValueChanged<String> onSearch;
  final ValueChanged<RepPresence?> onPresence;
  final ValueChanged<String?> onTerritory;
  final VoidCallback onClear;
  final ValueChanged<LiveRep> onSelect;
  final ValueChanged<LiveRep> onViewDay;
  final ValueChanged<LiveRep> onViewAlerts;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
            child: Row(
              children: [
                _stat(context, 'Online', summary.online, AppColors.success),
                const SizedBox(width: 6),
                _stat(context, 'Away', summary.away, AppColors.warning),
                const SizedBox(width: 6),
                // Web shows Online / Away / Team and never surfaces offline,
                // which is the count a manager actually chases.
                _stat(context, 'Offline', summary.offline, AppColors.danger),
                const SizedBox(width: 6),
                _stat(context, 'On break', summary.onBreak, AppColors.info),
                const SizedBox(width: 6),
                _stat(context, 'Team', summary.totalMrs, AppColors.brand500),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
            child: TextField(
              decoration: InputDecoration(
                hintText: 'Search team member or Headquarter…',
                prefixIcon: const Icon(Icons.search),
                isDense: true,
                suffixIcon: search.isEmpty
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.close, size: 18),
                        onPressed: () => onSearch(''),
                      ),
              ),
              onChanged: onSearch,
            ),
          ),
          const SizedBox(height: AppSpacing.sm),
          _filters(),
          const SizedBox(height: AppSpacing.sm),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
            child: Text(
              '${reps.length} of $totalCount team member${totalCount == 1 ? '' : 's'}',
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
            ),
          ),
          const SizedBox(height: 4),
          Expanded(
            child: reps.isEmpty
                ? EmptyStateView(
                    icon: Icons.search_off_rounded,
                    title: 'Nothing matches',
                    description: 'Try a different search, status or Headquarter.',
                    action: OutlinedButton(
                        onPressed: onClear, child: const Text('Clear filters')),
                  )
                : ListView.separated(
                    padding: const EdgeInsets.fromLTRB(
                        AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xl),
                    itemCount: reps.length,
                    separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                    itemBuilder: (context, i) => RepCard(
                      rep: reps[i],
                      selected: selectedId == reps[i].mrId,
                      onTap: () => onSelect(reps[i]),
                      onViewDay: () => onViewDay(reps[i]),
                      onViewAlerts: () => onViewAlerts(reps[i]),
                    )
                        .animate(delay: (i.clamp(0, 10) * 30).ms)
                        .fadeIn(duration: 200.ms),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _stat(BuildContext context, String label, int value, Color color) {
    final scheme = Theme.of(context).colorScheme;
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm, horizontal: 4),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(AppRadius.md),
          border: Border.all(color: color.withValues(alpha: 0.22)),
        ),
        child: Column(
          children: [
            Text('$value',
                style: AppTextStyles.headingSm
                    .copyWith(color: color, fontWeight: FontWeight.w800)),
            Text(label,
                style: AppTextStyles.labelSm
                    .copyWith(color: scheme.onSurfaceVariant)),
          ],
        ),
      ),
    );
  }

  Widget _filters() => SizedBox(
        height: 36,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
          children: [
            _chip('All', presence == null && territoryId == null, () {
              onPresence(null);
              onTerritory(null);
            }),
            for (final p in RepPresence.values)
              _chip(p.label, presence == p, () => onPresence(presence == p ? null : p)),
            // `/tracking/live?territoryId=` has always been accepted; neither
            // client ever sent it, so an admin could not narrow a nationwide
            // team.
            if (territories.isNotEmpty) const VerticalDivider(width: 12),
            for (final t in territories)
              _chip(t.name, territoryId == t.id,
                  () => onTerritory(territoryId == t.id ? null : t.id)),
          ],
        ),
      );

  Widget _chip(String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 6),
        child: ChoiceChip(
          label: Text(label),
          selected: selected,
          showCheckmark: false,
          selectedColor: AppColors.brand500,
          labelStyle: AppTextStyles.labelSm.copyWith(
            fontWeight: FontWeight.w600,
            color: selected ? Colors.white : null,
          ),
          onSelected: (_) => onTap(),
        ),
      );
}

class RepCard extends StatelessWidget {
  const RepCard({
    required this.rep,
    required this.selected,
    required this.onTap,
    required this.onViewDay,
    required this.onViewAlerts,
    super.key,
  });

  final LiveRep rep;
  final bool selected;
  final VoidCallback onTap;
  final VoidCallback onViewDay;
  final VoidCallback onViewAlerts;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final fd = rep.fieldDay;

    return PrCard(
      accentColor: selected ? AppColors.brand500 : presenceColor(rep.status),
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 10,
                height: 10,
                decoration: BoxDecoration(
                    color: presenceColor(rep.status), shape: BoxShape.circle),
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Row(
                  children: [
                    Flexible(
                      child: Text(rep.name,
                          style: AppTextStyles.bodyMd
                              .copyWith(fontWeight: FontWeight.w600),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis),
                    ),
                    if (rep.role == 'manager') ...[
                      const SizedBox(width: 6),
                      const PrBadge('Manager', tone: PrBadgeTone.info),
                    ],
                  ],
                ),
              ),
              if (rep.batteryLow)
                const Padding(
                  padding: EdgeInsets.only(right: 4),
                  child: Icon(Icons.battery_alert_rounded,
                      size: 15, color: AppColors.danger),
                ),
              PrBadge(rep.statusLabel, tone: presenceTone(rep.status)),
            ],
          ),
          const SizedBox(height: 3),
          Text(
            '${rep.territory?.name ?? '—'} · '
            '${rep.todayVisits} visit${rep.todayVisits == 1 ? '' : 's'} today',
            style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 4),
          Wrap(
            spacing: 5,
            runSpacing: 4,
            children: [
              // `paused` reads as "on break": a rep between check-ins has not
              // gone home, and the difference decides whether you call them.
              PrBadge(
                fd == null ? 'not started' : fd.statusLabel,
                tone: fd == null
                    ? PrBadgeTone.neutral
                    : fd.isActive
                        ? PrBadgeTone.success
                        : fd.isPaused
                            ? PrBadgeTone.info
                            : PrBadgeTone.warning,
              ),
              if (fd != null)
                PrBadge('${fd.completedStops}/${fd.plannedStops} stops',
                    tone: PrBadgeTone.info),
              if ((fd?.sessionCount ?? 0) > 1)
                PrBadge('${fd!.sessionCount} check-ins', tone: PrBadgeTone.neutral),
            ],
          ),
          const SizedBox(height: 5),
          Row(
            children: [
              Icon(Icons.schedule, size: 12, color: scheme.onSurfaceVariant),
              const SizedBox(width: 4),
              Expanded(
                child: Text(
                  [
                    // "Waiting for location" rather than a fabricated
                    // timestamp: this row previously defaulted to `now`, which
                    // told the manager the fix was current when none had ever
                    // arrived.
                    if (rep.lastSeen case final seen?)
                      '${relativeTime(seen)} (${formatIst(seen, pattern: 'hh:mm a')})'
                    else
                      rep.liveState.label,
                    if (rep.battery != null) '${rep.battery}%',
                    if (rep.isMoving) '${rep.speed!.toStringAsFixed(0)} km/h',
                    if (rep.accuracy != null) '±${rep.accuracy!.toStringAsFixed(0)}m',
                  ].join(' · '),
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              TextButton.icon(
                onPressed: onViewDay,
                style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(horizontal: 8)),
                icon: const Icon(Icons.route_outlined, size: 14),
                label: const Text('Day'),
              ),
              if ((fd?.openAlerts ?? 0) > 0)
                TextButton.icon(
                  onPressed: onViewAlerts,
                  style: TextButton.styleFrom(
                      foregroundColor: AppColors.danger,
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(horizontal: 8)),
                  icon: const Icon(Icons.warning_amber_rounded, size: 14),
                  label: Text('${fd!.openAlerts} alert${fd.openAlerts == 1 ? '' : 's'}'),
                ),
            ],
          ),
          if (fd?.nextStop != null) ...[
            const SizedBox(height: 3),
            Text('Next: ${fd!.nextStop}',
                style: AppTextStyles.labelSm.copyWith(color: AppColors.brand500),
                maxLines: 1,
                overflow: TextOverflow.ellipsis),
          ],
        ],
      ),
    );
  }
}
