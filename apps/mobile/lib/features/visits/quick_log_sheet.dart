import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import '../../core/api/dio_client.dart';
import '../../core/rbac/permissions.dart';
import '../../core/location/location_integrity_service.dart';
import '../../core/location/field_day_tracking_service.dart';
import '../../core/location/location_trail_service.dart';
import '../../core/theme/tokens.dart';
import '../../core/api/doctor_inventory_api.dart';
import '../../shared/haptics.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/animated_counter.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/fake_location_help_dialog.dart';
import '../../shared/widgets/location_permission_gate.dart';
import 'visit_logging_screen.dart' show buildVisitSamplesPayload;

enum QuickLogPurpose { promotion, followUp, emergency }

extension on QuickLogPurpose {
  String get label => switch (this) {
        QuickLogPurpose.promotion => 'Promotion',
        QuickLogPurpose.followUp => 'Follow-up',
        QuickLogPurpose.emergency => 'Emergency',
      };
  IconData get icon => switch (this) {
        QuickLogPurpose.promotion => Icons.campaign_outlined,
        QuickLogPurpose.followUp => Icons.replay_outlined,
        QuickLogPurpose.emergency => Icons.warning_amber_outlined,
      };
}

/// 1-tap visit logging — target sub-30-second flow.
///
/// Opened as a DraggableScrollableSheet from the FAB long-press or from a
/// planner slot card. If [doctorId] is provided (e.g. coming from the planner),
/// the doctor-picker step is auto-skipped.
class QuickLogSheet extends ConsumerStatefulWidget {
  const QuickLogSheet({
    this.doctorId,
    this.doctorName,
    this.specialty,
    super.key,
  });

  final String? doctorId;
  final String? doctorName;
  final String? specialty;

  @override
  ConsumerState<QuickLogSheet> createState() => _QuickLogSheetState();
}

class _QuickLogSheetState extends ConsumerState<QuickLogSheet> {
  QuickLogPurpose _purpose = QuickLogPurpose.promotion;
  int _feedback = 4;
  /// Keyed by **product id**, not name.
  ///
  /// It used to be keyed by a name from a hardcoded `_topProducts` list and
  /// sent as `{'product': name, 'qty': n}`. `POST /visits` filters on
  /// `productId` (`visits.ts:484`), so every sample logged from this sheet was
  /// accepted with a 201 and then silently dropped — nothing was ever recorded
  /// and no stock moved. `visit_logging_screen` had already found and
  /// documented this; this sheet never got the fix.
  final Map<String, int> _samples = {};
  final _noteCtrl = TextEditingController();
  bool _submitting = false;
  bool _showSamplePicker = false;


  @override
  void dispose() {
    _noteCtrl.dispose();
    super.dispose();
  }

  void _incSample(String p, int delta) {
    setState(() {
      final next = ((_samples[p] ?? 0) + delta).clamp(0, 99);
      _samples[p] = next;
    });
    AppHaptics.light();
  }

  Future<void> _submit() async {
    if (_submitting) return;
    // Asked, with a reason and a route out of a permanent refusal — otherwise a
    // rep who once tapped "Don't allow" logs every visit with no location
    // evidence, silently and forever.
    final hasLocation = await LocationPermissionGate.ensure(
      context,
      ref,
      reason: 'record where this visit took place',
      required: false,
    );
    if (!mounted) return;

    setState(() => _submitting = true);
    AppHaptics.medium();

    try {
      // Phase 6 — capture integrity payload. Only `isMocked == true`
      // blocks submission.
      final integrity = hasLocation
          ? await ref.read(locationIntegrityServiceProvider).capture()
          : null;
      if (integrity != null && integrity.isMocked) {
        if (mounted) {
          setState(() => _submitting = false);
          await FakeLocationHelpDialog.show(context);
        }
        return;
      }
      if (integrity != null && integrity.vpnActive) {
        if (mounted) {
          setState(() => _submitting = false);
          ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text('VPN is active. Turn it off before logging a visit.'),
          ));
        }
        return;
      }

      // GPS in background — silent if unavailable.
      Position? pos;
      try {
        final perm = await Geolocator.checkPermission();
        if (perm == LocationPermission.always || perm == LocationPermission.whileInUse) {
          pos = await Geolocator.getCurrentPosition();
        }
      } catch (_) {}

      final dio = ref.read(apiClientProvider);

      // The shared builder, so this sheet and the full logging screen can never
      // disagree about the shape again.
      final samplesList = _canSamples ? buildVisitSamplesPayload(
        _samples.entries.map((e) => (productId: e.key, qty: e.value)),
      ) : <Map<String, dynamic>>[];
      final selectedProducts = ref.read(productsProvider('')).valueOrNull ?? [];
      for (final entry in samplesList) {
        final product = selectedProducts.where((p) => p.id == entry['productId']).firstOrNull;
        if (product != null) entry['unitVersion'] = product.units.version;
      }

