import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/dcr_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/models/product_units.dart';
import '../../core/router/app_router.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/skeleton.dart';
import '../auth/auth_notifier.dart';
import 'dcr_edit_sheet.dart';
import 'dcr_screen.dart' show dcrStatusTone;

import '../../shared/widgets/unsaved_changes_guard.dart';

final _currency =
    NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);

/// Full report, in the three sections web splits it into.
///
/// Mobile previously showed a flat sheet with date, rep, doctor, visits and
/// status — no joint work, no tour-plan deviation, no location, no expenses,
/// no activity timeline, and no way to edit a draft.
class DcrDetailSheet extends ConsumerStatefulWidget {
  const DcrDetailSheet({required this.dcrId, super.key});
  final String dcrId;

  @override
  ConsumerState<DcrDetailSheet> createState() => _DcrDetailSheetState();
}

class _DcrDetailSheetState extends ConsumerState<DcrDetailSheet> {
  int _tab = 0;
  bool _busy = false;

  /// Set when anything changed, so the list refreshes on close.
  bool _changed = false;

  final _comment = TextEditingController();
  final _commentFocus = FocusNode();
  String? _commentError;

  @override
  void dispose() {
    _comment.dispose();
    _commentFocus.dispose();
    super.dispose();
  }

  bool _requireDecisionComment(String message) {
    if (_comment.text.trim().isNotEmpty) {
      if (_commentError != null) setState(() => _commentError = null);
      return true;
    }
    setState(() => _commentError = message);
    _commentFocus.requestFocus();
    return false;
  }

  /// Whether *this* report is this person's to decide.
  ///
  /// A report is addressed to the submitter's immediate manager and stays with
  /// them until they decide it or hand it up a level, so holding the manager
  /// role is not the test: a manager two rungs above can open this sheet and
  /// still not be its approver. Showing them Approve and Reject buttons the
  /// server refuses is worse than showing none -- they read as a system that
  /// randomly fails.
  ///
  /// Admins keep the override they have server-side.
  bool _canApprove(DcrDetailModel report) {
    return report.allowedActions.contains('approve');
  }

