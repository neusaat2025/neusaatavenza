import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart';

import '../../core/api/visits_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';
import 'visit_edit_sheet.dart';
import '../orders/quick_customer_order.dart';
import 'visits_list_screen.dart' show visitStatusLabel, visitStatusTone;

final visitDetailProvider = FutureProvider.family<Visit?, String>((ref, id) {
  return ref.watch(visitsApiProvider).getById(id);
});

final _currency = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);

class VisitDetailScreen extends ConsumerStatefulWidget {
  const VisitDetailScreen({required this.visitId, super.key});
  final String visitId;

  @override
  ConsumerState<VisitDetailScreen> createState() => _VisitDetailScreenState();
}

class _VisitDetailScreenState extends ConsumerState<VisitDetailScreen> {
  bool _busy = false;

  void _refresh() {
    ref.invalidate(visitDetailProvider(widget.visitId));
    ref.invalidate(visitsPageProvider);
    ref.invalidate(visitsListProvider);
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _edit(Visit visit) async {
    final saved = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => VisitEditSheet(visit: visit),
    );
    if (saved == true && mounted) {
      _refresh();
      showAppSnack(context, 'Visit updated');
    }
  }

  Future<void> _delete(Visit visit) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete this visit?'),
        content: Text(
          'This permanently removes the planned visit with ${visit.doctorName}. '
          'It will no longer appear in the queue.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Yes, delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _busy = true);
    try {
      await ref.read(visitsApiProvider).delete(visit.id);
      _refresh();
      if (mounted) {
        showAppSnack(context, 'Visit deleted');
        Navigator.of(context).maybePop();
      }
    } catch (e) {
      if (mounted) {
        // The API answers 409 when the visit has started or already passed.
        showAppSnack(context, _reason(e, 'Could not delete this visit'), error: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(visitDetailProvider(widget.visitId));

    return Scaffold(
      // The shell above already resizes for the keyboard (Scaffold
      // resizeToAvoidBottomInset defaults to true there). This nested Scaffold
      // resizing again subtracted the keyboard height a second time, leaving a
      // blank band that size between the content and the keyboard whenever a
      // field here was focused — the same fix visits_list_screen carries.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(title: const Text('Visit detail')),
      body: async.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(AppSpacing.lg),
          child: Column(children: [
            SkeletonCard(height: 180),
            SizedBox(height: AppSpacing.md),
            SkeletonCard(height: 160),
            SizedBox(height: AppSpacing.md),
            SkeletonCard(height: 120),
          ]),
        ),
        error: (e, _) => EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: "Couldn't load visit",
          description: _reason(e, 'Check your connection and try again.'),
        ),
        data: (visit) {
          if (visit == null) {
            return const EmptyStateView(
              icon: Icons.search_off,
              title: 'Visit not found',
              description: 'It may have been deleted.',
            );
          }
          return _body(visit);
        },
      ),
    );
  }

