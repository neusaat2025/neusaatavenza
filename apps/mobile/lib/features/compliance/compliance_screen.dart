import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart' as ll;

import '../../core/api/compliance_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/kpi_metric_card.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';

final _dateTimeFmt = DateFormat('d MMM yy, HH:mm');

/// Location compliance — visits flagged for location verification.
///
/// Was list-only on mobile via the generic module screen (a raw
/// `/fraud/visits?status=open` dump with no summary, no filter, and no way to
/// review anything). Rebuilt with everything web has: the summary cards, the
/// common-patterns chips, the open/cleared/all filter, "Mark as reviewed",
/// and the location-trail map.
///
/// Copy convention preserved from web: never the words "fraud" or "cheat" in
/// user-facing text — this is framed as location verification.
class ComplianceScreen extends ConsumerStatefulWidget {
  const ComplianceScreen({super.key});

  @override
  ConsumerState<ComplianceScreen> createState() => _ComplianceScreenState();
}

class _ComplianceScreenState extends ConsumerState<ComplianceScreen> {
  ComplianceStatusFilter _status = ComplianceStatusFilter.open;

  @override
  Widget build(BuildContext context) {
    final items = ref.watch(complianceItemsProvider(_status));
    final summary = ref.watch(complianceSummaryProvider);

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      body: PrRefreshIndicator(
        onRefresh: () async {
          ref.invalidate(complianceItemsProvider(_status));
          ref.invalidate(complianceSummaryProvider);
        },
        child: CustomScrollView(
          slivers: [
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
              sliver: SliverToBoxAdapter(child: _SummaryStrip(summary: summary)),
            ),
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
              sliver: SliverToBoxAdapter(child: _TopFlags(summary: summary)),
            ),
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
              sliver: SliverToBoxAdapter(
                child: PrFilterChips<ComplianceStatusFilter>(
                  options: [
                    for (final f in ComplianceStatusFilter.values) PrFilterOption(value: f, label: f.label),
                  ],
                  selected: _status,
                  onSelected: (v) => setState(() => _status = v ?? ComplianceStatusFilter.open),
                ),
              ),
            ),
            items.when(
              loading: () => const SliverToBoxAdapter(
                child: Padding(
                  padding: EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                  child: Column(children: [SkeletonCard(height: 96), SkeletonCard(height: 96)]),
                ),
              ),
              error: (error, _) => SliverToBoxAdapter(
                child: EmptyStateView(
                  icon: Icons.cloud_off_outlined,
                  title: 'Could not load',
                  description: error is DioException && error.response?.statusCode == 403
                      ? 'Your role does not have access to location compliance.'
                      : 'Check your connection and try again.',
                ),
              ),
              data: (list) {
                if (list.isEmpty) {
                  return SliverToBoxAdapter(
                    child: EmptyStateView(
                      icon: Icons.verified_user_outlined,
                      title: _status == ComplianceStatusFilter.open
                          ? 'Nothing to review'
                          : 'No records in this filter',
                      description: _status == ComplianceStatusFilter.open
                          ? 'All current visits are verified.'
                          : 'Change the status filter to see additional records.',
                    ),
                  );
                }
                return SliverList.separated(
                  itemCount: list.length,
                  separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                  itemBuilder: (context, i) => Padding(
                    padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                    child: _ComplianceCard(
                      item: list[i],
                      onMap: () => _openTrail(list[i]),
                      onClear: list[i].isCleared ? null : () => _clear(list[i]),
                    ),
                  ),
                );
              },
            ),
            const SliverPadding(padding: EdgeInsets.only(bottom: AppSpacing.xxl)),
          ],
        ),
      ),
    );
  }

  void _openTrail(ComplianceItem item) {
    showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _TrailSheet(item: item),
    );
  }

  Future<void> _clear(ComplianceItem item) async {
    final controller = TextEditingController();
    final reason = await showDialog<String>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Text('Mark as reviewed'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('${item.repName} · ${item.doctorName}', style: AppTextStyles.bodySm),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: controller,
                autofocus: true,
                maxLines: 3,
                decoration: const InputDecoration(
                  labelText: 'Reason / context *',
                  hintText: 'Kept on the audit trail…',
                ),
                onChanged: (_) => setDialogState(() {}),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.of(ctx).pop(), child: const Text('Cancel')),
            FilledButton(
              // The API rejects anything under 3 characters, so the button
              // stays disabled rather than letting it round-trip to a 400.
              onPressed: controller.text.trim().length < 3 ? null : () => Navigator.of(ctx).pop(controller.text.trim()),
              child: const Text('Mark as reviewed'),
            ),
          ],
        ),
      ),
    );
    controller.dispose();
    if (reason == null || !mounted) return;

    try {
      final ok = await ref.read(complianceApiProvider).clear(item.id, reason);
      if (!mounted) return;
      showAppSnack(context, ok ? 'Marked as reviewed' : 'Could not update. Try again.', error: !ok);
      ref.invalidate(complianceItemsProvider(_status));
      ref.invalidate(complianceSummaryProvider);
    } on DioException catch (error) {
      if (!mounted) return;
      final message = error.response?.data is Map ? (error.response!.data as Map)['error']?.toString() : null;
      showAppSnack(context, message ?? 'Could not update. Try again.', error: true);
    }
  }
}

