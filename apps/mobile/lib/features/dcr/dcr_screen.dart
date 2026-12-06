import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/dcr_api.dart';
import '../../core/api/visits_api.dart' show VisitTargetType, VisitTargetTypeX;
import '../../core/theme/tokens.dart';
import '../../core/router/app_router.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import '../auth/auth_notifier.dart';
import 'dcr_detail_sheet.dart';
import 'dcr_filters_sheet.dart';

PrBadgeTone dcrStatusTone(DcrStatus s) => switch (s) {
      DcrStatus.approved => PrBadgeTone.success,
      DcrStatus.rejected => PrBadgeTone.danger,
      DcrStatus.draft => PrBadgeTone.neutral,
      DcrStatus.pending => PrBadgeTone.warning,
    };

Color dcrStatusColor(DcrStatus s) => switch (s) {
      DcrStatus.approved => AppColors.success,
      DcrStatus.rejected => AppColors.danger,
      DcrStatus.draft => AppColors.textMutedLight,
      DcrStatus.pending => AppColors.warning,
    };

class DcrScreen extends ConsumerStatefulWidget {
  const DcrScreen({this.initialStatus, this.initialReportId, this.initialScope, super.key});

  final DcrStatus? initialStatus;
  final String? initialReportId;
  final String? initialScope;

  @override
  ConsumerState<DcrScreen> createState() => _DcrScreenState();
}

class _DcrScreenState extends ConsumerState<DcrScreen> {
  /// Opens on what needs a decision.
  ///
  /// The list opened unfiltered, so an approver landed on every report ever
  /// filed — approved, rejected and draft alike — and had to reach for the
  /// filter sheet before the screen said anything useful. A rep's own list is
  /// short enough that the same default costs them nothing, and their own
  /// day is on the banner above it either way.
  late DcrStatus? _status;
  String? _mrId;
  VisitTargetType? _entityType;
  String? _entityId;
  String? _entityName;
  DateTime? _from;
  DateTime? _to;
  int _page = 1;
  late String _scope;

  /// Pages already loaded, appended as the list is scrolled.
  final List<DcrEntry> _loaded = [];
  int _loadedThrough = 0;
  bool _loadingMore = false;

  /// Any filter change starts the list again: page 3 of an old result set
  /// describes nothing in a new one.
  void _resetPaging() {
    _page = 1;
    _loaded.clear();
    _loadedThrough = 0;
  }

  List<DcrEntry> _accumulate(DcrPage page) {
    if (page.page > _loadedThrough) {
      _loaded.addAll(page.items);
      _loadedThrough = page.page;
    } else if (page.page == 1) {
      _loaded
        ..clear()
        ..addAll(page.items);
      _loadedThrough = 1;
    }
    return List.unmodifiable(_loaded);
  }