  Widget _body(Visit visit) {
    final scheme = Theme.of(context).colorScheme;
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        if (visit.hasLocation) _map(visit),
        QuickCustomerOrder(customerType: visit.visitType, customerId: visit.doctorId, customerName: visit.doctorName, sourceVisitId: visit.id),
        if (visit.hasLocation) const SizedBox(height: AppSpacing.md),
        _header(visit, scheme),
        const SizedBox(height: AppSpacing.md),
        _summary(visit, scheme),
        if (visit.dcr != null) ...[
          const SizedBox(height: AppSpacing.md),
          _dcr(visit.dcr!),
        ],
        // Samples is a Pro feature: no section when the plan leaves it out.
        if (ref.watch(permissionsProvider).valueOrNull?.can('samples') == true) ...[
          const SizedBox(height: AppSpacing.md),
          _samples(visit, scheme),
        ],
        if (visit.expenses.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.md),
          _expenses(visit, scheme),
        ],
        // Only a planned visit still in the future can be changed — the API
        // rejects anything else with 409, so hiding the actions is honest.
        if (visit.isEditable) ...[
          const SizedBox(height: AppSpacing.lg),
          Row(
            children: [
              Expanded(
                child: PrButton('Delete',
                    variant: PrButtonVariant.destructive,
                    icon: const Icon(Icons.delete_outline, size: 16),
                    loading: _busy,
                    onPressed: () => _delete(visit)),
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                flex: 2,
                child: PrButton('Edit visit',
                    icon: const Icon(Icons.edit_outlined, size: 16),
                    onPressed: _busy ? null : () => _edit(visit)),
              ),
            ],
          ),
        ],
        const SizedBox(height: AppSpacing.xl),
      ],
    );
  }

  Widget _map(Visit visit) => ClipRRect(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        child: SizedBox(
          height: 180,
          child: FlutterMap(
            options: MapOptions(
              initialCenter: LatLng(visit.latitude!, visit.longitude!),
              initialZoom: 14,
              interactionOptions: const InteractionOptions(flags: InteractiveFlag.none),
            ),
            children: [
              TileLayer(
                urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                userAgentPackageName: 'com.neusaat.avenza',
              ),
              MarkerLayer(markers: [
                Marker(
                  point: LatLng(visit.latitude!, visit.longitude!),
                  width: 36,
                  height: 36,
                  child: const Icon(Icons.location_on, color: AppColors.brand500, size: 36),
                ),
              ]),
            ],
          ),
        ),
      );

  Widget _header(Visit visit, ColorScheme scheme) => PrCard(
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(visit.doctorName, style: AppTextStyles.headingMd),
                  if ((visit.specialty ?? visit.city) != null)
                    Text(
                      [visit.specialty, visit.city].whereType<String>().join(' · '),
                      style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
                    ),
                ],
              ),
            ),
            PrBadge(visitStatusLabel(visit.status), tone: visitStatusTone(visit.status)),
          ],
        ),
      );

  Widget _summary(Visit visit, ColorScheme scheme) => PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _sectionLabel('Visit details', scheme),
            const SizedBox(height: AppSpacing.sm),
            _row(Icons.event_outlined, 'Scheduled',
                DateFormat('d MMM yyyy · h:mm a').format(visit.scheduledAt), scheme),
            if (visit.completedAt != null)
              _row(Icons.check_circle_outline, 'Completed',
                  DateFormat('d MMM yyyy · h:mm a').format(visit.completedAt!), scheme),
            if ((visit.repName ?? '').isNotEmpty)
              _row(
                  Icons.person_outline,
                  'Rep',
                  [visit.repName, visit.repEmail].whereType<String>().join(' · '),
                  scheme),
            _row(
                Icons.place_outlined,
                'Location',
                visit.hasLocation
                    ? '${visit.latitude!.toStringAsFixed(5)}, ${visit.longitude!.toStringAsFixed(5)}'
                    : (visit.city ?? '—'),
                scheme),
            if (visit.accompaniedByName != null)
              _row(Icons.groups_outlined, 'Joint working',
                  'With ${visit.accompaniedByName}', scheme),
            if (visit.missedReason != null)
              _row(Icons.cancel_outlined, 'Missed reason',
                  visit.missedReason!.replaceAll('_', ' '), scheme),
            if (visit.feedbackScore != null) _feedback(visit.feedbackScore!, scheme),
            if ((visit.notes ?? '').isNotEmpty) ...[
              const SizedBox(height: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.all(AppSpacing.md),
                decoration: BoxDecoration(
                  color: scheme.onSurface.withValues(alpha: 0.04),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Text(visit.notes!, style: AppTextStyles.bodySm),
              ),
            ],
          ],
        ),
      );

  Widget _feedback(int score, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(top: AppSpacing.sm),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(Icons.star_outline, size: 15, color: scheme.onSurfaceVariant),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('FEEDBACK',
                      style: AppTextStyles.labelSm.copyWith(
                        letterSpacing: 0.8,
                        color: scheme.onSurfaceVariant,
                      )),
                  Row(
                    children: [
                      for (var i = 0; i < 5; i++)
                        Icon(i < score ? Icons.star : Icons.star_border,
                            size: 15, color: AppColors.warning),
                      const SizedBox(width: 6),
                      Text('$score/5',
                          style: AppTextStyles.labelSm
                              .copyWith(color: scheme.onSurfaceVariant)),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      );

  Widget _dcr(VisitDcr dcr) => PrCard(
        child: Row(
          children: [
            const Icon(Icons.assignment_outlined, size: 18, color: AppColors.brand500),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('DCR', style: AppTextStyles.headingSm),
                  if (dcr.date != null)
                    Text(DateFormat('d MMM yyyy').format(dcr.date!),
                        style: AppTextStyles.labelSm.copyWith(
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                        )),
                ],
              ),
            ),
            PrBadge(
              dcr.status,
              tone: switch (dcr.status) {
                'approved' => PrBadgeTone.success,
                'rejected' => PrBadgeTone.danger,
                'submitted' => PrBadgeTone.info,
                _ => PrBadgeTone.warning,
              },
            ),
          ],
        ),
      );

  Widget _samples(Visit visit, ColorScheme scheme) => PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _sectionLabel('Samples', scheme),
            const SizedBox(height: AppSpacing.sm),
            if (visit.samples.isEmpty)
              Text('No samples logged for this visit.',
                  style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant))
            else
              for (final s in visit.samples)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(s.productName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.bodySm),
                            if ((s.category ?? '').isNotEmpty)
                              Text(s.category!,
                                  style: AppTextStyles.labelSm
                                      .copyWith(color: scheme.onSurfaceVariant)),
                          ],
                        ),
                      ),
                      PrBadge(s.units.quantity(s.quantity), tone: PrBadgeTone.brand),
                    ],
                  ),
                ),
          ],
        ),
      );

  Widget _expenses(Visit visit, ColorScheme scheme) => PrCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _sectionLabel('Expenses', scheme),
            const SizedBox(height: AppSpacing.sm),
            for (final e in visit.expenses)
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
                    Text(_currency.format(e.amount), style: AppTextStyles.bodySm),
                  ],
                ),
              ),
            Divider(height: AppSpacing.md, color: Theme.of(context).dividerColor),
            Row(
              children: [
                const Expanded(
                  child: Text('Total',
                      style: AppTextStyles.bodyMd,
                      textAlign: TextAlign.start),
                ),
                Text(_currency.format(visit.expenseTotal),
                    style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w700)),
              ],
            ),
          ],
        ),
      );

  Widget _sectionLabel(String text, ColorScheme scheme) => Text(
        text.toUpperCase(),
        style: AppTextStyles.labelSm.copyWith(
          fontWeight: FontWeight.w800,
          letterSpacing: 1.2,
          color: scheme.onSurfaceVariant,
        ),
      );

  Widget _row(IconData icon, String label, String value, ColorScheme scheme) => Padding(
        padding: const EdgeInsets.only(top: AppSpacing.sm),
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
                  Text(value, style: AppTextStyles.bodySm),
                ],
              ),
            ),
          ],
        ),
      );
}