class _SummaryStrip extends StatelessWidget {
  const _SummaryStrip({required this.summary});
  final AsyncValue<ComplianceSummary> summary;

  @override
  Widget build(BuildContext context) {
    return summary.when(
      loading: () => const ResponsiveGrid(
        minItemWidth: 150,
        children: [
          SkeletonBox(height: 96, radius: AppRadius.lg),
          SkeletonBox(height: 96, radius: AppRadius.lg),
          SkeletonBox(height: 96, radius: AppRadius.lg),
        ],
      ),
      error: (_, __) => const SizedBox.shrink(),
      data: (s) => ResponsiveGrid(
        minItemWidth: 150,
        children: [
          KpiMetricCard(
            title: 'Pending review',
            value: '${s.totalOpen}',
            icon: Icons.pending_actions_outlined,
            accentColor: s.totalOpen > 0 ? AppColors.warning : AppColors.success,
            subtitle: s.totalOpen > 0 ? 'Awaiting verification' : 'All clear',
          ),
          KpiMetricCard(
            title: 'Cleared',
            value: '${s.totalCleared}',
            icon: Icons.verified_outlined,
            accentColor: AppColors.success,
            subtitle: 'Reviewed and closed',
          ),
          KpiMetricCard(
            title: 'Total flagged',
            value: '${s.totalFlagged}',
            icon: Icons.flag_outlined,
            accentColor: AppColors.brand500,
            subtitle: 'All time',
          ),
        ],
      ),
    );
  }
}

class _TopFlags extends StatelessWidget {
  const _TopFlags({required this.summary});
  final AsyncValue<ComplianceSummary> summary;

  @override
  Widget build(BuildContext context) {
    final s = summary.valueOrNull;
    if (s == null || s.topFlags.isEmpty) return const SizedBox.shrink();
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Common patterns', style: AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w700)),
          const SizedBox(height: AppSpacing.sm),
          Wrap(
            spacing: AppSpacing.xs,
            runSpacing: AppSpacing.xs,
            children: [
              for (final f in s.topFlags)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 4),
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
                    borderRadius: BorderRadius.circular(AppRadius.full),
                  ),
                  child: Text('${humaniseComplianceFlag(f.flag)} · ${f.count}',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ComplianceCard extends StatelessWidget {
  const _ComplianceCard({required this.item, required this.onMap, required this.onClear});
  final ComplianceItem item;
  final VoidCallback onMap;
  final VoidCallback? onClear;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final (bg, fg) = _toneColors(item.tone);

    return PrCard(
      accentColor: item.tone == ComplianceScoreTone.danger ? AppColors.danger : null,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(item.repName, style: AppTextStyles.headingSm),
                    Text(item.doctorName, style: AppTextStyles.labelSm.copyWith(color: muted)),
                    Text(_dateTimeFmt.format(item.visitDate),
                        style: AppTextStyles.labelSm.copyWith(color: muted, fontSize: 10)),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 2),
                decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(AppRadius.sm)),
                child: Text('${item.fraudScore}',
                    style: AppTextStyles.labelMd.copyWith(color: fg, fontWeight: FontWeight.w700)),
              ),
            ],
          ),
          if (item.flags.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: AppSpacing.xs,
              runSpacing: 4,
              children: [
                for (final flag in item.flags)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 2),
                    decoration: BoxDecoration(
                      color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Text(humaniseComplianceFlag(flag),
                        style: AppTextStyles.labelSm.copyWith(color: muted)),
                  ),
              ],
            ),
          ],
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              TextButton.icon(
                onPressed: onMap,
                icon: const Icon(Icons.map_outlined, size: 16),
                label: const Text('Map'),
              ),
              const Spacer(),
              if (item.isCleared)
                Text('Reviewed', style: AppTextStyles.labelMd.copyWith(color: AppColors.success))
              else
                OutlinedButton(onPressed: onClear, child: const Text('Mark as reviewed')),
            ],
          ),
        ],
      ),
    );
  }

  static (Color, Color) _toneColors(ComplianceScoreTone tone) => switch (tone) {
        ComplianceScoreTone.danger => (AppColors.danger.withValues(alpha: 0.14), AppColors.danger),
        ComplianceScoreTone.warning => (AppColors.warning.withValues(alpha: 0.16), AppColors.warning),
        ComplianceScoreTone.success => (AppColors.success.withValues(alpha: 0.14), AppColors.success),
        ComplianceScoreTone.neutral => (AppColors.brand500.withValues(alpha: 0.14), AppColors.brand500),
      };
}