  void _loadMore(DcrPage page) {
    if (_loadingMore || page.page >= page.totalPages) return;
    _loadingMore = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      setState(() {
        _page = page.page + 1;
        _loadingMore = false;
      });
    });
  }

  /// Today, as the API's date key.
  String get _todayKey {
    final d = DateTime.now();
    return '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  }

  /// Multi-select for the bulk decisions, mirroring web's row checkboxes.
  final Set<String> _selected = {};
  bool _bulkBusy = false;

  @override
  void initState() {
    super.initState();
    final role = ref.read(authNotifierProvider).valueOrNull?.user?.role;
    _status = widget.initialStatus ?? (role == 'mr' ? null : DcrStatus.pending);
    _scope = role == 'mr' ? 'mine' : role == 'manager' ? 'assigned' : 'unassigned';
    if (const {'mine', 'assigned', 'team', 'unassigned'}.contains(widget.initialScope)) _scope = widget.initialScope!;
    if (widget.initialReportId != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _openDetail(widget.initialReportId!);
      });
    }
  }

  @override
  void didUpdateWidget(covariant DcrScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    final reportId = widget.initialReportId;
    if (reportId != null && reportId != oldWidget.initialReportId) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _openDetail(reportId);
      });
    }
  }

  DcrQuery get _query => (
        status: _status,
        mrId: _mrId,
        entityType: _entityType?.wire,
        entityId: _entityId,
        from: _from,
        to: _to,
        page: _page,
        scope: _scope,
      );

  /// Whether this person reviews reports at all.
  ///
  /// Governs the reviewer affordances -- the rep filter, the bulk bar -- and not
  /// whether any individual report may be decided. That is a per-row question
  /// answered by [_holds], because a report is addressed to one person.
  bool get _canReview {
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role;
    return role == 'manager';
  }

  /// Whether *this* report is this person's to decide.
  ///
  /// A report sits with the submitter's immediate manager until they decide it
  /// or hand it up a level, so holding the manager role is not the test -- a
  /// manager two rungs above can see the report and still not be its approver.
  /// Selecting a row the server will refuse produces a bulk action that
  /// silently does nothing to some of the selection.
  ///
  /// Admins keep the override they have server-side.
  bool _holds(DcrEntry report) {
    return report.allowedActions.contains('approve');
  }

  bool get _hasFilter =>
      _status != null || _mrId != null || _entityId != null || _from != null || _to != null;

  void _refresh() {
    // Back to page 1 first. `_accumulate` only takes a page it has not seen, so
    // invalidating while scrolled past the first page refetched that page and
    // then discarded it — pull-to-refresh changed nothing at all.
    setState(_resetPaging);
    ref.invalidate(dcrPageProvider(_query));
    ref.invalidate(dcrPendingCountProvider);
    // The banner reads its own provider. Leaving it out meant an approval could
    // be visible inside the report while the banner above it still said
    // Pending, with no way to reconcile the two short of leaving the screen.
    ref.invalidate(dcrTodayProvider(_todayKey));
  }

  /// Any filter change restarts paging and drops the selection, which would
  /// otherwise carry rows that are no longer on screen into a bulk action.
  void _applyFilters(DcrFilters f) {
    setState(() {
      _status = f.status;
      _mrId = f.mrId;
      _entityType = f.entityType;
      _entityId = f.entityId;
      _entityName = f.entityName;
      _from = f.from;
      _to = f.to;
      _resetPaging();
      _selected.clear();
    });
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _openFilters() async {
    final result = await showAdaptiveSheet<DcrFilters>(
      context: context,
      builder: (_) => DcrFiltersSheet(
        initial: DcrFilters(
          status: _status,
          mrId: _mrId,
          entityType: _entityType,
          entityId: _entityId,
          entityName: _entityName,
          from: _from,
          to: _to,
        ),
        canFilterByRep: _canReview,
      ),
    );
    if (result != null && mounted) _applyFilters(result);
  }

  Future<void> _openDetail(String id) async {
    // A DCR may have changed because another user approved/rejected it. Always
    // discard the cached detail before opening; notification deep links can
    // arrive while this screen is already mounted.
    ref.invalidate(dcrDetailProvider(id));
    final changed = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => DcrDetailSheet(dcrId: id),
    );
    if (!mounted) return;
    // Consume the report deep link once the sheet closes. Leaving it in the
    // location makes a later notification for the same DCR a no-op because
    // GoRouter sees an identical URL and does not rebuild this screen.
    final uri = GoRouterState.of(context).uri;
    if (uri.path == '/dcr' && uri.queryParameters['report'] == id) {
      final query = Map<String, String>.from(uri.queryParameters)..remove('report');
      context.replace(Uri(path: '/dcr', queryParameters: query.isEmpty ? null : query).toString());
    }
    if (changed == true) _refresh();
  }

  // ── bulk decisions ─────────────────────────────────────────────────────

  Future<void> _bulk({required bool approve}) async {
    final ids = _selected.toList();
    if (ids.isEmpty) return;

    String? comment;
    if (!approve) {
      comment = await _askComment('Reject ${ids.length} report${ids.length == 1 ? '' : 's'}');
      if (comment == null) return;
    }

    setState(() => _bulkBusy = true);
    try {
      final api = ref.read(dcrApiProvider);
      final count = approve
          ? await api.bulkApprove(ids)
          : await api.bulkReject(ids, comment: comment);
      if (!mounted) return;
      setState(() => _selected.clear());
      _refresh();
      showAppSnack(context,
          '$count report${count == 1 ? '' : 's'} ${approve ? 'approved' : 'rejected'}');
    } catch (e) {
      if (mounted) {
        showAppSnack(
            context, _reason(e, 'Could not complete that action'), error: true);
      }
    } finally {
      if (mounted) setState(() => _bulkBusy = false);
    }
  }

  Future<String?> _askComment(String title) async {
    final controller = TextEditingController();
    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLines: 3,
          decoration: const InputDecoration(
            labelText: 'Reason',
            hintText: 'Shown to the rep',
          ),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, controller.text.trim()),
            child: const Text('Reject'),
          ),
        ],
      ),
    );
    controller.dispose();
    return result;
  }

  // ── build ──────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(dcrPageProvider(_query));

    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size between the content and the
      // keyboard whenever a search field here was focused.
      resizeToAvoidBottomInset: false,
      body: PrRefreshIndicator(
        onRefresh: () async => _refresh(),
        child: async.when(
          loading: () => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: const [
              SkeletonCard(height: 64),
              SizedBox(height: AppSpacing.md),
              SkeletonCard(),
              SkeletonCard(),
              SkeletonCard(),
            ],
          ),
          error: (e, _) => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: "Couldn't load reports",
                description: _reason(e, 'Pull down to try again.'),
                action: OutlinedButton(
                  onPressed: _refresh,
                  child: const Text('Retry'),
                ),
              ),
            ],
          ),
          data: (pageData) {
            final rows = _accumulate(pageData);
            return NotificationListener<ScrollNotification>(
              onNotification: (n) {
                if (n.metrics.pixels >= n.metrics.maxScrollExtent - 400) {
                  _loadMore(pageData);
                }
                return false;
              },
              child: ListView(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 96),
            children: [
              _todayBanner(),
              const SizedBox(height: AppSpacing.md),
              if (_canShowScopeViews) ...[
                _scopeViews(),
                const SizedBox(height: AppSpacing.md),
              ],
              _quickFilters(),
              const SizedBox(height: AppSpacing.md),
              _headerChips(pageData),
              const SizedBox(height: AppSpacing.md),
              _filterBar(),
              if (_canReview && _selected.isNotEmpty) ...[
                const SizedBox(height: AppSpacing.sm),
                _bulkBar(),
              ],
              const SizedBox(height: AppSpacing.md),
              if (rows.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.xl),
                  child: EmptyStateView(
                    icon: Icons.fact_check_outlined,
                    // Naming the filter that is hiding everything. The list
                    // opens on Pending, so approving the last outstanding
                    // report empties the screen — which reads as a failure
                    // unless the screen says why it is empty.
                    title: _status != null
                        ? 'No ${_status!.label.toLowerCase()} reports'
                        : 'No DCRs found',
                    description: _hasFilter
                        ? 'Nothing matches these filters. Try another status above.'
                        : 'Reports open when the rep checks in.',
                    action: _hasFilter
                        ? OutlinedButton(
                            onPressed: () => _applyFilters(const DcrFilters()),
                            child: const Text('Clear filters'),
                          )
                        : null,
                  ),
                )
              else
                for (var i = 0; i < rows.length; i++)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: _DcrCard(
                      entry: rows[i],
                      // Only a submitted report can be bulk-decided, which is
                      // what the API's updateMany filters on.
                      // Only rows this person is actually holding. A
                      // selection the server refuses makes a bulk
                      // action that quietly skips half of it.
                      selectable: _canReview &&
                          rows[i].status.isPending &&
                          _holds(rows[i]),
                      selected: _selected.contains(rows[i].id),
                      onSelectedChanged: (on) => setState(() {
                        if (on) {
                          _selected.add(rows[i].id);
                        } else {
                          _selected.remove(rows[i].id);
                        }
                      }),
                      onTap: () => _openDetail(rows[i].id),
                    ).animate(delay: (i.clamp(0, 12) * 35).ms).fadeIn(duration: 200.ms),
                  ),
              // Infinite scroll replaces the pager: paging through a review
              // queue a page at a time is not how anyone works one.
              if (pageData.page < pageData.totalPages)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: AppSpacing.lg),
                  child: Center(
                    child: SizedBox.square(
                      dimension: 20,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    ),
                  ),
                )
              else if (rows.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
                  child: Center(
                    child: Text('${rows.length} of ${pageData.total} shown',
                        style: AppTextStyles.labelSm.copyWith(
                            color: Theme.of(context).colorScheme.onSurfaceVariant)),
                  ),
                ),
            ],
          ),
            );
          },
        ),
      ),
    );
  }

