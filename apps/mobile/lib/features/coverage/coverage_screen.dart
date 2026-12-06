import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/coverage_api.dart';
import '../../core/router/app_router.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import '../auth/auth_notifier.dart';
import 'coverage_targets_sheet.dart';
import 'coverage_widgets.dart';
import 'rep_coverage_sheet.dart';

String _monthKey(DateTime d) => coverageMonthKey(d);

String _shiftMonth(String month, int delta) {
  final parts = month.split('-');
  final y = int.tryParse(parts.first) ?? DateTime.now().year;
  final m = parts.length > 1 ? (int.tryParse(parts[1]) ?? 1) : 1;
  return _monthKey(DateTime(y, m + delta, 1));
}

class CoverageScreen extends ConsumerStatefulWidget {
  const CoverageScreen({super.key});

  @override
  ConsumerState<CoverageScreen> createState() => _CoverageScreenState();
}

class _CoverageScreenState extends ConsumerState<CoverageScreen> {
  late String _month = _monthKey(DateTime.now());
  CoverageEntity _entity = CoverageEntity.doctors;
  bool _busy = false;

  bool get _isCurrentMonth => _month == _monthKey(DateTime.now());

  /// Team views are `requireRole(["manager","admin","super_admin"])`, so gate
  /// on role rather than a permission a rep also holds.
  bool get _canSeeTeam {
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role;
    return role == 'manager' || role == 'admin' || role == 'super_admin';
  }

  void _setMonth(String month) => setState(() => _month = month);

  void _refresh() {
    ref.invalidate(myCoverageProvider(_month));
    ref.invalidate(coverageGapsProvider(_month));
    ref.invalidate(teamCoverageProvider(_month));
    for (final e in [CoverageEntity.chemists, CoverageEntity.farms]) {
      ref.invalidate(entityCoverageProvider((entity: e, month: _month)));
      ref.invalidate(teamEntityCoverageProvider((entity: e, month: _month)));
    }
  }

  void _planVisit(String doctorId) =>
      context.push('${AppRoutes.visits}/new?doctorId=$doctorId');

  // ── targets ────────────────────────────────────────────────────────────

