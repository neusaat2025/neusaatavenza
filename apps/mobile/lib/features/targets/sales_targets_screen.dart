import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/sales_targets_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/kpi_metric_card.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';

/// Setting and watching per-rep sales targets, on a phone.
///
/// Web gets a spreadsheet grid, which is right there and wrong here: a table of
/// editable cells on a 390-point screen is four columns of nothing legible. So
/// this is the same information in the shape a phone can actually hold — a
/// collapsible list, territory then reporting manager then rep, with one number
/// field per rep and the subtotals recomputing as they are typed.
///
/// What is deliberately identical to web: the roll-ups are read-only, the totals
/// come from what is currently typed rather than from what is saved, and the
/// whole screen saves in one action. A manager's figure is the sum of their
/// reps' — there is nowhere to type over it, because a second number allowed to
/// disagree with the first eventually will.
class SalesTargetsScreen extends ConsumerStatefulWidget {
  const SalesTargetsScreen({super.key});

  @override
  ConsumerState<SalesTargetsScreen> createState() => _SalesTargetsScreenState();
}

class _SalesTargetsScreenState extends ConsumerState<SalesTargetsScreen> {
  /// What is typed but unsaved, keyed by rep. Strings, so a field can be cleared
  /// and retyped without snapping back to zero on every keystroke.
  final Map<String, String> _draft = {};
  final Map<String, TextEditingController> _controllers = {};
  final Set<String> _collapsed = {};
  String? _periodKey;
  bool _saving = false;
  bool _progressView = false;

