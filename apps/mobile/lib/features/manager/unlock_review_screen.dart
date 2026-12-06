import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart';

import '../../core/api/unlock_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';

final _dateTimeFmt = DateFormat('d MMM yy, HH:mm');
final _dateFmt = DateFormat('d MMM yy');

/// Access reviews — accounts placed under review for identity verification.
///
/// Copy convention from web: never "fraud" or "cheat" in user-facing text.
/// The workflow is framed as verifying identity and restoring access.
class UnlockReviewListScreen extends ConsumerStatefulWidget {
  const UnlockReviewListScreen({super.key});

  @override
  ConsumerState<UnlockReviewListScreen> createState() => _UnlockReviewListScreenState();
}

class _UnlockReviewListScreenState extends ConsumerState<UnlockReviewListScreen> {
  UnlockStatus _status = UnlockStatus.pending;

  @override
  Widget build(BuildContext context) {
    final cases = ref.watch(unlockCasesProvider(_status));
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(title: const Text('Access reviews')),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  "Accounts placed under review for identity verification. Confirm the "
                  "rep's identity, then restore access or escalate as needed.",
                  style: AppTextStyles.bodySm.copyWith(color: muted),
                ),
                const SizedBox(height: AppSpacing.sm),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: PrFilterChips<UnlockStatus>(
                    scrollable: false,
                    options: [
                      for (final s in UnlockStatus.values) PrFilterOption(value: s, label: s.label),
                    ],
                    selected: _status,
                    onSelected: (v) => setState(() => _status = v ?? UnlockStatus.pending),
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: cases.when(
              loading: () => const Column(
                children: [SkeletonCard(height: 88), SkeletonCard(height: 88), SkeletonCard(height: 88)],
              ),
              error: (e, _) => EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: 'Could not load',
                description: e.toString(),
              ),
              data: (list) {
                if (list.isEmpty) {
                  return EmptyStateView(
                    icon: Icons.verified_user_outlined,
                    title: _status == UnlockStatus.pending ? 'Nothing to review' : 'No records in this filter',
                    description: _status == UnlockStatus.pending
                        ? 'No accounts are currently awaiting verification.'
                        : 'Change the status filter to see additional records.',
                  );
                }
                return PrRefreshIndicator(
                  onRefresh: () async => ref.invalidate(unlockCasesProvider(_status)),
                  child: ListView.separated(
                    padding: const EdgeInsets.fromLTRB(AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.xxl),
                    itemCount: list.length,
                    separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
                    itemBuilder: (_, i) => _CaseCard(
                      unlockCase: list[i],
                      onTap: () => Navigator.of(context)
                          .push(MaterialPageRoute(
                            builder: (_) => UnlockReviewDetailScreen(caseId: list[i].caseId),
                          ))
                          .then((_) => ref.invalidate(unlockCasesProvider(_status))),
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _CaseCard extends StatelessWidget {
  const _CaseCard({required this.unlockCase, required this.onTap});
  final UnlockCaseSummary unlockCase;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return PrCard(
      accentColor: switch (unlockCase.status) {
        UnlockStatus.escalated => AppColors.danger,
        UnlockStatus.pending => AppColors.warning,
        _ => null,
      },
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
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
                      Text(unlockCase.repName, style: AppTextStyles.headingSm),
                      if (unlockCase.repEmail != null)
                        Text(unlockCase.repEmail!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                    ],
                  ),
                ),
                _StatusBadge(unlockCase.status),
              ],
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(unlockCase.reasonSummary, style: AppTextStyles.bodySm),
            const SizedBox(height: 2),
            Text('${unlockCase.caseId} · ${_dateTimeFmt.format(unlockCase.createdAt)}',
                style: AppTextStyles.labelSm.copyWith(color: muted, fontFamily: 'monospace', fontSize: 10)),
            const SizedBox(height: AppSpacing.sm),
            Align(
              alignment: Alignment.centerRight,
              child: Text(
                switch (unlockCase.status) {
                  UnlockStatus.pending => 'Review →',
                  UnlockStatus.escalated => 'Decide →',
                  _ => 'View →',
                },
                style: AppTextStyles.labelMd.copyWith(color: AppColors.brand500),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StatusBadge extends StatelessWidget {
  const _StatusBadge(this.status);
  final UnlockStatus status;

  @override
  Widget build(BuildContext context) => PrBadge(
        status.label,
        tone: switch (status) {
          UnlockStatus.pending => PrBadgeTone.warning,
          UnlockStatus.escalated => PrBadgeTone.danger,
          UnlockStatus.finalBlocked => PrBadgeTone.danger,
          UnlockStatus.closed => PrBadgeTone.neutral,
          UnlockStatus.reviewed => PrBadgeTone.success,
        },
      );
}

class UnlockReviewDetailScreen extends ConsumerStatefulWidget {
  const UnlockReviewDetailScreen({super.key, required this.caseId});
  final String caseId;

  @override
  ConsumerState<UnlockReviewDetailScreen> createState() => _UnlockReviewDetailScreenState();
}

class _UnlockReviewDetailScreenState extends ConsumerState<UnlockReviewDetailScreen> {
  final _reasonCtl = TextEditingController();
  UnlockResolution? _resolution;
  bool _submitting = false;
  String? _formError;

  /// Permission controls whether this review surface is shown. The API also
  /// supplies available actions for the reviewer, reporting ancestors and admins.
  bool get _isAdmin {
    final permissions = ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('compliance', AccessLevel.write);
  }

  @override
  void dispose() {
    _reasonCtl.dispose();
    super.dispose();
  }

  Future<bool> _confirmDecision(UnlockCaseSummary unlockCase) async {
    final finalDecision = unlockCase.canMakeFinalDecision;
    final selected = _resolution == UnlockResolution.clear ? 'CLEAR' : 'BLOCK';
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(finalDecision ? 'Confirm final $selected decision' : 'Confirm $selected recommendation'),
        content: Text(
          finalDecision
              ? 'Your administrator decision will close this case and supersede any remaining review steps. Your identity and reason will be recorded.'
              : 'Your recommendation and reason will be recorded under your account before the case moves to ${unlockCase.nextStageLabel}.',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Confirm')),
        ],
      ),
    );
    return ok == true;
  }

  Future<void> _submit() async {
    setState(() => _formError = null);
    if (_resolution == null) {
      setState(() => _formError = 'Select a decision.');
      return;
    }
    if (_reasonCtl.text.trim().length < 3) {
      setState(() => _formError = 'Add a reason (at least 3 characters).');
      return;
    }
    final detail = ref.read(unlockCaseDetailProvider(widget.caseId)).valueOrNull;
    if (detail == null) {
      setState(() => _formError = 'Reload this case before recording a decision.');
      return;
    }
    final unlockCase = detail.caseData;
    final confirmed = await _confirmDecision(unlockCase);
    if (!confirmed) return;
    if (!mounted) return;

    setState(() => _submitting = true);
    try {
      await ref.read(unlockApiProvider).review(
            caseId: widget.caseId,
            action: unlockCase.canMakeFinalDecision ? _resolution!.wire : 'FORWARD',
            reason: _reasonCtl.text.trim(),
            version: unlockCase.version,
            recommendation: unlockCase.canMakeFinalDecision ? null : _resolution,
          );
      for (final status in UnlockStatus.values) {
        ref.invalidate(unlockCasesProvider(status));
      }
      ref.invalidate(unlockCaseDetailProvider(widget.caseId));
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Decision recorded: ${_resolution!.label}')),
      );
      Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      setState(() => _formError = 'Could not submit: $e');
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final detail = ref.watch(unlockCaseDetailProvider(widget.caseId));
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(title: Text('Case ${widget.caseId}')),
      body: detail.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: 'Could not load',
          description: e.toString(),
        ),
        data: (d) {
          final c = d.caseData;
          final points = [
            for (final v in d.recentVisits)
              if (v.hasLocation) LatLng(v.latitude!, v.longitude!),
          ];

          return ListView(
            padding: EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.lg + sheetBottomInset(context)),
            children: [
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(c.repName, style: AppTextStyles.headingMd),
                        if (c.repEmail != null)
                          Text(c.repEmail!, style: AppTextStyles.labelSm.copyWith(color: muted)),
                      ],
                    ),
                  ),
                  _StatusBadge(c.status),
                ],
              ),
              const SizedBox(height: AppSpacing.md),

              if (c.appeal != null) ...[
                _Section(
                  icon: Icons.description_outlined,
                  title: "Rep's appeal",
                  child: Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(AppSpacing.md),
                    decoration: BoxDecoration(
                      color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                      borderRadius: BorderRadius.circular(AppRadius.md),
                      border: Border.all(color: Theme.of(context).dividerColor),
                    ),
                    child: Text(c.appeal!.message, style: AppTextStyles.bodyMd),
                  ),
                ),
                const SizedBox(height: AppSpacing.md),
              ],

              _Section(
                icon: Icons.verified_user_outlined,
                title: 'Flags on file (${d.strikes.length})',
                child: d.strikes.isEmpty
                    ? Text('No active flags recorded.', style: AppTextStyles.bodySm.copyWith(color: muted))
                    : Column(
                        children: [
                          for (final s in d.strikes)
                            Container(
                              margin: const EdgeInsets.only(bottom: AppSpacing.xs),
                              padding: const EdgeInsets.all(AppSpacing.sm),
                              decoration: BoxDecoration(
                                border: Border.all(color: Theme.of(context).dividerColor),
                                borderRadius: BorderRadius.circular(AppRadius.md),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text(s.label, style: AppTextStyles.bodyMd),
                                        Row(
                                          children: [
                                            Icon(Icons.schedule, size: 11, color: muted),
                                            const SizedBox(width: 2),
                                            Text(
                                              '${_dateFmt.format(s.issuedAt)}${s.isExpired ? ' · expired' : ''}',
                                              style: AppTextStyles.labelSm.copyWith(color: muted),
                                            ),
                                          ],
                                        ),
                                      ],
                                    ),
                                  ),
                                  if (s.fraudScore != null) _ScoreBadge(score: s.fraudScore!),
                                ],
                              ),
                            ),
                        ],
                      ),
              ),

              if (points.isNotEmpty) ...[
                const SizedBox(height: AppSpacing.md),
                ClipRRect(
                  borderRadius: BorderRadius.circular(AppRadius.lg),
                  child: SizedBox(
                    height: 220,
                    child: FlutterMap(
                      options: MapOptions(initialCenter: points.first, initialZoom: 11),
                      children: [
                        TileLayer(
                          urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                          userAgentPackageName: 'com.neusaat.avenza',
                        ),
                        MarkerLayer(
                          markers: [
                            for (final p in points)
                              Marker(
                                point: p,
                                width: 24,
                                height: 24,
                                child: const Icon(Icons.place, color: AppColors.danger, size: 24),
                              ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              ],

              if (d.recentVisits.isNotEmpty) ...[
                const SizedBox(height: AppSpacing.md),
                _Section(
                  icon: Icons.history,
                  title: 'Recent flagged visits',
                  child: Column(
                    children: [
                      for (final v in d.recentVisits)
                        Container(
                          margin: const EdgeInsets.only(bottom: AppSpacing.xs),
                          padding: const EdgeInsets.all(AppSpacing.sm),
                          decoration: BoxDecoration(
                            border: Border.all(color: Theme.of(context).dividerColor),
                            borderRadius: BorderRadius.circular(AppRadius.md),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(_dateTimeFmt.format(v.createdAt),
                                        style: AppTextStyles.bodySm.copyWith(color: muted)),
                                  ),
                                  _ScoreBadge(score: v.fraudScore),
                                ],
                              ),
                              if (v.flags.isNotEmpty) ...[
                                const SizedBox(height: 4),
                                Wrap(
                                  spacing: AppSpacing.xs,
                                  runSpacing: 4,
                                  children: [
                                    for (final f in v.flags)
                                      Container(
                                        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 2),
                                        decoration: BoxDecoration(
                                          color: Theme.of(context)
                                              .colorScheme
                                              .surfaceContainerHighest
                                              .withValues(alpha: 0.5),
                                          borderRadius: BorderRadius.circular(AppRadius.sm),
                                        ),
                                        child: Text(humaniseFlag(f),
                                            style: AppTextStyles.labelSm.copyWith(color: muted)),
                                      ),
                                  ],
                                ),
                              ],
                            ],
                          ),
                        ),
                    ],
                  ),
                ),
              ],

              const Divider(height: 32),

              // A REVIEWED or CLOSED case is read-only — web shows the
              // recorded outcome instead of the decision form.
              if (!c.status.isActionable)
                _ResolvedSummary(unlockCase: c)
              else if (!c.canRecordDecision)
                const Text('You can view this case. Decisions are available to the assigned reviewer, managers above them, and authorized administrators.')
              else ...[
                if (c.status == UnlockStatus.escalated) _EscalationBanner(unlockCase: c),
                Text(c.canMakeFinalDecision ? 'Final decision' : 'Recommendation', style: AppTextStyles.headingMd),
                Text(c.currentStageLabel, style: AppTextStyles.labelSm.copyWith(color: muted)),
                const SizedBox(height: AppSpacing.sm),
                RadioGroup<UnlockResolution>(
                  groupValue: _resolution,
                  onChanged: (v) => setState(() => _resolution = v),
                  child: Column(
                    children: [
                      for (final option in unlockResolutionsFor(isAdmin: _isAdmin))
                        RadioListTile<UnlockResolution>(
                          contentPadding: EdgeInsets.zero,
                          value: option,
                          title: Text(option.label),
                        ),
                    ],
                  ),
                ),
                const SizedBox(height: AppSpacing.sm),
                TextField(
                  controller: _reasonCtl,
                  minLines: 3,
                  maxLines: 8,
                  decoration: const InputDecoration(
                    labelText: 'Reason / notes *',
                    hintText: 'Context for this decision (kept on the audit trail)…',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (_formError != null) ...[
                  const SizedBox(height: AppSpacing.sm),
                  Text(_formError!, style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
                ],
                const SizedBox(height: AppSpacing.md),
                PrButton(
                  c.canMakeFinalDecision ? 'Record final decision' : 'Forward recommendation',
                  icon: const Icon(Icons.verified_user_outlined, size: 18, color: Colors.white),
                  loading: _submitting,
                  fullWidth: true,
                  onPressed: _submit,
                ),
                const SizedBox(height: AppSpacing.xs),
                Text(
                  'Your authenticated account, reason, case version, and confirmation are recorded in the audit trail.',
                  style: AppTextStyles.labelSm.copyWith(color: muted),
                  textAlign: TextAlign.center,
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}

class _ScoreBadge extends StatelessWidget {
  const _ScoreBadge({required this.score});
  final int score;

  @override
  Widget build(BuildContext context) => PrBadge(
        '$score',
        tone: switch (unlockScoreTone(score)) {
          UnlockScoreTone.danger => PrBadgeTone.danger,
          UnlockScoreTone.warning => PrBadgeTone.warning,
          UnlockScoreTone.neutral => PrBadgeTone.neutral,
        },
      );
}

class _EscalationBanner extends StatelessWidget {
  const _EscalationBanner({required this.unlockCase});
  final UnlockCaseSummary unlockCase;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: AppSpacing.md),
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: AppColors.warning.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: AppColors.warning),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Escalated by manager',
              style: AppTextStyles.labelMd.copyWith(color: AppColors.warning, fontWeight: FontWeight.w700)),
          if (unlockCase.unlockReason != null)
            Text("Manager's note: ${unlockCase.unlockReason}",
                style: AppTextStyles.bodySm.copyWith(color: muted)),
          if (unlockCase.reviewer != null)
            Text(
              'Escalated by ${unlockCase.reviewer!.name}'
              '${unlockCase.reviewedAt != null ? ' on ${_dateFmt.format(unlockCase.reviewedAt!)}' : ''}',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
        ],
      ),
    );
  }
}

class _ResolvedSummary extends StatelessWidget {
  const _ResolvedSummary({required this.unlockCase});
  final UnlockCaseSummary unlockCase;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: Border.all(color: Theme.of(context).dividerColor),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Resolved: '
            '${unlockCase.resolution?.label ?? '—'}',
            style: AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w700),
          ),
          if (unlockCase.unlockReason != null) ...[
            const SizedBox(height: 4),
            Text(unlockCase.unlockReason!, style: AppTextStyles.bodySm.copyWith(color: muted)),
          ],
          if (unlockCase.reviewedAt != null) ...[
            const SizedBox(height: 4),
            Text(
              'Reviewed ${_dateTimeFmt.format(unlockCase.reviewedAt!)}'
              '${unlockCase.reviewer != null ? ' by ${unlockCase.reviewer!.name}' : ''}',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
          ],
        ],
      ),
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.icon, required this.title, required this.child});
  final IconData icon;
  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Icon(icon, size: 13, color: muted),
            const SizedBox(width: 4),
            Text(title.toUpperCase(),
                style: AppTextStyles.labelSm.copyWith(color: muted, letterSpacing: 1)),
          ],
        ),
        const SizedBox(height: AppSpacing.sm),
        child,
      ],
    );
  }
}