  String? get _userId => ref.watch(authNotifierProvider).valueOrNull?.user?.id;

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message =
          data is Map ? (data['message'] ?? data['error'])?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _run(Future<void> Function() action, String success) async {
    setState(() => _busy = true);
    try {
      await action();
      _changed = true;
      ref.invalidate(dcrDetailProvider(widget.dcrId));
      if (mounted) showAppSnack(context, success);
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not complete that action'),
            error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _edit(DcrDetailModel d) async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => DcrEditSheet(dcr: d),
    );
    if (saved == true && mounted) {
      _changed = true;
      ref.invalidate(dcrDetailProvider(widget.dcrId));
      showAppSnack(context, 'Report updated');
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(dcrDetailProvider(widget.dcrId));
    ref.watch(permissionsProvider); // Pro rows follow the plan
    final scheme = Theme.of(context).colorScheme;

    // Not wrapped in an UnsavedChangesGuard: this sheet already owns a PopScope,
    // and two of them on one route both fire. The inner one would pop while the
    // guard was still asking. The guard's question is folded in here instead.
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final navigator = Navigator.of(context);
        // A typed decision comment is the only unsaved thing here — everything
        // else on this sheet is read-only. It starts empty, so any text is new.
        if (_comment.text.trim().isNotEmpty &&
            !await confirmDiscard(
              context,
              title: 'Discard your comment?',
              message: 'This comment has not been sent to the rep yet.',
            )) {
          return;
        }
        navigator.pop(_changed);
      },
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg,
              AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
          child: async.when(
            loading: () => const Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                SkeletonCard(height: 72),
                SizedBox(height: AppSpacing.sm),
                SkeletonCard(height: 200),
              ],
            ),
            error: (e, _) => Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text("Couldn't load this report",
                    style: AppTextStyles.headingSm),
                const SizedBox(height: 4),
                Text(_reason(e, 'Try again in a moment.'),
                    textAlign: TextAlign.center,
                    style: AppTextStyles.bodySm
                        .copyWith(color: scheme.onSurfaceVariant)),
                const SizedBox(height: AppSpacing.md),
                PrButton('Close',
                    variant: PrButtonVariant.secondary,
                    fullWidth: true,
                    onPressed: () => Navigator.of(context).pop(_changed)),
              ],
            ),
            data: (d) => _content(d, scheme),
          ),
        ),
      ),
    );
  }

  Widget _content(DcrDetailModel d, ColorScheme scheme) {
    // The API scopes submit and edit to the owning rep, so offering them on a
    // teammate's draft only ever produced a 404.
    // Rejected is resubmittable now: submit used to accept only `draft`, so a
    // rep told to correct their day had no way to send it back.
    final isOwnDraft = d.allowedActions.contains('submit');
    final isPending = d.status.isPending;
    final activeAmendment = d.amendments.cast<DcrAmendment?>().firstWhere(
          (item) =>
              item != null &&
              ['draft', 'rejected', 'submitted'].contains(item.status),
          orElse: () => null,
        );
    final isOwnAmendmentDraft = d.repId == _userId &&
        activeAmendment != null &&
        ['draft', 'rejected'].contains(activeAmendment.status);
    final canApproveAmendment = activeAmendment?.status == 'submitted' &&
        ref.watch(authNotifierProvider).valueOrNull?.user?.role == 'manager' &&
        ((activeAmendment?.currentApproverId == _userId && d.repId != _userId) || d.allowedActions.contains('approve_amendment'));

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('Daily Call Report',
                      style: AppTextStyles.headingLg),
                  Text(
                    '${d.repName} · ${DateFormat('d MMM yyyy').format(d.date)}',
                    style: AppTextStyles.bodySm
                        .copyWith(color: scheme.onSurfaceVariant),
                  ),
                ],
              ),
            ),
            PrBadge(d.status.label, tone: dcrStatusTone(d.status)),
          ],
        ),
        const SizedBox(height: AppSpacing.md),
        if (d.blockingReason == 'FIELD_DAY_ACTIVE') ...[
          Container(
            padding: const EdgeInsets.all(AppSpacing.md),
            decoration: BoxDecoration(
              color: AppColors.warning.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(AppRadius.md),
              border:
                  Border.all(color: AppColors.warning.withValues(alpha: 0.35)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                    'Complete the active visit and check out before submitting.',
                    style: AppTextStyles.bodySm),
                const SizedBox(height: AppSpacing.xs),
                TextButton.icon(
                  onPressed: () => context.push(AppRoutes.myDay),
                  icon: const Icon(Icons.arrow_forward, size: 16),
                  label: const Text('Go to My Day'),
                ),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
        ],

        SegmentedButton<int>(
          segments: const [
            ButtonSegment(value: 0, label: Text('Overview')),
            ButtonSegment(value: 1, label: Text('Activity')),
            ButtonSegment(value: 2, label: Text('Expenses')),
          ],
          selected: {_tab},
          showSelectedIcon: false,
          onSelectionChanged: (s) => setState(() => _tab = s.first),
        ),
        const SizedBox(height: AppSpacing.md),
        Flexible(
          child: SingleChildScrollView(
            child: switch (_tab) {
              1 => _activity(d, scheme),
              2 => _expenses(d, scheme),
              _ => _overview(d, scheme),
            },
          ),
        ),
        if ((_canApprove(d) && isPending) || canApproveAmendment) ...[
          const SizedBox(height: AppSpacing.md),
          TextField(
            controller: _comment,
            focusNode: _commentFocus,
            maxLines: 2,
            maxLength: 1000,
            onChanged: (value) {
              if (_commentError != null && value.trim().isNotEmpty) {
                setState(() => _commentError = null);
              }
            },
            decoration: InputDecoration(
              labelText: 'Decision comment',
              hintText: 'Explain the decision to the rep',
              helperText: canApproveAmendment
                  ? 'Required to return the amendment; optional to approve.'
                  : 'Required to reject the DCR; optional to approve.',
              errorText: _commentError,
            ),
          ),
        ],
        const SizedBox(height: AppSpacing.md),
        _actions(d,
            isOwnDraft: isOwnDraft,
            isPending: isPending,
            amendment: activeAmendment,
            isOwnAmendmentDraft: isOwnAmendmentDraft,
            canApproveAmendment: canApproveAmendment),
      ],
    );
  }

  // ── tabs ───────────────────────────────────────────────────────────────

  // Samples, orders, RCPA and e-detailing are Pro features: their rows are
  // left out when the company's plan does not include them.
  bool _can(String module) =>
      ref.read(permissionsProvider).valueOrNull?.can(module) == true;
  bool get _canSamples => ref.read(permissionsProvider).valueOrNull?.can('samples') == true;
  bool get _canRcpa => ref.read(permissionsProvider).valueOrNull?.can('rcpa') == true;
  bool get _canDetailing => ref.read(permissionsProvider).valueOrNull?.can('detailing') == true;
  bool get _canOrders => _can('orders') || _can('secondary_orders');

  Widget _overview(DcrDetailModel d, ColorScheme scheme) {
    final day = d.day;
    final sampleUnits = ProductUnits.summary((day?.samples ?? const <DcrSample>[])
        .map((sample)=>(quantity:sample.quantity,units:sample.units)));

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _sectionLabel('Review status', scheme),
        const SizedBox(height: 4),
        _row(Icons.flag_outlined, 'Report status', d.status.label, scheme),
        if (d.submissionSource != null)
          _row(
            Icons.send_outlined,
            'Submission',
            d.submissionSource == 'automatic'
                ? 'Automatically submitted at cutoff'
                : 'Manually submitted by rep',
            scheme,
          ),
        if (d.status.isPending)
          _row(
            Icons.person_search_outlined,
            'Awaiting review by',
            d.currentReviewerName ?? 'Unassigned · Admin routing required',
            scheme,
          )
        else if (d.approvedAt != null)
          _row(
            Icons.verified_outlined,
            'Decision recorded',
            DateFormat('d MMM yyyy, h:mm a').format(d.approvedAt!),
            scheme,
          ),
        if (d.submissionDueAt != null &&
            !d.status.isPending &&
            d.status != DcrStatus.approved)
          _row(
            Icons.schedule_outlined,
            'Submit by',
            DateFormat('d MMM, h:mm a').format(d.submissionDueAt!),
            scheme,
          ),
        if ((d.approverComment ?? '').isNotEmpty)
          _row(
            Icons.comment_outlined,
            d.status == DcrStatus.rejected
                ? 'Returned with reason'
                : 'Reviewer comment',
            d.approverComment!,
            scheme,
          ),
        if (d.integrityReviewRequired)
          _custom(
            Icons.gpp_maybe_outlined,
            'Integrity evidence',
            const Text(
              'Review warnings are attached. Check the affected visits before deciding.',
              style: AppTextStyles.bodySm,
            ),
            scheme,
          ),
        const Divider(height: AppSpacing.xl),
        if (day != null) ...[
          _sectionLabel('Plan completion', scheme),
          const SizedBox(height: 6),
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: AppSpacing.sm,
            children: [
              PrBadge('${day.plannedStops} planned stops',
                  tone: PrBadgeTone.info),
              PrBadge('${day.completedPlanned} planned completed',
                  tone: PrBadgeTone.success),
              if (day.completedAdditional > 0)
                PrBadge('${day.completedAdditional} additional completed',
                    tone: PrBadgeTone.brand),
              if (day.missed > 0)
                PrBadge('${day.missed} marked missed',
                    tone: PrBadgeTone.danger),
              if (day.notAttempted > 0)
                PrBadge('${day.notAttempted} not attempted',
                    tone: PrBadgeTone.warning),
            ],
          ),
          const SizedBox(height: AppSpacing.sm),
          Text(
            day.plannedStops == 0
                ? 'No approved field stops were recorded for this day.'
                : day.completedPlanned == day.plannedStops
                    ? 'All approved planned stops were completed.'
                    : '${day.plannedStops - day.completedPlanned} planned stop${day.plannedStops - day.completedPlanned == 1 ? '' : 's'} were not completed.',
            style: AppTextStyles.bodySm.copyWith(
              color: day.completedPlanned == day.plannedStops
                  ? AppColors.success
                  : scheme.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: AppSpacing.md),
          _sectionLabel('Field evidence', scheme),
          const SizedBox(height: 4),
          if (day.session != null)
            _row(
              Icons.schedule_outlined,
              'Attendance',
              '${DateFormat('h:mm a').format(day.session!.checkInAt)} – ${day.session!.checkOutAt == null ? 'not checked out' : DateFormat('h:mm a').format(day.session!.checkOutAt!)} · ${day.session!.minutesWorked} min · ${day.session!.distanceKm.toStringAsFixed(1)} km',
              scheme,
            )
          else
            _row(Icons.schedule_outlined, 'Attendance',
                'No field-day check-in recorded', scheme),
          _row(Icons.event_note_outlined, 'Visit records',
              '${day.visits.length}', scheme),
          if (_canSamples)
          _row(Icons.inventory_2_outlined, 'Samples handed over',
              sampleUnits.isEmpty ? '0 units' : sampleUnits, scheme),
          if (_canOrders)
          _row(Icons.shopping_bag_outlined, 'Orders', '${day.orderCount}',
              scheme),
          if (_canOrders)
          ...day.orders.map((order) => _row(Icons.receipt_long_outlined,
              '${order['reference'] ?? 'Order'} · ${order['orderType'] == 'primary' ? 'Primary' : 'Secondary'} order',
              dcrOrderDetail(order), scheme)),
          if (_canRcpa)
          _row(Icons.analytics_outlined, 'RCPA entries', '${day.rcpaCount}',
              scheme),
          _row(Icons.currency_rupee_outlined, 'Expenses',
              '₹${day.expenseTotal.toStringAsFixed(0)}', scheme),
          if (day.gaps.isNotEmpty)
            _custom(
              Icons.warning_amber_rounded,
              'Needs attention',
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final gap in day.gaps)
                    Text('• $gap', style: AppTextStyles.bodySm),
                ],
              ),
              scheme,
            ),
          const Divider(height: AppSpacing.xl),
        ],
        _sectionLabel('Report details', scheme),
        const SizedBox(height: 4),
        _row(Icons.event_outlined, 'Work date',
            DateFormat('EEE, d MMM yyyy').format(d.date), scheme),
        _row(Icons.badge_outlined, 'Representative', d.repName, scheme),
        if (d.isJointWork && d.jointWith.isNotEmpty)
          _custom(
            Icons.groups_outlined,
            'Joint work with',
            Wrap(
              spacing: 6,
              runSpacing: 4,
              children: [
                for (final teammate in d.jointWith)
                  PrBadge(teammate.name, tone: PrBadgeTone.info),
              ],
            ),
            scheme,
          ),
        if (d.hasDeviation)
          _custom(
            Icons.alt_route_outlined,
            'Plan deviation',
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const PrBadge('Deviation reported', tone: PrBadgeTone.warning),
                if ((d.deviationReason ?? '').isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 3),
                    child: Text(d.deviationReason!,
                        style: AppTextStyles.labelSm
                            .copyWith(color: scheme.onSurfaceVariant)),
                  ),
              ],
            ),
            scheme,
          ),
        if (d.amendments.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.sm),
          _sectionLabel('Late-activity amendments', scheme),
          const SizedBox(height: 6),
          for (final amendment in d.amendments)
            _row(
              Icons.post_add_outlined,
              'Revision ${amendment.revision}',
              '${amendment.status.replaceAll('_', ' ')} · ${amendment.visitIds.length} visit(s)${amendment.decisionComment == null ? '' : ' · ${amendment.decisionComment}'}',
              scheme,
            ),
        ],
        if (d.postSubmissionActivity.isNotEmpty)
          _row(
            Icons.pending_actions_outlined,
            'Waiting for amendment',
            '${d.postSubmissionActivity.length} late visit(s) remain outside the approved revision.',
            scheme,
          ),
      ],
    );
  }

  /// The day's own visits, in the order they happened.
  ///
  /// This used to synthesise two entries — "Visit completed", read from a
  /// legacy per-visit link that is null on every day-level report, and "DCR
  /// submitted" from `createdAt`. It described a shape the data has not had for
  /// a long time, which is why the screen looked empty.
  Widget _activity(DcrDetailModel d, ColorScheme scheme) {
    final day = d.day;
    final visits = day?.visits ?? const <DcrDayVisit>[];
    final samplesByVisit = <String, List<DcrSample>>{};
    for (final sample in day?.samples ?? const <DcrSample>[]) {
      if (sample.visitId != null) {
        samplesByVisit.putIfAbsent(sample.visitId!, () => []).add(sample);
      }
    }

    Color statusColor(String status) => switch (status) {
          'completed' => AppColors.success,
          'missed' => AppColors.danger,
          _ => AppColors.brand500,
        };

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (day?.session != null) ...[
          _sectionLabel('Field day', scheme),
          const SizedBox(height: 4),
          Text(
            [
              'In ${DateFormat('h:mm a').format(day!.session!.checkInAt)}',
              day.session!.checkOutAt == null
                  ? 'not checked out'
                  : 'out ${DateFormat('h:mm a').format(day.session!.checkOutAt!)}',
              '${day.session!.distanceKm} km',
            ].join(' · '),
            style:
                AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.md),
        ],

        if (_canDetailing && day != null && (day.detailingSummary.planned > 0 || day.detailings.isNotEmpty)) ...[
          _sectionLabel('E-detailing plan vs actual', scheme),
          const SizedBox(height: AppSpacing.xs),
          Wrap(spacing: AppSpacing.sm, runSpacing: 6, children: [
            PrBadge('${day.detailingSummary.planned} planned', tone: PrBadgeTone.info),
            PrBadge('${day.detailingSummary.plannedPresented} presented', tone: PrBadgeTone.success),
            if (day.detailingSummary.plannedSkipped > 0)
              PrBadge('${day.detailingSummary.plannedSkipped} skipped', tone: PrBadgeTone.warning),
            if (day.detailingSummary.plannedUnresolved > 0)
              PrBadge('${day.detailingSummary.plannedUnresolved} unresolved', tone: PrBadgeTone.danger),
            if (day.detailingSummary.additionalPresented > 0)
              PrBadge('${day.detailingSummary.additionalPresented} additional', tone: PrBadgeTone.brand),
            if (day.detailingSummary.standalonePresented > 0)
              PrBadge('${day.detailingSummary.standalonePresented} standalone', tone: PrBadgeTone.neutral),
          ]),
          const SizedBox(height: AppSpacing.md),
        ],

        if (day != null) ...[
          Wrap(
            spacing: AppSpacing.sm,
            runSpacing: 6,
            children: [
              PrBadge('${day.plannedStops} planned stops',
                  tone: PrBadgeTone.info),
              PrBadge('${day.completedPlanned} planned completed',
                  tone: PrBadgeTone.success),
              if (day.completedAdditional > 0)
                PrBadge('${day.completedAdditional} additional completed',
                    tone: PrBadgeTone.brand),
              if (day.missed > 0)
                PrBadge('${day.missed} missed', tone: PrBadgeTone.warning),
              if (day.notAttempted > 0)
                PrBadge('${day.notAttempted} not attempted',
                    tone: PrBadgeTone.warning),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
        ],

        // Planned against handed over, for the products where they differ.
        //
        // Nothing here moves stock. The units never left the territory shelf —
        // a plan is only a plan — so approving the report returns nothing. The
        // value is letting whoever approves it see the difference first.
        if (_canSamples && (day?.sampleVariance.isNotEmpty ?? false)) ...[
          _sectionLabel('Sample variance', scheme),
          const SizedBox(height: 2),
          Text(
            'Short of plan is a call that did not go as intended; over plan is '
            'usually a doctor asking for something else.',
            style:
                AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
          ),
          const SizedBox(height: AppSpacing.sm),
          for (final v in day!.sampleVariance)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.xs),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(v.productName, style: AppTextStyles.bodyMd),
                        if (v.doctorName != null)
                          Text(v.doctorName!,
                              style: AppTextStyles.labelSm
                                  .copyWith(color: scheme.onSurfaceVariant)),
                      ],
                    ),
                  ),
                  Text('${v.units.quantity(v.planned)} planned · ${v.units.quantity(v.given)} given',
                      style: AppTextStyles.labelSm
                          .copyWith(color: scheme.onSurfaceVariant)),
                  const SizedBox(width: AppSpacing.xs),
                  PrBadge(
                    '${v.difference > 0 ? '+' : ''}${v.difference}',
                    tone: v.isShort ? PrBadgeTone.warning : PrBadgeTone.info,
                  ),
                ],
              ),
            ),
          const SizedBox(height: AppSpacing.md),
        ],

        // Shown, never used to block: a rep who genuinely could not check out
        // must still be able to file the day.
        if ((day?.gaps.isNotEmpty ?? false)) ...[
          Container(
            padding: const EdgeInsets.all(AppSpacing.md),
            decoration: BoxDecoration(
              color: AppColors.warning.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Needs attention',
                    style: AppTextStyles.labelSm.copyWith(
                        color: AppColors.warning, fontWeight: FontWeight.w700)),
                const SizedBox(height: 4),
                for (final g in day!.gaps)
                  Text('• $g', style: AppTextStyles.bodySm),
              ],
            ),
          ),
          const SizedBox(height: AppSpacing.md),
        ],

        _sectionLabel('Visit evidence', scheme),
        const SizedBox(height: 4),
        if (visits.isEmpty)
          Text('No visits recorded on this day.',
              style:
                  AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
        else
          for (final v in visits)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 8,
                    height: 8,
                    margin: const EdgeInsets.only(top: 6, right: AppSpacing.sm),
                    decoration: BoxDecoration(
                      color: statusColor(v.status),
                      shape: BoxShape.circle,
                    ),
                  ),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(v.targetName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.bodyMd),
                        Text(
                          [
                            DateFormat('h:mm a')
                                .format(v.completedAt ?? v.scheduledAt),
                            v.targetCode,
                            v.city,
                            if (v.durationMinutes != null)
                              '${v.durationMinutes} min',
                            if (v.sampleCount > 0)
                              '${v.sampleCount} sample units',
                            // Absence of GPS is worth stating on an anti-fraud
                            // product, not quietly omitted.
                            if (v.isCompleted && !v.hasLocation) 'no GPS',
                          ]
                              .whereType<String>()
                              .where((t) => t.isNotEmpty)
                              .join(' · '),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant),
                        ),
                        if ((samplesByVisit[v.id] ?? const <DcrSample>[])
                            .isNotEmpty) ...[
                          const SizedBox(height: 3),
                          for (final sample
                              in samplesByVisit[v.id] ?? const <DcrSample>[])
                            Text(
                              '${sample.productName} · ${sample.units.quantity(sample.quantity)}',
                              style: AppTextStyles.labelSm.copyWith(
                                color: AppColors.success,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                        ],
                        if (v.detailings.isNotEmpty) ...[
                          const SizedBox(height: 3),
                          for (final item in v.detailings)
                            Text('E-detailing: ${item.assetTitle} · ${item.status == 'presented' ? '${item.secondsViewed}s${item.reaction == null ? '' : ' · ${item.reaction}'}' : 'skipped · ${item.skipReason ?? ''}'}',
                              style: AppTextStyles.labelSm.copyWith(color: AppColors.brand600, fontWeight: FontWeight.w600)),
                        ],
                        if ((v.notes ?? '').trim().isNotEmpty) ...[
                          const SizedBox(height: 3),
                          Text(
                            'Note: ${v.notes}',
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.labelSm
                                .copyWith(color: scheme.onSurfaceVariant),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      PrBadge(v.targetType, tone: PrBadgeTone.neutral),
                      const SizedBox(height: 4),
                      PrBadge(
                        switch (v.status) {
                          'completed' => 'Completed',
                          'missed' => 'Missed',
                          'in_progress' => 'In progress',
                          _ => v.status.replaceAll('_', ' '),
                        },
                        tone: switch (v.status) {
                          'completed' => PrBadgeTone.success,
                          'missed' => PrBadgeTone.danger,
                          _ => PrBadgeTone.warning,
                        },
                      ),
                      const SizedBox(height: 4),
                      // The distinction an approver reads a deviation for.
                      PrBadge(v.isPlanned ? 'Planned' : 'Additional',
                          tone: v.isPlanned
                              ? PrBadgeTone.info
                              : PrBadgeTone.warning),
                    ],
                  ),
                ],
              ),
            ),

        if (_canDetailing && day?.detailings.any((item) => item.source == 'standalone') == true) ...[
          const SizedBox(height: AppSpacing.md),
          _sectionLabel('Standalone e-detailing', scheme),
          const SizedBox(height: AppSpacing.xs),
          for (final item in day!.detailings.where((item) => item.source == 'standalone'))
            Padding(padding: const EdgeInsets.only(bottom: AppSpacing.xs),
              child: Text('${item.targetName} · ${item.assetTitle} · ${item.secondsViewed}s', style: AppTextStyles.bodySm)),
        ],

        if (day != null &&
            (day.orderCount > 0 ||
                day.rcpaCount > 0 ||
                day.eventCount > 0)) ...[
          const SizedBox(height: AppSpacing.md),
          _sectionLabel('Also today', scheme),
          const SizedBox(height: 4),
          Text(
            [
              if (day.orderCount > 0) '${day.orderCount} orders',
              if (day.rcpaCount > 0) '${day.rcpaCount} RCPA entries',
              if (day.eventCount > 0) '${day.eventCount} events',
            ].join(' · '),
            style:
                AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
          ),
        ],

        if ((d.approverComment ?? '').isNotEmpty) ...[
          const SizedBox(height: AppSpacing.md),
          _sectionLabel(
              d.status == DcrStatus.rejected
                  ? 'Rejection reason'
                  : 'Approver comment',
              scheme),
          const SizedBox(height: 4),
          Text(d.approverComment!, style: AppTextStyles.bodySm),
        ],
      ],
    );
  }

  Widget _expenses(DcrDetailModel d, ColorScheme scheme) {
    // The day's expenses, not the visit's: travel and daily allowance are not
    // attached to a visit, so reading them off one missed them entirely.
    final items = d.day?.expenses ?? d.expenses;
    if (items.isEmpty) {
      return Text('No expenses linked to this DCR.',
          style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant));
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final e in items)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    '${e.category[0].toUpperCase()}${e.category.substring(1)}',
                    style: AppTextStyles.bodySm,
                  ),
                ),
                PrBadge(
                  e.status,
                  tone: switch (e.status) {
                    'approved' => PrBadgeTone.success,
                    'rejected' => PrBadgeTone.danger,
                    _ => PrBadgeTone.warning,
                  },
                ),
                const SizedBox(width: AppSpacing.sm),
                Text(_currency.format(e.amount), style: AppTextStyles.bodySm),
              ],
            ),
          ),
        Divider(height: AppSpacing.md, color: Theme.of(context).dividerColor),
        Row(
          children: [
            const Expanded(child: Text('Total', style: AppTextStyles.bodyMd)),
            Text(_currency.format(d.day?.expenseTotal ?? d.expenseTotal),
                style:
                    AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w700)),
          ],
        ),
      ],
    );
  }

  // ── actions ────────────────────────────────────────────────────────────

  Widget _actions(DcrDetailModel d,
      {required bool isOwnDraft,
      required bool isPending,
      required DcrAmendment? amendment,
      required bool isOwnAmendmentDraft,
      required bool canApproveAmendment}) {
    final buttons = <Widget>[];

    if (isOwnDraft) {
      buttons.addAll([
        Expanded(
          child: PrButton('Edit',
              variant: PrButtonVariant.secondary,
              onPressed: _busy ? null : () => _edit(d)),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          flex: 2,
          child: PrButton('Submit',
              loading: _busy,
              onPressed: () => _run(
                    () => ref.read(dcrApiProvider).submit(d.id,
                        expectedWorkflowVersion: d.workflowVersion),
                    'Report submitted for review',
                  )),
        ),
      ]);
    } else if (isOwnAmendmentDraft && amendment != null) {
      buttons.add(Expanded(
          child: PrButton('Submit amendment ${amendment.revision}',
              loading: _busy,
              onPressed: () => _run(
                  () => ref
                      .read(dcrApiProvider)
                      .submitAmendment(d.id, amendment.revision),
                  'Amendment submitted for review'))));
    } else if (canApproveAmendment && amendment != null) {
      buttons.addAll([
        Expanded(
            child: PrButton('Return',
                variant: PrButtonVariant.destructive,
                loading: _busy, onPressed: () {
          final comment = _comment.text.trim();
          if (!_requireDecisionComment(
              'A reason is required when returning an amendment.')) {
            return;
          }
          _run(
              () => ref
                  .read(dcrApiProvider)
                  .rejectAmendment(d.id, amendment.revision, comment),
              'Amendment returned');
        })),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
            child: PrButton('Approve amendment',
                loading: _busy,
                onPressed: () => _run(
                    () => ref.read(dcrApiProvider).approveAmendment(
                        d.id, amendment.revision,
                        comment: _comment.text.trim().isEmpty
                            ? null
                            : _comment.text.trim()),
                    'Amendment approved'))),
      ]);
    } else if (_canApprove(d) && isPending) {
      buttons.addAll([
        Expanded(
          child: PrButton('Reject',
              variant: PrButtonVariant.destructive,
              loading: _busy, onPressed: () {
            final comment = _comment.text.trim();
            if (!_requireDecisionComment('A rejection reason is required.')) {
              return;
            }
            _run(
                () => ref.read(dcrApiProvider).reject(d.id, comment,
                    expectedWorkflowVersion: d.workflowVersion),
                'Report rejected');
          }),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          child: PrButton('Approve',
              loading: _busy,
              onPressed: () => _run(
                    () => ref.read(dcrApiProvider).approve(
                          d.id,
                          comment: _comment.text.trim().isEmpty
                              ? null
                              : _comment.text.trim(),
                          expectedWorkflowVersion: d.workflowVersion,
                        ),
                    'Report approved',
                  )),
        ),
      ]);
    } else {
      buttons.add(Expanded(
        child: PrButton('Close',
            variant: PrButtonVariant.secondary,
            onPressed: () => Navigator.of(context).pop(_changed)),
      ));
    }

    return Row(children: buttons);
  }

  // ── bits ───────────────────────────────────────────────────────────────

  Widget _sectionLabel(String text, ColorScheme scheme) => Text(
        text.toUpperCase(),
        style: AppTextStyles.labelSm.copyWith(
          fontWeight: FontWeight.w800,
          letterSpacing: 1.2,
          color: scheme.onSurfaceVariant,
        ),
      );

  Widget _row(IconData icon, String label, String value, ColorScheme scheme) =>
      _custom(icon, label, Text(value, style: AppTextStyles.bodySm), scheme);

  Widget _custom(
          IconData icon, String label, Widget value, ColorScheme scheme) =>
      Padding(
        padding: const EdgeInsets.only(bottom: AppSpacing.sm),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, size: 15, color: scheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label.toUpperCase(),
                      style: AppTextStyles.labelSm.copyWith(
                        letterSpacing: 0.8,
                        color: scheme.onSurfaceVariant,
                      )),
                  value,
                ],
              ),
            ),
          ],
        ),
      );
}

/// "24 Nov 2026 · Invoiced" for an order line on the DCR.
String dcrOrderDetail(Map<String, dynamic> order) {
  final date = DateTime.tryParse('${order['workDate'] ?? ''}');
  final status = '${order['status'] ?? ''}'.replaceAll('_', ' ');
  return [
    if (date != null) DateFormat('d MMM yyyy').format(date),
    if (status.isNotEmpty) '${status[0].toUpperCase()}${status.substring(1)}',
  ].join(' · ');
}
