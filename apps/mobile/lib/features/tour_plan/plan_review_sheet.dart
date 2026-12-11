import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/tour_plan_api.dart';
import '../../core/models/product_units.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import 'tour_calendar.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';
/// A manager's decision on someone else's plan.
enum ReviewDecision { approve, reject }

class ReviewOutcome {
  const ReviewOutcome(this.decision, this.comment);
  final ReviewDecision decision;
  final String comment;
}

/// Read a rep's plan and decide on it.
///
/// Mobile had no team-facing surface at all: the only approve/reject buttons
/// lived on the manager's *own* plan, which the API auto-approves on submit —
/// so they could never appear. A manager could not review a rep's plan on a
/// phone even though the endpoints have always been there.
class PlanReviewSheet extends ConsumerStatefulWidget {
  const PlanReviewSheet({
    required this.plan,
    required this.canAct,
    required this.doctorName,
    super.key,
  });

  final TourPlan plan;

  /// Whether this plan is in a state the viewer can decide on.
  final bool canAct;
  final String Function(String id) doctorName;

  @override
  ConsumerState<PlanReviewSheet> createState() => _PlanReviewSheetState();
}

class _PlanReviewSheetState extends ConsumerState<PlanReviewSheet> {
  final _comment = TextEditingController();

  /// Web's two-step reject flow: the reason is required, so it gets its own
  /// step rather than sitting alongside the approve button.
  bool _rejectMode = false;

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  bool get _isRevisionRequest => widget.plan.status == TourPlanStatus.revisionRequested;

