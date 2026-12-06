import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/tokens.dart';
import '../../../shared/widgets/pr_button.dart';
import '../../../shared/widgets/skeleton.dart';
import '../../agent/agent_models.dart';
import '../model_manager/model_manager.dart';
import 'visit_prep_service.dart';

class VisitPrepCard extends ConsumerStatefulWidget {
  const VisitPrepCard({
    required this.doctorId,
    required this.input,
    super.key,
  });
  final String doctorId;
  final VisitPrepInput input;

  @override
  ConsumerState<VisitPrepCard> createState() => _VisitPrepCardState();
}

class _VisitPrepCardState extends ConsumerState<VisitPrepCard> {
  VisitPrep? _prep;
  bool _loading = false;
  bool _expanded = true;

  /// Why the last attempt produced nothing.
  ///
  /// The card previously reset to its call-to-action button on every failure,
  /// so a rep pressing it repeatedly got no signal that anything had happened.
  String? _failure;

  @override
  void initState() {
    super.initState();
    _loadCached();
  }

  Future<void> _loadCached() async {
    final cached = await ref.read(visitPrepServiceProvider).getCached(widget.doctorId);
    if (mounted) setState(() => _prep = cached);
  }

  Future<void> _generate({bool force = false}) async {
    // Awaited, not read optimistically: before the manager resolves,
    // `valueOrNull` is null and this reports no model on a device that has
    // one — so the feature refuses itself for the first second after launch.
    final hasModel = (await ref.read(modelManagerProvider.future)).hasAnyModel;
    if (!hasModel) return;
    setState(() { _loading = true; _failure = null; });
    try {
      final prep = await ref.read(visitPrepServiceProvider).generate(
            doctorId: widget.doctorId,
            input: widget.input,
            force: force,
          );
      if (!mounted) return;
      setState(() {
        _prep = prep;
        // A null prep is the model declining, not an empty doctor. Pressing
        // the button and watching it reset to the same button is the shape of
        // a broken feature even when nothing is broken.
        if (prep == null) {
          _failure = 'The AI could not prepare a brief for this visit. Try again.';
        }
      });
    } catch (error) {
      if (mounted) setState(() => _failure = agentErrorText(error));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Three states, not two. While the manager is still resolving there is
    // no answer yet, and rendering the "set up a model" prompt in that gap
    // flashes an instruction at a rep who already has one.
    final models = ref.watch(modelManagerProvider);
    final modelStateKnown = models.hasValue;
    final hasModel = models.valueOrNull?.hasAnyModel ?? false;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            AppColors.brand500.withValues(alpha: 0.07),
            AppColors.brand500.withValues(alpha: 0.02),
          ],
        ),
        borderRadius: BorderRadius.circular(AppRadius.lg),
        border: Border.all(color: AppColors.brand500.withValues(alpha: 0.25)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Icon(Icons.auto_awesome, color: AppColors.brand500, size: 18),
          const SizedBox(width: 8),
          Expanded(
            child: Text('AI visit brief',
                style: AppTextStyles.headingSm.copyWith(color: AppColors.brand500)),
          ),
          if (_prep != null)
            IconButton(
              tooltip: _expanded ? 'Collapse' : 'Expand',
              icon: Icon(_expanded ? Icons.expand_less : Icons.expand_more),
              onPressed: () => setState(() => _expanded = !_expanded),
            ),
        ]),
        if (!modelStateKnown)
          // Static, not a shimmer. This branch lasts as long as a secure-storage
          // read and then flips; a pulsing placeholder for that long is noise,
          // and an animation that never completes if the manager stalls keeps
          // the frame pipeline awake for nothing.
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('Checking for Avenza AI…',
                style: AppTextStyles.bodySm.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant)),
          )
        else if (!hasModel)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('Get Avenza AI (Profile › AI) to use visit prep.',
                style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          )
        else if (_loading)
          const Padding(
            padding: EdgeInsets.only(top: 12),
            child: Column(children: [SkeletonBox(height: 14), SizedBox(height: 8), SkeletonBox(height: 14), SizedBox(height: 8), SkeletonBox(height: 14)]),
          )
        else if (_prep == null) ...[
          if (_failure != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(_failure!,
                  style: AppTextStyles.bodySm.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant)),
            ),
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: PrButton(
              'Prep me for this visit',
              icon: const Icon(Icons.bolt, size: 18, color: Colors.white),
              onPressed: () => _generate(),
            ),
          ),
        ]
        else if (_expanded)
          _body(_prep!),
        if (_prep != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(children: [
              Text('Generated ${DateFormat('h:mm a').format(_prep!.generatedAt)} · AI',
                  style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              const Spacer(),
              TextButton.icon(
                onPressed: _loading ? null : () => _generate(force: true),
                icon: const Icon(Icons.refresh, size: 16),
                label: const Text('Regenerate'),
              ),
            ]),
          ),
      ]),
    );
  }

  Widget _body(VisitPrep p) {
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (p.greeting.isNotEmpty)
          Text(p.greeting, style: AppTextStyles.bodyMd.copyWith(fontStyle: FontStyle.italic, color: AppColors.brand500)),
        if (p.focusProducts.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.md),
          const Text('Focus products', style: AppTextStyles.overline),
          const SizedBox(height: 4),
          Wrap(spacing: 6, runSpacing: 6, children: p.focusProducts.map((f) => Chip(label: Text(f))).toList()),
        ],
        if (p.talkingPoints.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.md),
          const Text('Talking points', style: AppTextStyles.overline),
          const SizedBox(height: 4),
          for (var i = 0; i < p.talkingPoints.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${i + 1}. ', style: AppTextStyles.headingSm),
                Expanded(child: Text(p.talkingPoints[i], style: AppTextStyles.bodyMd)),
              ]),
            ),
        ],
        if (p.competitorAngle != null && p.competitorAngle!.isNotEmpty)
          _Pill(color: AppColors.warning, icon: Icons.compare_arrows, text: p.competitorAngle!),
        if (p.sampleSuggestion != null && p.sampleSuggestion!.isNotEmpty)
          _Pill(color: AppColors.info, icon: Icons.medication, text: p.sampleSuggestion!),
        for (final flag in p.warningFlags)
          _Pill(color: AppColors.danger, icon: Icons.warning_amber, text: flag),
        if (p.previousCommitments.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.md),
          const Text('Previous commitments', style: AppTextStyles.overline),
          for (final c in p.previousCommitments)
            CheckboxListTile(
              dense: true,
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              value: false,
              onChanged: (_) {},
              title: Text(c),
            ),
        ],
      ]),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill({required this.color, required this.icon, required this.text});
  final Color color;
  final IconData icon;
  final String text;
  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(top: 6),
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(AppRadius.sm)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, size: 16, color: color),
        const SizedBox(width: 6),
        Expanded(child: Text(text, style: AppTextStyles.bodySm.copyWith(color: color))),
      ]),
    );
  }
}