  @override
  void dispose() {
    for (final c in _controllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  TextEditingController _controllerFor(TargetRep rep) => _controllers.putIfAbsent(
        rep.repId,
        () => TextEditingController(text: rep.target == 0 ? '' : _plain(rep.target)),
      );

  /// The number currently in play for a rep: what is typed, else what is stored.
  double _amount(TargetRep rep) {
    final typed = _draft[rep.repId];
    if (typed == null) return rep.target;
    return double.tryParse(typed.replaceAll(RegExp(r'[^\d.]'), '')) ?? 0;
  }

  double _managerTotal(TargetManagerGroup m) =>
      m.reps.fold(0.0, (sum, rep) => sum + _amount(rep));

  double _territoryTotal(TargetTerritoryGroup t) =>
      t.managers.fold(0.0, (sum, m) => sum + _managerTotal(m));

  int _dirtyCount(TargetBoard board) =>
      board.allReps.where((rep) => _draft.containsKey(rep.repId) && _amount(rep) != rep.target).length;

  Future<void> _save(TargetBoard board) async {
    final changed = <String, double>{
      for (final rep in board.allReps)
        if (_draft.containsKey(rep.repId) && _amount(rep) != rep.target) rep.repId: _amount(rep),
    };
    if (changed.isEmpty) return;

    setState(() => _saving = true);
    try {
      final result = await ref.read(salesTargetsApiProvider).save(
            periodType: board.period.type,
            periodKey: board.period.key,
            amounts: changed,
          );
      if (!mounted) return;
      _draft.clear();
      ref.invalidate(salesTargetBoardProvider);
      showAppSnack(
        context,
        // Partial saves are reported, not swallowed: a screen that saved nine of
        // ten rows must say so, or one rep silently keeps last period's number.
        result.skipped > 0
            ? '${result.saved} saved · ${result.skipped} could not be (outside your team)'
            : '${result.saved} target${result.saved == 1 ? '' : 's'} saved',
        error: result.skipped > 0,
      );
    } catch (error) {
      if (!mounted) return;
      showAppSnack(context, ApiFailure.from(error).userMessage, error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(salesTargetBoardProvider(_periodKey));

    return Scaffold(
      // The shell above already resizes for the keyboard; a second resize here
      // would leave a blank band the keyboard's height under a focused field.
      resizeToAvoidBottomInset: false,
      body: async.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(children: [SkeletonCard(height: 96), SkeletonCard(height: 72)]),
        ),
        error: (error, _) => EmptyStateView(
          icon: Icons.flag_outlined,
          title: 'Could not load targets',
          description: ApiFailure.from(error).userMessage,
        ),
        data: (board) {
          if (board.repCount == 0) {
            return const EmptyStateView(
              icon: Icons.flag_outlined,
              title: 'No reps to set targets for',
              description: 'Reps appear here once they are active and assigned to a Headquarter.',
            );
          }
          final dirty = _dirtyCount(board);

          return Column(
            children: [
              Expanded(
                child: PrRefreshIndicator(
                  onRefresh: () async => ref.invalidate(salesTargetBoardProvider),
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(
                        AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xxl),
                    children: [
                      _periodBar(board),
                      const SizedBox(height: AppSpacing.md),
                      _summary(board),
                      const SizedBox(height: AppSpacing.md),
                      for (final territory in board.territories)
                        _territory(board, territory),
                    ],
                  ),
                ),
              ),
              if (board.editable && dirty > 0) _saveBar(board, dirty),
            ],
          );
        },
      ),
    );
  }

  Widget _periodBar(TargetBoard board) {
    final periods = ref.watch(salesTargetPeriodsProvider).valueOrNull?.periods ?? const <TargetPeriod>[];
    return Row(
      children: [
        Expanded(
          child: DropdownButtonFormField<String>(
            initialValue: periods.any((p) => p.key == board.period.key) ? board.period.key : null,
            isExpanded: true,
            decoration: InputDecoration(labelText: board.period.type.label, isDense: true),
            items: [
              for (final p in periods)
                DropdownMenuItem(value: p.key, child: Text(p.label, overflow: TextOverflow.ellipsis)),
            ],
            onChanged: _saving
                ? null
                : (value) => setState(() {
                      _periodKey = value;
                      // The previous period's numbers are not this one's.
                      _draft.clear();
                      _controllers.clear();
                    }),
          ),
        ),
        const SizedBox(width: AppSpacing.sm),
        IconButton(
          tooltip: _progressView ? 'Edit targets' : 'View progress',
          onPressed: () => setState(() => _progressView = !_progressView),
          icon: Icon(_progressView ? Icons.edit_outlined : Icons.bar_chart_rounded),
        ),
      ],
    );
  }

  Widget _summary(TargetBoard board) {
    final typedTotal = board.territories.fold(0.0, (sum, t) => sum + _territoryTotal(t));
    final pct = typedTotal > 0 ? (board.totalAchieved / typedTotal) * 100 : 0.0;
    final expected = board.elapsed * 100;

    return ResponsiveGrid(
      minItemWidth: 150,
      children: [
        KpiMetricCard(
          title: 'Target',
          value: _inr(typedTotal),
          icon: Icons.flag_outlined,
          accentColor: AppColors.brand500,
        ),
        KpiMetricCard(
          title: 'Achieved',
          value: _inr(board.totalAchieved),
          icon: Icons.trending_up_rounded,
          accentColor: pct >= expected ? AppColors.success : AppColors.warning,
        ),
        KpiMetricCard(
          title: '${pct.round()}% done',
          value: '${expected.round()}% elapsed',
          icon: Icons.schedule_outlined,
          accentColor: AppColors.brand500,
        ),
      ],
    );
  }

  Widget _territory(TargetBoard board, TargetTerritoryGroup territory) {
    final key = 't:${territory.territoryId ?? 'none'}';
    final open = !_collapsed.contains(key);
    final total = _territoryTotal(territory);

    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _groupHeader(
            title: territory.territoryName,
            subtitle: '${territory.repCount} rep${territory.repCount == 1 ? '' : 's'}',
            target: total,
            achieved: territory.achieved,
            elapsed: board.elapsed,
            open: open,
            emphasis: true,
            onTap: () => setState(() => open ? _collapsed.add(key) : _collapsed.remove(key)),
          ),
          if (open)
            for (final manager in territory.managers) _manager(board, key, manager),
        ],
      ),
    );
  }

  Widget _manager(TargetBoard board, String territoryKey, TargetManagerGroup manager) {
    final key = '$territoryKey|m:${manager.managerId ?? 'none'}';
    final open = !_collapsed.contains(key);
    final total = _managerTotal(manager);

    return Padding(
      padding: const EdgeInsets.only(left: AppSpacing.md, top: AppSpacing.xs),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _groupHeader(
            title: manager.managerName,
            subtitle: '${manager.reps.length} rep${manager.reps.length == 1 ? '' : 's'}',
            target: total,
            achieved: manager.achieved,
            elapsed: board.elapsed,
            open: open,
            emphasis: false,
            onTap: () => setState(() => open ? _collapsed.add(key) : _collapsed.remove(key)),
          ),
          if (open)
            for (final rep in manager.reps) _rep(board, rep),
        ],
      ),
    );
  }

  Widget _groupHeader({
    required String title,
    required String subtitle,
    required double target,
    required double achieved,
    required double elapsed,
    required bool open,
    required bool emphasis,
    required VoidCallback onTap,
  }) {
    final theme = Theme.of(context);
    return Material(
      color: emphasis
          ? AppColors.brand500.withValues(alpha: 0.08)
          : theme.colorScheme.surfaceContainerHighest,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: InkWell(
        borderRadius: BorderRadius.circular(AppRadius.md),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(
              horizontal: AppSpacing.md, vertical: AppSpacing.sm),
          child: Row(
            children: [
              Icon(open ? Icons.expand_more : Icons.chevron_right, size: 18),
              const SizedBox(width: AppSpacing.xs),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title,
                        style: emphasis ? AppTextStyles.bodyLg : AppTextStyles.bodyMd,
                        overflow: TextOverflow.ellipsis),
                    Text(subtitle,
                        style: AppTextStyles.labelSm
                            .copyWith(color: theme.colorScheme.onSurfaceVariant)),
                  ],
                ),
              ),
              Column(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  // Read-only: the sum of the reps below, never a second figure.
                  Text(_inr(target), style: AppTextStyles.bodyMd),
                  _attainment(achieved, target, elapsed),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _rep(TargetBoard board, TargetRep rep) {
    final theme = Theme.of(context);
    final target = _amount(rep);

    return Padding(
      padding: const EdgeInsets.only(left: AppSpacing.lg, top: AppSpacing.xs),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(rep.repName, style: AppTextStyles.bodyMd, overflow: TextOverflow.ellipsis),
                Text(
                  '${_inr(rep.achieved)} achieved'
                  '${rep.orders > 0 ? ' · ${rep.orders} order${rep.orders == 1 ? '' : 's'}' : ''}',
                  style: AppTextStyles.labelSm
                      .copyWith(color: theme.colorScheme.onSurfaceVariant),
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
          if (_progressView || !board.editable)
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(_inr(target), style: AppTextStyles.bodyMd),
                _attainment(rep.achieved, target, board.elapsed),
              ],
            )
          else
            SizedBox(
              width: 116,
              child: TextField(
                controller: _controllerFor(rep),
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                textAlign: TextAlign.right,
                enabled: !_saving,
                decoration: const InputDecoration(
                  prefixText: '₹ ',
                  isDense: true,
                  hintText: '0',
                ),
                onChanged: (value) => setState(() => _draft[rep.repId] = value),
              ),
            ),
        ],
      ),
    );
  }

  /// Attainment judged against how much of the period has gone.
  ///
  /// A bare percentage is nearly meaningless mid-period, so the colour is set by
  /// the gap to elapsed time rather than by the number alone — with a grace band
  /// either side so ordinary variation is not painted as a crisis.
  Widget _attainment(double achieved, double target, double elapsed) {
    if (target <= 0) {
      return Text('—',
          style: AppTextStyles.labelSm
              .copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant));
    }
    final pct = (achieved / target) * 100;
    final expected = elapsed * 100;
    final tone = pct >= expected + 5
        ? PrBadgeTone.success
        : pct <= expected - 10
            ? PrBadgeTone.danger
            : PrBadgeTone.neutral;
    return PrBadge('${pct.round()}%', tone: tone);
  }

  Widget _saveBar(TargetBoard board, int dirty) {
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: PrButton(
          'Save $dirty change${dirty == 1 ? '' : 's'}',
          icon: const Icon(Icons.save_outlined, size: 18, color: Colors.white),
          loading: _saving,
          fullWidth: true,
          onPressed: _saving ? null : () => _save(board),
        ),
      ),
    );
  }
}

final _inrFormat = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);

/// ₹ with Indian digit grouping — 12,34,567 rather than 1,234,567.
String _inr(double value) => _inrFormat.format(value);

/// The plain digits for a text field, with no grouping to re-parse.
String _plain(double value) => value.round().toString();