  Future<void> _editTargets(CoveragePlan plan, {String? repId, String? repName}) async {
    final updated = await showAdaptiveSheet<CoveragePlan>(
      context: context,
      builder: (_) => CoverageTargetsSheet(plan: plan, repName: repName),
    );
    if (updated == null || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref.read(coverageApiProvider).savePlan(updated, repId: repId);
      _refresh();
      if (repId != null) {
        ref.invalidate(repCoverageProvider((repId: repId, month: _month)));
      }
      if (mounted) showAppSnack(context, 'Targets saved');
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not save targets'), error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _openRep(String repId, String repName) async {
    final action = await showAdaptiveSheet<RepSheetAction>(
      context: context,
      builder: (_) => RepCoverageSheet(
        repId: repId,
        repName: repName,
        month: _month,
        onPlanVisit: _planVisit,
      ),
    );
    if (action != RepSheetAction.editTargets || !mounted) return;
    final detail = ref.read(repCoverageProvider((repId: repId, month: _month))).valueOrNull;
    await _editTargets(
      detail?.plan ?? CoveragePlan.fallback,
      repId: repId,
      repName: repName,
    );
  }

  // ── build ──────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: PrRefreshIndicator(
        onRefresh: () async => _refresh(),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(
              AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xl),
          children: [
            _monthNav(),
            const SizedBox(height: AppSpacing.md),
            _entityTabs(),
            const SizedBox(height: AppSpacing.md),
            if (_entity == CoverageEntity.doctors)
              ..._doctorSections()
            else
              ..._entitySections(),
          ],
        ),
      ),
    );
  }

  Widget _monthNav() {
    final scheme = Theme.of(context).colorScheme;
    return Row(
      children: [
        IconButton(
          tooltip: 'Previous month',
          icon: const Icon(Icons.chevron_left),
          onPressed: () => _setMonth(_shiftMonth(_month, -1)),
        ),
        Expanded(
          child: GestureDetector(
            onTap: _pickMonth,
            behavior: HitTestBehavior.opaque,
            child: Column(
              children: [
                Text(formatCoverageMonth(_month),
                    textAlign: TextAlign.center, style: AppTextStyles.headingMd),
                if (!_isCurrentMonth)
                  GestureDetector(
                    onTap: () => _setMonth(_monthKey(DateTime.now())),
                    child: Text('This month',
                        style: AppTextStyles.labelSm.copyWith(
                          color: AppColors.brand500,
                          fontWeight: FontWeight.w600,
                        )),
                  )
                else
                  Text('Tap to pick a month',
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ),
        ),
        IconButton(
          tooltip: 'Next month',
          icon: const Icon(Icons.chevron_right),
          // Coverage is computed from completed visits, so a future month is
          // always empty — web disables this too.
          onPressed: _isCurrentMonth ? null : () => _setMonth(_shiftMonth(_month, 1)),
        ),
      ],
    );
  }

  Future<void> _pickMonth() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: DateTime.tryParse('$_month-01') ?? now,
      firstDate: DateTime(now.year - 2),
      lastDate: now,
      helpText: 'Pick any day in the month',
    );
    if (picked == null || !mounted) return;
    _setMonth(_monthKey(picked));
  }

  Widget _entityTabs() {
    return Row(
      children: [
        for (final e in CoverageEntity.values)
          Padding(
            padding: const EdgeInsets.only(right: AppSpacing.sm),
            child: ChoiceChip(
              label: Text(e.label),
              selected: _entity == e,
              onSelected: (_) => setState(() => _entity = e),
              selectedColor: AppColors.brand500,
              showCheckmark: false,
              labelStyle: AppTextStyles.bodySm.copyWith(
                fontWeight: FontWeight.w600,
                color: _entity == e ? Colors.white : null,
              ),
            ),
          ),
      ],
    );
  }

  // ── doctors ────────────────────────────────────────────────────────────

  List<Widget> _doctorSections() {
    final async = ref.watch(myCoverageProvider(_month));
    return [
      async.when(
        loading: () => const Column(children: [
          SkeletonCard(height: 118),
          SizedBox(height: AppSpacing.md),
          SkeletonCard(height: 180),
        ]),
        error: (e, _) => const EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: "Couldn't load coverage",
          description: 'Pull down to try again.',
        ),
        data: (data) {
          final m = data.metrics;
          final plan = data.plan;
          final onTarget = m.coveragePct >= plan.coverageTargetPct;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _targetsBar(plan),
              const SizedBox(height: AppSpacing.md),
              SizedBox(
                height: 118,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  children: [
                    PrKpiCard(
                      label: 'Coverage',
                      value: '${m.coveragePct}%',
                      icon: Icons.track_changes_outlined,
                      color: onTarget ? AppColors.success : AppColors.warning,
                      trend: 'goal ${plan.coverageTargetPct}%',
                      trendUp: onTarget,
                    ),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(
                        label: 'Call average',
                        value: '${m.callAverage}×',
                        icon: Icons.trending_up,
                        color: AppColors.brand500,
                        trend: '${m.totalCalls} calls'),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(
                        label: 'Doctors met',
                        value: '${m.visited}',
                        icon: Icons.people_alt_outlined,
                        color: AppColors.info,
                        trend: 'of ${m.universe}'),
                    const SizedBox(width: AppSpacing.sm),
                    PrKpiCard(
                        label: 'Missed calls',
                        value: '${m.missedCount}',
                        icon: Icons.cancel_outlined,
                        color: AppColors.danger),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              _sectionTitle('Coverage & frequency by tier'),
              const SizedBox(height: AppSpacing.sm),
              for (final t in const ['A', 'B', 'C'])
                TierCard(tier: t, data: m.tier(t), freqTarget: plan.freqFor(t)),
            ],
          );
        },
      ),
      if (_canSeeTeam) ...[
        const SizedBox(height: AppSpacing.lg),
        _teamSection(),
      ],
      const SizedBox(height: AppSpacing.lg),
      _gapsSection(),
    ];
  }

  /// Current targets, and the way in to change them.
  Widget _targetsBar(CoveragePlan plan) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      onTap: _busy ? null : () => _editTargets(plan),
      child: Row(
        children: [
          const Icon(Icons.tune, size: 18, color: AppColors.brand500),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Frequency targets',
                    style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
                Text(
                  'A ${plan.tierAFreq}/mo · B ${plan.tierBFreq}/mo · '
                  'C ${plan.tierCFreq}/mo · goal ${plan.coverageTargetPct}%',
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
          if (_busy)
            const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
          else
            Icon(Icons.chevron_right, size: 18, color: scheme.onSurfaceVariant),
        ],
      ),
    );
  }

  Widget _teamSection() {
    final async = ref.watch(teamCoverageProvider(_month));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _sectionTitle('Coverage by rep'),
        const SizedBox(height: AppSpacing.sm),
        async.when(
          loading: () => const SkeletonCard(height: 140),
          error: (e, _) => Text('Could not load team coverage.',
              style: AppTextStyles.bodySm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant)),
          data: (rows) {
            if (rows.isEmpty) {
              return const EmptyStateView(
                icon: Icons.groups_outlined,
                title: 'No team coverage',
                description: 'Assign reps to see their coverage here.',
              );
            }
            return Column(
              children: [
                for (final r in rows)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: _TeamRow(
                      row: r,
                      onTap: () => _openRep(r.repId, r.repName),
                      onEditTargets: () => _editTargets(
                        CoveragePlan.fallback,
                        repId: r.repId,
                        repName: r.repName,
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
      ],
    );
  }

  Widget _gapsSection() {
    final scheme = Theme.of(context).colorScheme;
    final async = ref.watch(coverageGapsProvider(_month));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(child: _sectionTitle('Coverage gaps — overdue doctors')),
            async.maybeWhen(
              data: (items) => items.isEmpty
                  ? const SizedBox.shrink()
                  : PrBadge('${items.length} overdue', tone: PrBadgeTone.danger),
              orElse: () => const SizedBox.shrink(),
            ),
          ],
        ),
        const SizedBox(height: 4),
        Text(
          'Doctors visited at least once in the last 90 days who have had no '
          'completed visit this month. Gap days count from their last completed '
          'visit, longest first.',
          style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
        ),
        const SizedBox(height: AppSpacing.sm),
        async.when(
          loading: () => const SkeletonCard(height: 84),
          error: (e, _) => Text('Could not load gaps.',
              style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant)),
          data: (items) => items.isEmpty
              ? const Padding(
                  padding: EdgeInsets.symmetric(vertical: AppSpacing.lg),
                  child: EmptyStateView(
                    icon: Icons.verified_outlined,
                    title: 'No gaps',
                    description: 'Every doctor in your universe has been met this month.',
                  ),
                )
              : Column(
                  children: [
                    for (var i = 0; i < items.length; i++)
                      Padding(
                        padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                        child: GapTile(
                          gap: items[i],
                          onPlanVisit: () => _planVisit(items[i].doctorId),
                        ).animate(delay: (40 * i).ms).fadeIn(duration: 220.ms),
                      ),
                  ],
                ),
        ),
      ],
    );
  }

  // ── chemists / farms ───────────────────────────────────────────────────

  List<Widget> _entitySections() {
    final label = _entity.label;
    final async = ref.watch(entityCoverageProvider((entity: _entity, month: _month)));
    return [
      async.when(
        loading: () => const SkeletonCard(height: 118),
        error: (e, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: "Couldn't load $label coverage",
          description: 'Pull down to try again.',
        ),
        data: (m) => SizedBox(
          height: 118,
          child: ListView(
            scrollDirection: Axis.horizontal,
            children: [
              PrKpiCard(
                label: 'Coverage',
                value: '${m.coveragePct}%',
                icon: Icons.track_changes_outlined,
                color: m.coveragePct >= 80 ? AppColors.success : AppColors.warning,
                trend: '${m.visited} of ${m.universe}',
                trendUp: m.coveragePct >= 80,
              ),
              const SizedBox(width: AppSpacing.sm),
              PrKpiCard(
                  label: 'Call average',
                  value: '${m.callAverage}×',
                  icon: Icons.trending_up,
                  color: AppColors.brand500,
                  trend: '${m.totalCalls} calls'),
              const SizedBox(width: AppSpacing.sm),
              PrKpiCard(
                  label: '$label met',
                  value: '${m.visited}',
                  icon: Icons.storefront_outlined,
                  color: AppColors.info,
                  trend: 'universe ${m.universe}'),
              const SizedBox(width: AppSpacing.sm),
              PrKpiCard(
                  label: 'Overdue',
                  value: '${m.overdueCount}',
                  icon: Icons.cancel_outlined,
                  color: AppColors.danger,
                  trend: 'not met'),
            ],
          ),
        ),
      ),
      if (_canSeeTeam) ...[
        const SizedBox(height: AppSpacing.lg),
        _sectionTitle('$label coverage by rep'),
        const SizedBox(height: AppSpacing.sm),
        ref.watch(teamEntityCoverageProvider((entity: _entity, month: _month))).when(
              loading: () => const SkeletonCard(height: 140),
              error: (e, _) => Text('Could not load team coverage.',
                  style: AppTextStyles.bodySm.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant)),
              data: (rows) => rows.isEmpty
                  ? EmptyStateView(
                      icon: Icons.groups_outlined,
                      title: 'No team coverage',
                      description:
                          'Assign reps to see their ${label.toLowerCase()} coverage here.',
                    )
                  : Column(
                      children: [
                        for (final r in rows)
                          Padding(
                            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                            child: _EntityTeamRow(row: r, label: label),
                          ),
                      ],
                    ),
            ),
      ],
    ];
  }

  Widget _sectionTitle(String text) => Text(
        text,
        style: AppTextStyles.headingSm.copyWith(
          color: Theme.of(context).colorScheme.onSurfaceVariant,
          letterSpacing: 0.5,
        ),
      );
}