/// Today's day, and the place the rep submits it.
  ///
  /// Submission lived only inside the detail sheet — DCR tab, find today's row
  /// among every other report, tap it, then submit. On a screen that now opens
  /// filtered to pending approval, the rep's own draft was not even on the
  /// list. The day the rep has to act on belongs at the top of their screen.
  Widget _todayBanner() {
    final scheme = Theme.of(context).colorScheme;
    final async = ref.watch(dcrTodayProvider(_todayKey));

    return async.when(
      loading: () => const SkeletonCard(height: 132),
      // A banner is not worth an error state of its own: the list below is the
      // screen's job, and a failed banner must not imply the list failed.
      error: (_, __) => const SizedBox.shrink(),
      data: (report) {
        final day = report.day;
        Widget stat(String label, int value) => Expanded(
              child: Column(
                children: [
                  Text('$value',
                      style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
                  Text(label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.labelSm
                          .copyWith(color: Colors.white.withValues(alpha: 0.85))),
                ],
              ),
            );

        return Container(
          padding: const EdgeInsets.all(AppSpacing.lg),
          decoration: BoxDecoration(
            gradient: AppGradients.brand,
            borderRadius: BorderRadius.circular(AppRadius.lg),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text("Today's report",
                        style: AppTextStyles.headingSm.copyWith(color: Colors.white)),
                  ),
                  if (report.status != null)
                    PrBadge(report.status!.label, tone: dcrStatusTone(report.status!)),
                ],
              ),
              if (day.session != null) ...[
                const SizedBox(height: 2),
                Text(
                  [
                    'In ${DateFormat('h:mm a').format(day.session!.checkInAt)}',
                    if (day.session!.checkOutAt != null)
                      'out ${DateFormat('h:mm a').format(day.session!.checkOutAt!)}'
                    else
                      'still out',
                    '${day.session!.distanceKm} km',
                  ].join(' · '),
                  style: AppTextStyles.labelSm
                      .copyWith(color: Colors.white.withValues(alpha: 0.85)),
                ),
              ],
              const SizedBox(height: AppSpacing.md),
              Row(
                children: [
                  stat('Planned', day.plannedStops),
                  stat('Done', day.completed),
                  stat('Additional', day.additional),
                  stat('Missed', day.missed),
                ],
              ),
              // The rejection reason sits with the action to fix it, not two
              // screens away.
              if (report.isRejected && (report.approverComment ?? '').isNotEmpty) ...[
                const SizedBox(height: AppSpacing.md),
                Container(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.15),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Text('Returned: ${report.approverComment}',
                      style: AppTextStyles.labelSm.copyWith(color: Colors.white)),
                ),
              ],
              if (report.canSubmit && report.dcrId != null) ...[
                const SizedBox(height: AppSpacing.md),
                // Gaps do not block: a rep who genuinely could not check out
                // must still be able to file the day.
                if (day.gaps.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: Text(day.gaps.first,
                        style: AppTextStyles.labelSm
                            .copyWith(color: Colors.white.withValues(alpha: 0.9))),
                  ),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    onPressed: _busySubmit ? null : () => _submitToday(report),
                    icon: _busySubmit
                        ? const SizedBox.square(
                            dimension: 16,
                            child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.send_rounded, size: 18),
                    label: Text(report.isRejected ? 'Resubmit DCR' : 'Submit DCR'),
                    style: FilledButton.styleFrom(
                      backgroundColor: Colors.white,
                      foregroundColor: scheme.primary,
                    ),
                  ),
                ),
              ],
              if (!report.canSubmit && report.blockingReason == 'FIELD_DAY_ACTIVE') ...[
                const SizedBox(height: AppSpacing.md),
                Container(
                  padding: const EdgeInsets.all(AppSpacing.sm),
                  decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.15), borderRadius: BorderRadius.circular(AppRadius.sm)),
                  child: const Text('Complete the active visit and check out before submitting this DCR.', style: TextStyle(color: Colors.white)),
                ),
                const SizedBox(height: AppSpacing.sm),
                OutlinedButton.icon(
                  onPressed: () => context.push(AppRoutes.myDay),
                  icon: const Icon(Icons.route_outlined),
                  label: const Text('Go to My Day'),
                  style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white)),
                ),
              ],
              const SizedBox(height: AppSpacing.sm),
              SizedBox(
                width: double.infinity,
                child: TextButton(
                  onPressed: report.dcrId == null ? null : () => _openDetail(report.dcrId!),
                  style: TextButton.styleFrom(foregroundColor: Colors.white),
                  child: const Text('Review the day'),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  bool _busySubmit = false;

  Future<void> _submitToday(DcrDayReport report) async {
    final id = report.dcrId;
    if (id == null) return;
    setState(() => _busySubmit = true);
    try {
      await ref.read(dcrApiProvider).submit(id);
      if (!mounted) return;
      showAppSnack(context, 'DCR submitted for approval.');
      _refresh();
    } catch (e) {
      if (!mounted) return;
      showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
    } finally {
      if (mounted) setState(() => _busySubmit = false);
    }
  }

  /// The statuses worth one tap, so the sheet is for everything else.
  Widget _quickFilters() {
    final options = <({String label, DcrStatus? status})>[
      (label: 'Awaiting review', status: DcrStatus.pending),
      (label: 'Ready to submit', status: DcrStatus.draft),
      (label: 'Approved', status: DcrStatus.approved),
      (label: 'Rejected', status: DcrStatus.rejected),
      (label: 'All', status: null),
    ];
    return SizedBox(
      height: 36,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: options.length,
        separatorBuilder: (_, __) => const SizedBox(width: AppSpacing.sm),
        itemBuilder: (context, i) {
          final o = options[i];
          return ChoiceChip(
            label: Text(o.label),
            selected: _status == o.status,
            visualDensity: VisualDensity.compact,
            onSelected: (_) => setState(() {
              _status = o.status;
              _selected.clear();
              _resetPaging();
            }),
          );
        },
      ),
    );
  }


  Widget _headerChips(DcrPage pageData) {
    final pending = ref.watch(dcrPendingCountProvider).valueOrNull;
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role;
    final pendingLabel = role == 'manager'
        ? '$pending awaiting your review'
        : role == 'admin' || role == 'super_admin'
            ? '$pending need routing'
            : '$pending awaiting manager review';
    return Row(
      children: [
        Expanded(
          child: _statChip(
            Icons.schedule_outlined,
            pending == null ? 'Loading…' : pendingLabel,
            (pending ?? 0) > 0 ? AppColors.warning : null,
          ),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          child: _statChip(
            Icons.fact_check_outlined,
            '${pageData.total} report${pageData.total == 1 ? '' : 's'}',
            null,
          ),
        ),
      ],
    );
  }

  bool get _canShowScopeViews {
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role;
    return role == 'manager' || role == 'admin' || role == 'super_admin';
  }

  Widget _scopeViews() {
    final role = ref.watch(authNotifierProvider).valueOrNull?.user?.role;
    final options = role == 'manager'
        ? const [('Needs my review', 'assigned'), ('Team reports', 'team')]
        : const [('Routing issues', 'unassigned'), ('Tenant history', 'team')];
    return SizedBox(
      height: 38,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: options.length,
        separatorBuilder: (_, __) => const SizedBox(width: AppSpacing.sm),
        itemBuilder: (_, index) {
          final option = options[index];
          return ChoiceChip(
            label: Text(option.$1),
            selected: _scope == option.$2,
            onSelected: (_) => setState(() {
              _scope = option.$2;
              _status = option.$2 == 'team' ? null : DcrStatus.pending;
              _selected.clear();
              _resetPaging();
            }),
          );
        },
      ),
    );
  }

  Widget _statChip(IconData icon, String label, Color? tone) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(
          horizontal: AppSpacing.md, vertical: AppSpacing.sm),
      decoration: BoxDecoration(
        color: scheme.onSurface.withValues(alpha: 0.04),
        borderRadius: BorderRadius.circular(AppRadius.full),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Icon(icon, size: 14, color: tone ?? scheme.onSurfaceVariant),
          const SizedBox(width: 6),
          Flexible(
            child: Text(label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTextStyles.labelMd.copyWith(
                  fontWeight: FontWeight.w600,
                  color: tone ?? scheme.onSurfaceVariant,
                )),
          ),
        ],
      ),
    );
  }

  Widget _filterBar() {
    final activeCount = [
      _status != null,
      _mrId != null,
      _entityId != null,
      _from != null || _to != null,
    ].where((on) => on).length;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // The chosen client, named and removable, so an applied filter is not
        // something the rep has to reopen the sheet to see.
        if (_entityId != null)
          Align(
            alignment: Alignment.centerLeft,
            child: Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: InputChip(
                label: Text(
                  [_entityType?.label, _entityName].whereType<String>().join(' · '),
                ),
                onDeleted: () => setState(() {
                  _entityType = null;
                  _entityId = null;
                  _entityName = null;
                  _resetPaging();
                }),
              ),
            ),
          ),
        Row(
      children: [
        Expanded(
          child: OutlinedButton.icon(
            onPressed: _openFilters,
            icon: const Icon(Icons.tune, size: 18),
            label: Text(activeCount == 0 ? 'Filters' : 'Filters · $activeCount'),
          ),
        ),
        if (_hasFilter) ...[
          const SizedBox(width: AppSpacing.sm),
          TextButton.icon(
            onPressed: () => _applyFilters(const DcrFilters()),
            style: TextButton.styleFrom(foregroundColor: AppColors.danger),
            icon: const Icon(Icons.close, size: 15),
            label: const Text('Clear'),
          ),
        ],
      ],
        ),
      ],
    );
  }

  Widget _bulkBar() {
    return PrCard(
      accentColor: AppColors.brand500,
      child: Row(
        children: [
          Expanded(
            child: Text('${_selected.length} selected',
                style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
          ),
          PrButton(
            'Reject',
            variant: PrButtonVariant.destructive,
            loading: _bulkBusy,
            onPressed: () => _bulk(approve: false),
          ),
          const SizedBox(width: AppSpacing.sm),
          PrButton(
            'Approve',
            loading: _bulkBusy,
            onPressed: () => _bulk(approve: true),
          ),
        ],
      ),
    );
  }
}