  @override
  Widget build(BuildContext context) {
    final perms = ref.watch(permissionsProvider).valueOrNull;
    final scheme = Theme.of(context).colorScheme;
    final plan = widget.plan;
    final fieldDays = plan.days.where((d) => d.workType == 'field').toList();
    final totalDocs = {for (final d in fieldDays) ...d.doctorIds}.length;
    final totalStops = plan.days.fold<int>(0, (sum, day) => sum + day.stopCount);
    final review = plan.review;
    final samples = review?.days.expand((day) => day.samples) ?? plan.days.expand((day) => day.samplePlans);
    final sampleSummary = ProductUnits.summary(samples.map((sample) => (quantity:sample.quantity,units:sample.units)));

    return UnsavedChangesGuard(
        controllers: [_comment],
        child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(
              AppSpacing.lg, AppSpacing.lg, AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Tour plan', style: AppTextStyles.headingLg),
              const SizedBox(height: 2),
              Text(
                '${plan.repName ?? 'Rep'} · ${formatMonth(plan.month)}',
                style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.md),
              Row(
                children: [
                  PrBadge(plan.status.label, tone: statusTone(plan.status)),
                  if (plan.submittedAt != null) ...[
                    const SizedBox(width: AppSpacing.sm),
                    Text(
                      'Submitted ${DateFormat('d MMM').format(plan.submittedAt!)}',
                      style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              Row(
                children: [
                  _stat('Planned days', review?.plannedDays ?? plan.days.length),
                  const SizedBox(width: AppSpacing.sm),
                  _stat('Field days', review?.fieldDays ?? fieldDays.length),
                  const SizedBox(width: AppSpacing.sm),
                  _stat('Doctors', review?.doctorCount ?? totalDocs),
                ],
              ),
              const SizedBox(height: AppSpacing.sm),
              Row(
                children: [
                  _stat('All stops', review?.stopCount ?? totalStops),
                  const SizedBox(width: AppSpacing.sm),
                  // Pro features: no tile when the company's plan leaves them out.
                  if (perms?.can('samples') == true) ...[
                    const SizedBox(width: AppSpacing.sm),
                    _stat('Samples', sampleSummary.isEmpty ? 'None' : sampleSummary),
                  ],
                  if (perms?.can('detailing') == true) ...[
                    const SizedBox(width: AppSpacing.sm),
                    _stat('Detailing', review?.detailingMaterials ??
                      plan.days.fold<int>(0, (sum, day) => sum + day.detailingPlans.length)),
                  ],
                ],
              ),
              const SizedBox(height: AppSpacing.md),
              Flexible(
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (plan.days.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
                          child: Text('No days in this plan.',
                              textAlign: TextAlign.center,
                              style: AppTextStyles.bodySm
                                  .copyWith(color: scheme.onSurfaceVariant)),
                        ),
                      if (review != null)
                        for (final d in review.days) _reviewDayRow(d, scheme)
                      else
                        for (final d in plan.days) _dayRow(d, scheme),
                      if (_isRevisionRequest && (plan.repRevisionNote ?? '').isNotEmpty) ...[
                        const SizedBox(height: AppSpacing.md),
                        _noteCard(
                          "Rep's revision reason",
                          plan.repRevisionNote!,
                          AppColors.warning,
                        ),
                      ],
                      if (!_isRevisionRequest && (plan.approverComment ?? '').isNotEmpty) ...[
                        const SizedBox(height: AppSpacing.md),
                        _noteCard('Manager note', plan.approverComment!, AppColors.info),
                      ],
                      if (widget.canAct) ...[
                        const SizedBox(height: AppSpacing.md),
                        TextField(
                          controller: _comment,
                          autofocus: _rejectMode,
                          maxLines: _rejectMode ? 3 : 1,
                          decoration: InputDecoration(
                            labelText: _rejectMode
                                ? 'Reason for revision (shown to rep)'
                                : _isRevisionRequest
                                    ? 'Note to rep (optional)'
                                    : 'Approval note (optional)',
                            hintText: _rejectMode
                                ? 'Tell the rep what needs to be changed…'
                                : _isRevisionRequest
                                    ? 'Explain your decision…'
                                    : 'Optional note for the rep',
                          ),
                          onChanged: (_) => setState(() {}),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              _actions(),
            ],
          ),
        ),
      ),
      );
  }

  Widget _stat(String label, Object value) {
    final scheme = Theme.of(context).colorScheme;
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: Column(
          children: [
            Text('$value', style: AppTextStyles.headingMd),
            const SizedBox(height: 2),
            Text(label,
                textAlign: TextAlign.center,
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
          ],
        ),
      ),
    );
  }

  Widget _dayRow(TourPlanDay d, ColorScheme scheme) {
    final brightness = Theme.of(context).brightness;
    final s = styleFor(d.workType);
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.all(AppSpacing.sm),
      decoration: BoxDecoration(
        color: s.fill(brightness),
        border: Border.all(color: s.border(brightness)),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(DateFormat('EEE, d MMM').format(d.date),
                    style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600)),
              ),
              Text(s.label.toUpperCase(),
                  style: AppTextStyles.labelSm.copyWith(
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.6,
                    color: s.color,
                  )),
            ],
          ),
          if (d.doctorIds.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 3),
              child: Text(
                d.doctorIds.map(widget.doctorName).join(', '),
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
            ),
          if ((d.notes ?? '').isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 3),
              child: Text(d.notes!,
                  style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
            ),
        ],
      ),
    );
  }

  Widget _reviewDayRow(TourPlanReviewDay day, ColorScheme scheme) {
    final brightness = Theme.of(context).brightness;
    final style = styleFor(day.workType);
    final sampleUnits = day.samples.fold<int>(0, (sum, sample) => sum + sample.quantity);
    return Container(
      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
      decoration: BoxDecoration(
        color: style.fill(brightness),
        border: Border.all(color: style.border(brightness)),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      // Its own transparent Material, so the row's tap feedback is drawn above
      // the coloured box instead of hidden behind it.
      child: Material(type: MaterialType.transparency, child: ExpansionTile(
        tilePadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md),
        childrenPadding: const EdgeInsets.fromLTRB(
          AppSpacing.md, 0, AppSpacing.md, AppSpacing.md),
        title: Text(DateFormat('EEE, d MMM').format(day.date),
            style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700)),
        subtitle: Text(
          [
            workTypeLabel(day.workType),
            if (day.territoryName != null) day.territoryName!,
            '${day.stops.length} stop${day.stops.length == 1 ? '' : 's'}',
            if (sampleUnits > 0) ProductUnits.summary(day.samples.map((sample) => (quantity:sample.quantity,units:sample.units))),
            if (day.detailings.isNotEmpty) '${day.detailings.length} detailing material${day.detailings.length == 1 ? '' : 's'}',
          ].join(' · '),
          style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
        ),
        children: [
          if (day.stops.isNotEmpty) ...[
            _detailHeading('Visiting order'),
            for (final stop in day.stops)
              Padding(
                padding: const EdgeInsets.only(top: 5),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    CircleAvatar(radius: 10, child: Text('${stop.sequence}', style: const TextStyle(fontSize: 10))),
                    const SizedBox(width: AppSpacing.sm),
                    Expanded(child: Text(
                      '${_clientType(stop.type)} · ${stop.name}'
                      '${stop.routeName != null ? ' · ${stop.headquarterName ?? day.territoryName ?? 'Headquarter'} · ${stop.routeName} · ${stop.areaName ?? 'Route level'}' : stop.city == null || stop.city!.isEmpty ? '' : ' · ${stop.city}'}',
                      style: AppTextStyles.bodySm,
                    )),
                  ],
                ),
              ),
          ],
          if (day.samples.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.md),
            _detailHeading('Planned samples'),
            for (final sample in day.samples)
              Padding(
                padding: const EdgeInsets.only(top: 5),
                child: Text(
                  '${_forStop(day, sample.doctorId)}${sample.productName ?? 'Product'} · ${sample.units.quantity(sample.quantity)}'
                  '${sample.allocations.isEmpty ? '' : ' · ${sample.allocations.map((a) => '${a.batchNo ?? a.batchId} × ${a.quantity}').join(' + ')}'}',
                  style: AppTextStyles.bodySm,
                ),
              ),
          ],
          if (day.detailings.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.md),
            _detailHeading('Planned e-detailing'),
            for (final item in day.detailings)
              Padding(
                padding: const EdgeInsets.only(top: 5),
                child: Text('${_forStop(day, item.targetId)}${item.assetTitle ?? 'Material'}${item.productName == null ? '' : ' · ${item.productName}'}',
                  style: AppTextStyles.bodySm),
              ),
          ],
          if (day.jointWithName != null || day.estimatedKm != null || (day.notes ?? '').isNotEmpty) ...[
            const SizedBox(height: AppSpacing.md),
            _detailHeading('Other details'),
            if (day.jointWithName != null) Text('Joint work: ${day.jointWithName}', style: AppTextStyles.bodySm),
            if (day.estimatedKm != null) Text('Estimated route: ${day.estimatedKm!.toStringAsFixed(1)} km', style: AppTextStyles.bodySm),
            if ((day.notes ?? '').isNotEmpty) Text('Notes: ${day.notes}', style: AppTextStyles.bodySm),
          ],
        ],
      )),
    );
  }

  /// "Dr. Name: " for the stop a planned item is for, so a day with several
  /// doctors shows who gets what.
  String _forStop(TourPlanReviewDay day, String id) {
    for (final stop in day.stops) {
      if (stop.id == id) return '${stop.name}: ';
    }
    return '';
  }

  Widget _detailHeading(String label) => Align(
    alignment: Alignment.centerLeft,
    child: Text(label, style: AppTextStyles.labelSm.copyWith(fontWeight: FontWeight.w800)),
  );

  String _clientType(String type) => switch (type) {
    'chemist' => 'Chemist',
    'stockist' => 'Stockist',
    'farm' => 'Farm',
    _ => 'Doctor',
  };

  Widget _noteCard(String title, String body, Color color) {
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.07),
        border: Border.all(color: color.withValues(alpha: 0.28)),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title.toUpperCase(),
              style: AppTextStyles.labelSm.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: 0.6,
                color: color,
              )),
          const SizedBox(height: 4),
          Text(body, style: AppTextStyles.bodySm),
        ],
      ),
    );
  }

  Widget _actions() {
    if (!widget.canAct) {
      return PrButton('Close',
          variant: PrButtonVariant.secondary,
          fullWidth: true,
          onPressed: () => Navigator.maybePop(context));
    }

    void decide(ReviewDecision d) => Navigator.of(context)
        .pop(ReviewOutcome(d, _comment.text.trim()));

    // Deciding a rep's revision request: grant sends the plan back for editing,
    // deny leaves it approved. Neither needs a mandatory reason.
    if (_isRevisionRequest) {
      return Row(
        children: [
          Expanded(
            child: PrButton('Deny',
                variant: PrButtonVariant.secondary,
                onPressed: () => decide(ReviewDecision.reject)),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: PrButton('Grant revision',
                onPressed: () => decide(ReviewDecision.approve)),
          ),
        ],
      );
    }

    if (_rejectMode) {
      return Row(
        children: [
          Expanded(
            child: PrButton('Back',
                variant: PrButtonVariant.ghost,
                onPressed: () => setState(() => _rejectMode = false)),
          ),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            flex: 2,
            child: PrButton(
              'Send for revision',
              variant: PrButtonVariant.secondary,
              // Web requires a reason before this is enabled.
              onPressed: _comment.text.trim().isEmpty
                  ? null
                  : () => decide(ReviewDecision.reject),
            ),
          ),
        ],
      );
    }

    return Row(
      children: [
        Expanded(
          child: PrButton('Request revision',
              variant: PrButtonVariant.secondary,
              onPressed: () => setState(() {
                    _rejectMode = true;
                    _comment.clear();
                  })),
        ),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          child: PrButton('Approve', onPressed: () => decide(ReviewDecision.approve)),
        ),
      ],
    );
  }
}

/// "August 2026" from `2026-08`.
String formatMonth(String month) {
  final parsed = DateTime.tryParse('$month-01');
  return parsed == null ? month : DateFormat('MMMM yyyy').format(parsed);
}

PrBadgeTone statusTone(TourPlanStatus s) => switch (s) {
      TourPlanStatus.approved => PrBadgeTone.success,
      TourPlanStatus.submitted => PrBadgeTone.info,
      TourPlanStatus.revising || TourPlanStatus.revisionRequested => PrBadgeTone.warning,
      TourPlanStatus.rejected => PrBadgeTone.danger,
      TourPlanStatus.draft => PrBadgeTone.neutral,
    };