/// One rep's doctor coverage in the team list.
class _TeamRow extends StatelessWidget {
  const _TeamRow({required this.row, required this.onTap, required this.onEditTargets});
  final TeamCoverageRow row;
  final VoidCallback onTap;
  final VoidCallback onEditTargets;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final m = row.metrics;
    return PrCard(
      onTap: onTap,
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(row.repName,
                    style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(
                  '${m.visited}/${m.universe} met · ${m.totalCalls} calls · '
                  '${m.missedCount} missed',
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              PrBadge('${m.coveragePct}%', tone: coverageTone(m.coveragePct)),
              const SizedBox(height: 4),
              PrBadge('${m.overdueCount} overdue', tone: overdueTone(m.overdueCount)),
            ],
          ),
          IconButton(
            tooltip: 'Edit targets',
            visualDensity: VisualDensity.compact,
            icon: Icon(Icons.tune, size: 18, color: scheme.onSurfaceVariant),
            onPressed: onEditTargets,
          ),
        ],
      ),
    );
  }
}

/// One rep's chemist/farm coverage. No drill-in — the API has no per-rep
/// entity detail endpoint, and web doesn't offer one either.
class _EntityTeamRow extends StatelessWidget {
  const _EntityTeamRow({required this.row, required this.label});
  final TeamEntityCoverageRow row;
  final String label;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final m = row.metrics;
    return PrCard(
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(row.repName,
                    style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis),
                const SizedBox(height: 2),
                Text(
                  '${m.visited}/${m.universe} met · ${m.totalCalls} calls',
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ),
          ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              PrBadge('${m.coveragePct}%', tone: coverageTone(m.coveragePct)),
              const SizedBox(height: 4),
              PrBadge('${m.overdueCount} overdue', tone: overdueTone(m.overdueCount)),
            ],
          ),
        ],
      ),
    );
  }
}