class _DcrCard extends ConsumerWidget {
  const _DcrCard({
    required this.entry,
    required this.selectable,
    required this.selected,
    required this.onSelectedChanged,
    required this.onTap,
  });

  final DcrEntry entry;
  final bool selectable;
  final bool selected;
  final ValueChanged<bool> onSelectedChanged;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;

    return PrCard(
      accentColor: dcrStatusColor(entry.status),
      onTap: onTap,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (selectable)
            Padding(
              padding: const EdgeInsets.only(right: 4),
              child: Checkbox(
                value: selected,
                visualDensity: VisualDensity.compact,
                onChanged: (v) => onSelectedChanged(v ?? false),
              ),
            ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(entry.repName,
                          style: AppTextStyles.headingSm,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis),
                    ),
                    PrBadge(entry.status.label, tone: dcrStatusTone(entry.status)),
                  ],
                ),
                if (entry.doctorName != null)
                  Text(
                    [entry.doctorName, entry.specialty].whereType<String>().join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
                  ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    Icon(Icons.event_outlined, size: 13, color: scheme.onSurfaceVariant),
                    const SizedBox(width: 4),
                    Text(DateFormat('EEE, d MMM').format(entry.date),
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant)),
                    const SizedBox(width: AppSpacing.md),
                    Icon(Icons.event_note_outlined, size: 13, color: scheme.onSurfaceVariant),
                    const SizedBox(width: 4),
                    Text('${entry.visitsCount} visits',
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant)),
                  ],
                ),
                if (entry.isJointWork || entry.hasDeviation) ...[
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    children: [
                      if (entry.isJointWork)
                        const PrBadge('Joint work', tone: PrBadgeTone.info),
                      if (entry.hasDeviation)
                        const PrBadge('Deviated', tone: PrBadgeTone.warning),
                    ],
                  ),
                ],
                if (entry.status == DcrStatus.rejected &&
                    (entry.approverComment ?? '').isNotEmpty) ...[
                  const SizedBox(height: AppSpacing.sm),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(AppSpacing.sm),
                    decoration: BoxDecoration(
                      color: AppColors.danger.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(AppRadius.sm),
                    ),
                    child: Text(entry.approverComment!,
                        style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}