      final trailSamples = await ref
          .read(locationTrailServiceProvider)
          .recentSamplesForVisit();

      await dio.post<dynamic>('/visits', data: {
        if (widget.doctorId != null) 'doctorId': widget.doctorId,
        'purpose': _purpose.label,
        'feedbackScore': _feedback,
        'samples': samplesList,
        'notes': _noteCtrl.text,
        if (pos != null) 'lat': pos.latitude,
        if (pos != null) 'lng': pos.longitude,
        if (integrity != null) 'locationIntegrity': integrity.toJson(),
        if (trailSamples.isNotEmpty) 'locationTrail': trailSamples,
      });

      // Push the location evidence captured around this visit. This used to
      // drain `LocationTrailService`, whose queue was always empty because its
      // sampler never ran; the field-day tracker is what actually holds
      // pending points.
      unawaited(ref.read(fieldDayTrackingServiceProvider).flush());

      // Auto-DCR — runs in parallel with success haptic.
      AppHaptics.success();
      if (mounted) {
        Navigator.of(context).pop(true);
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Visit logged · DCR created')),
        );
      }
    } catch (e) {
      AppHaptics.error();
      if (mounted) {
        setState(() => _submitting = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed: $e')),
        );
      }
    }
  }

  bool get _canSamples =>
      ref.read(permissionsProvider).valueOrNull?.can('samples', AccessLevel.write) == true;

  @override
  Widget build(BuildContext context) {
    ref.watch(permissionsProvider);
    return DraggableScrollableSheet(
      initialChildSize: 0.85,
      minChildSize: 0.5,
      maxChildSize: 0.95,
      expand: false,
      builder: (_, scrollController) {
        return Container(
          decoration: BoxDecoration(
            color: Theme.of(context).scaffoldBackgroundColor,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xl)),
          ),
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Theme.of(context).dividerColor,
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              Expanded(
                child: ListView(
                  controller: scrollController,
                  // A DraggableScrollableSheet takes its height from the screen,
                  // not from the space left above the keyboard, so nothing
                  // shrinks when the keyboard opens and the note field and Log
                  // visit button below sit behind it. Padding the scroll extent
                  // gives them somewhere to scroll to. `sheetBottomInset` is the
                  // keyboard or the navigation bar, whichever is taller — with
                  // the keyboard shut the inset is the nav bar, which would
                  // otherwise cover the button.
                  padding: EdgeInsets.fromLTRB(
                    AppSpacing.lg,
                    AppSpacing.lg,
                    AppSpacing.lg,
                    AppSpacing.lg + sheetBottomInset(context),
                  ),
                  children: [
                    Text('Quick log',
                        style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                    const SizedBox(height: AppSpacing.xs),
                    Text(widget.doctorName ?? 'New visit',
                        style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis),
                    const SizedBox(height: AppSpacing.lg),
                    const _SectionLabel('Purpose'),
                    Row(
                      children: [
                        for (final p in QuickLogPurpose.values) ...[
                          Expanded(child: _PurposeButton(
                            purpose: p,
                            selected: _purpose == p,
                            onTap: () {
                              AppHaptics.select();
                              setState(() => _purpose = p);
                            },
                          )),
                          if (p != QuickLogPurpose.emergency) const SizedBox(width: 8),
                        ],
                      ],
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    const _SectionLabel('Feedback'),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        for (var i = 1; i <= 5; i++)
                          IconButton(
                            onPressed: () {
                              AppHaptics.light();
                              setState(() => _feedback = i);
                            },
                            icon: Icon(
                              i <= _feedback ? Icons.star_rounded : Icons.star_border_rounded,
                              size: 36,
                              color: i <= _feedback ? AppColors.warning : AppColors.textMutedLight,
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: AppSpacing.md),
                    // Samples is a Pro feature: no section when the plan leaves it out.
                    if (_canSamples) const _SectionLabel('Samples'),
                    // Real products with real ids. Out-of-stock ones are shown
                    // but cannot be incremented, matching the sample step of
                    // the full logging screen — a rep should see that a product
                    // exists and is empty, rather than wonder where it went.
                    if (_canSamples) Consumer(
                      builder: (context, ref, _) {
                        final products = ref.watch(productsProvider('')).valueOrNull;
                        if (products == null) {
                          return const Padding(
                            padding: EdgeInsets.symmetric(vertical: AppSpacing.sm),
                            child: SkeletonCard(height: 40),
                          );
                        }
                        if (products.isEmpty) {
                          return Text(
                            'No products available to sample.',
                            style: AppTextStyles.bodySm.copyWith(
                              color: Theme.of(context).colorScheme.onSurfaceVariant,
                            ),
                          );
                        }
                        final visible = _showSamplePicker
                            ? products.take(12).toList()
                            : products.where((p) => (_samples[p.id] ?? 0) > 0).toList();
                        return Column(
                          children: [
                            if (visible.isEmpty)
                              Padding(
                                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                                child: Text(
                                  'No sample products selected.',
                                  style: AppTextStyles.bodySm.copyWith(
                                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                                  ),
                                ),
                              ),
                            for (final p in visible)
                              Padding(
                                padding: const EdgeInsets.only(bottom: 6),
                                child: _SampleRow(
                                  product: '${p.name} (${p.units.plural})',
                                  qty: _samples[p.id] ?? 0,
                                  outOfStock: p.stock <= 0,
                                  onDec: () => _incSample(p.id, -1),
                                  onInc: p.stock > 0 ? () => _incSample(p.id, 1) : null,
                                ),
                              ),
                            SizedBox(
                              width: double.infinity,
                              child: FilledButton.icon(
                                onPressed: () => setState(() => _showSamplePicker = !_showSamplePicker),
                                icon: Icon(_showSamplePicker ? Icons.done : Icons.add),
                                label: Text(_showSamplePicker ? 'Done selecting' : 'Add product'),
                              ),
                            ),
                          ],
                        );
                      },
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    const _SectionLabel('Note'),
                    TextField(
                      controller: _noteCtrl,
                      maxLines: 3,
                      decoration: const InputDecoration(
                        hintText: 'Quick note (optional)',
                        border: OutlineInputBorder(),
                        prefixIcon: Icon(Icons.mic_none),
                      ),
                    ),
                    const SizedBox(height: AppSpacing.xl),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        style: FilledButton.styleFrom(
                          backgroundColor: AppColors.brand500,
                          padding: const EdgeInsets.symmetric(vertical: 16),
                        ),
                        onPressed: _submitting ? null : _submit,
                        child: _submitting
                            ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                            : Text('Log visit', style: AppTextStyles.headingMd.copyWith(fontSize: 15)),
                      ),
                    ),
                    const SizedBox(height: AppSpacing.lg),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Text(text, style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700)),
      );
}

class _PurposeButton extends StatelessWidget {
  const _PurposeButton({required this.purpose, required this.selected, required this.onTap});
  final QuickLogPurpose purpose;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final color = selected ? AppColors.brand500 : Theme.of(context).dividerColor;
    final fg = selected ? Colors.white : Theme.of(context).textTheme.bodyMedium?.color;
    return InkWell(
      borderRadius: BorderRadius.circular(AppRadius.md),
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 14),
        decoration: BoxDecoration(
          color: selected ? AppColors.brand500 : Colors.transparent,
          border: Border.all(color: color),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: Column(
          children: [
            Icon(purpose.icon, color: fg),
            const SizedBox(height: 4),
            Text(purpose.label, style: AppTextStyles.labelMd.copyWith(color: fg, fontWeight: FontWeight.w600)),
          ],
        ),
      ),
    );
  }
}

class _SampleRow extends StatelessWidget {
  const _SampleRow({
    required this.product,
    required this.qty,
    required this.onDec,
    required this.onInc,
    this.outOfStock = false,
  });
  final String product;
  final int qty;
  final VoidCallback onDec;

  /// Null disables the control — an empty shelf, not a missing handler.
  final VoidCallback? onInc;
  final bool outOfStock;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Row(
        children: [
          Expanded(
            child: Row(
              children: [
                Flexible(
                  child: Text(
                    product,
                    style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                if (outOfStock) ...[
                  const SizedBox(width: AppSpacing.xs),
                  Text(
                    'Out of stock',
                    style: AppTextStyles.labelSm.copyWith(color: AppColors.danger),
                  ),
                ],
              ],
            ),
          ),
          IconButton(
            onPressed: qty > 0 ? onDec : null,
            icon: const Icon(Icons.remove_circle_outline),
            visualDensity: VisualDensity.compact,
          ),
          SizedBox(
            width: 26,
            child: Center(
              child: AnimatedCounter(
                value: qty,
                duration: const Duration(milliseconds: 200),
                style: AppTextStyles.headingMd.copyWith(fontSize: 15),
              ),
            ),
          ),
          IconButton(
            onPressed: onInc,
            icon: const Icon(Icons.add_circle_outline),
            visualDensity: VisualDensity.compact,
          ),
        ],
      ),
    );
  }
}
