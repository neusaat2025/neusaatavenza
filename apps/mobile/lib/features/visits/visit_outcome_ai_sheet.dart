import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_ai_callout.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../ai/llama_client.dart';
import '../ai/model_manager/model_manager.dart';

class VisitOutcomeAiSheet extends ConsumerStatefulWidget {
  const VisitOutcomeAiSheet({
    required this.outcome,
    required this.doctorName,
    required this.notes,
    super.key,
  });

  final String outcome;
  final String doctorName;
  final String notes;

  @override
  ConsumerState<VisitOutcomeAiSheet> createState() => _VisitOutcomeAiSheetState();
}

class _VisitOutcomeAiSheetState extends ConsumerState<VisitOutcomeAiSheet> {
  String? _nextAction;

  /// Whether the on-device model actually produced this recommendation.
  ///
  /// It often does not — the phone may have no model, be too hot to run one, or
  /// return nothing usable — and the sheet then falls back to a rule written
  /// here. That fallback is fine; presenting it under an AI heading is not. A
  /// rep cannot tell the two apart, and the one they cannot tell apart is the
  /// one they over-trust.
  bool _fromModel = false;
  String _urgency = 'medium';
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _runInsight();
  }

  Future<void> _runInsight() async {
    final llama = await ref.read(modelManagerProvider.notifier).ensureModelLoaded();
    if (llama != null) {
      try {
        final json = await requestJson(
          llama,
          system:
              'You are a pharma rep field assistant. Analyze a doctor visit outcome and return ONLY valid JSON: '
              '{"sentiment":string,"nextAction":string,"urgency":"high"|"medium"|"low"}',
          user: 'Outcome: ${widget.outcome}. Doctor: ${widget.doctorName}. '
              'Notes: "${widget.notes.isEmpty ? 'No notes.' : widget.notes}". '
              'What should the rep do next?',
          maxTokens: 160,
        );
        if (mounted && json != null) {
          setState(() {
            final suggested = json['nextAction']?.toString();
            _fromModel  = suggested != null && suggested.trim().isNotEmpty;
            _nextAction = _fromModel ? suggested : _fallbackAction();
            _urgency    = json['urgency']?.toString() ?? 'medium';
            _loading    = false;
          });
          return;
        }
      } catch (_) {}
    }
    if (mounted) {
      setState(() {
        _nextAction = _fallbackAction();
        _urgency    = switch (widget.outcome) { 'negative' => 'high', 'very_positive' => 'low', _ => 'medium' };
        _loading    = false;
      });
    }
  }

  String _fallbackAction() => switch (widget.outcome) {
        'positive' || 'very_positive' =>
          'Schedule a follow-up visit in 2 weeks to reinforce prescription intent.',
        'negative' =>
          'Escalate to your manager and plan a recovery visit with product samples.',
        _ =>
          'Log a follow-up visit in the day planner for next week.',
      };

  PrBadgeTone _urgencyTone() => switch (_urgency) {
        'high'   => PrBadgeTone.danger,
        'low'    => PrBadgeTone.success,
        _        => PrBadgeTone.warning,
      };

  Color _urgencyColor() => switch (_urgency) {
        'high' => AppColors.danger,
        'low'  => AppColors.success,
        _      => AppColors.warning,
      };

  String _urgencyLabel() => switch (_urgency) {
        'high' => 'HIGH PRIORITY',
        'low'  => 'LOW PRIORITY',
        _      => 'MEDIUM PRIORITY',
      };

  @override
  Widget build(BuildContext context) {
    final bottomInset = sheetBottomInset(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(24, 16, 24, 24 + bottomInset),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Handle
          Center(
            child: Container(
              width: 40, height: 4,
              margin: const EdgeInsets.only(bottom: 16),
              decoration: BoxDecoration(
                color: Theme.of(context).dividerColor,
                borderRadius: BorderRadius.circular(AppRadius.full),
              ),
            ),
          ),
          // Header
          Row(
            children: [
              Container(
                width: 36, height: 36,
                decoration: BoxDecoration(
                  gradient: AppGradients.hero,
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: const Icon(Icons.auto_awesome, color: Colors.white, size: 18),
              ),
              const SizedBox(width: AppSpacing.md),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('AI Visit Insight', style: AppTextStyles.headingMd),
                  Text('Dr. ${widget.doctorName}',
                      style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                ],
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.xl),
          if (_loading) ...[
            const Center(child: CircularProgressIndicator()),
            const SizedBox(height: AppSpacing.md),
            Text('Analyzing visit outcome…',
                style: AppTextStyles.bodyMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                textAlign: TextAlign.center),
          ] else ...[
            // Urgency badge
            Row(
              children: [
                PrBadge(_urgencyLabel(), tone: _urgencyTone()),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            // Recommendation card
            PrAiCallout(
              // The heading is the honesty. A rule based on the outcome you
              // just picked is useful and worth showing; calling it a
              // recommendation from the AI when no model ran is not.
              eyebrow: _fromModel ? 'RECOMMENDED NEXT STEP' : 'SUGGESTED NEXT STEP',
              accent: _urgencyColor(),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(_nextAction!, style: AppTextStyles.bodyMd),
                  if (!_fromModel) ...[
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      'Based on the outcome you selected. Avenza AI did not answer.',
                      style: AppTextStyles.labelSm.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.xl),
            // Actions
            Row(
              children: [
                Expanded(
                  child: PrButton(
                    'Set Reminder',
                    variant: PrButtonVariant.secondary,
                    icon: const Icon(Icons.calendar_today_outlined, size: 16),
                    onPressed: () {
                      context.pop(); // dismiss sheet
                      context.push('/planner');
                    },
                  ),
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: PrButton('Done', onPressed: () => context.pop()),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