/// Location trail: the clinic geofence, the check-in pin, and the GPS trail.
class _TrailSheet extends ConsumerWidget {
  const _TrailSheet({required this.item});
  final ComplianceItem item;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final trail = ref.watch(complianceTrailProvider(item.id));
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.85,
      maxChildSize: 0.95,
      builder: (context, controller) => Material(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 40, height: 4,
                      margin: const EdgeInsets.only(bottom: AppSpacing.md),
                      decoration: BoxDecoration(
                        color: Theme.of(context).dividerColor,
                        borderRadius: BorderRadius.circular(AppRadius.full),
                      ),
                    ),
                  ),
                  Text('Location trail — ${item.repName}', style: AppTextStyles.headingLg),
                  Text('${item.doctorName} · ${_dateTimeFmt.format(item.visitDate)}',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                  const SizedBox(height: AppSpacing.sm),
                  Wrap(
                    spacing: AppSpacing.md,
                    children: [
                      _legend(const Color(0xFF10B981), 'Clinic (300m)'),
                      _legend(const Color(0xFFEF4444), 'Check-in'),
                      _legend(const Color(0xFF6366F1), 'GPS trail'),
                    ],
                  ),
                ],
              ),
            ),
            Expanded(
              child: Padding(
                padding: EdgeInsets.fromLTRB(20, AppSpacing.sm, 20, 20 + sheetBottomInset(context)),
                child: trail.when(
                  loading: () => const Center(child: CircularProgressIndicator()),
                  error: (error, _) => Center(
                    child: Text('Could not load the trail.',
                        style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
                  ),
                  data: (t) => _TrailMap(trail: t),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _legend(Color color, String label) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 4),
          Text(label, style: AppTextStyles.labelSm),
        ],
      );
}

class _TrailMap extends StatelessWidget {
  const _TrailMap({required this.trail});
  final ComplianceTrail trail;

  @override
  Widget build(BuildContext context) {
    final points = [for (final p in trail.trail) ll.LatLng(p.lat, p.lng)];
    final centre = trail.hasCheckIn
        ? ll.LatLng(trail.checkInLat!, trail.checkInLng!)
        : trail.hasDoctor
            ? ll.LatLng(trail.doctorLat!, trail.doctorLng!)
            : points.firstOrNull;

    if (centre == null) {
      return const EmptyStateView(
        icon: Icons.location_off_outlined,
        title: 'No location data',
        description: 'This visit has no recorded check-in or GPS trail.',
      );
    }

    return ClipRRect(
      borderRadius: BorderRadius.circular(AppRadius.lg),
      child: FlutterMap(
        options: MapOptions(initialCenter: centre, initialZoom: 15),
        children: [
          TileLayer(
            urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            userAgentPackageName: 'com.neusaat.avenza',
          ),
          // 300m clinic geofence — the "soft" radius the score is scored on.
          if (trail.hasDoctor)
            CircleLayer(
              circles: [
                CircleMarker(
                  point: ll.LatLng(trail.doctorLat!, trail.doctorLng!),
                  radius: 300,
                  useRadiusInMeter: true,
                  color: const Color(0xFF10B981).withValues(alpha: 0.15),
                  borderColor: const Color(0xFF10B981),
                  borderStrokeWidth: 2,
                ),
              ],
            ),
          if (points.length >= 2)
            PolylineLayer(
              polylines: [
                Polyline(points: points, strokeWidth: 3, color: const Color(0xFF6366F1)),
              ],
            ),
          MarkerLayer(
            markers: [
              for (final p in points)
                Marker(
                  point: p,
                  width: 10,
                  height: 10,
                  child: Container(
                    decoration: const BoxDecoration(color: Color(0xFF6366F1), shape: BoxShape.circle),
                  ),
                ),
              if (trail.hasDoctor)
                Marker(
                  point: ll.LatLng(trail.doctorLat!, trail.doctorLng!),
                  width: 32,
                  height: 32,
                  alignment: Alignment.topCenter,
                  child: const Icon(Icons.local_hospital, size: 28, color: Color(0xFF10B981)),
                ),
              if (trail.hasCheckIn)
                Marker(
                  point: ll.LatLng(trail.checkInLat!, trail.checkInLng!),
                  width: 36,
                  height: 36,
                  alignment: Alignment.topCenter,
                  child: const Icon(Icons.location_on, size: 32, color: Color(0xFFEF4444)),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
