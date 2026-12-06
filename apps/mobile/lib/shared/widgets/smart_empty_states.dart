import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';
import 'empty_state.dart';

/// Pre-built smart empty states. Each one turns a dead-end into an opportunity
/// by suggesting the next action the user can take.
class SmartEmptyStates {
  SmartEmptyStates._();

  static Widget visitsToday({int planned = 0, VoidCallback? onStartFirst}) {
    return EmptyStateView(
      icon: Icons.event_available_outlined,
      title: 'No visits logged yet today',
      description: planned > 0
          ? 'Your plan has $planned visit${planned == 1 ? '' : 's'} scheduled.'
          : 'Tap the + button to log your first visit of the day.',
      action: planned > 0 && onStartFirst != null
          ? FilledButton.icon(
              onPressed: onStartFirst,
              icon: const Icon(Icons.play_arrow_rounded),
              label: const Text('Start first visit'),
            )
          : null,
    );
  }

  static Widget doctorsSearch({required String query, VoidCallback? onAddNew}) {
    return EmptyStateView(
      icon: Icons.person_search_outlined,
      title: 'No doctors match "$query"',
      description: 'Try a different name, or add this doctor to your contacts.',
      action: onAddNew != null
          ? OutlinedButton.icon(
              onPressed: onAddNew,
              icon: const Icon(Icons.person_add_alt_1_outlined),
              label: Text('Add "$query"'),
            )
          : null,
    );
  }

  static Widget dcrApprovalAllClear() {
    return const _AllCaughtUp();
  }

  static Widget leaderboardEmpty({Widget? selfStats}) {
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        const EmptyStateView(
          icon: Icons.emoji_events_outlined,
          title: 'Rankings update daily',
          description: 'Check back after midnight to see your team standings.',
        ),
        if (selfStats != null) ...[
          const SizedBox(height: AppSpacing.lg),
          selfStats,
        ],
      ],
    );
  }
}

class _AllCaughtUp extends StatelessWidget {
  const _AllCaughtUp();

  @override
  Widget build(BuildContext context) {
    return const Stack(
      alignment: Alignment.center,
      children: [
        _ConfettiBackground(),
        Padding(
          padding: EdgeInsets.all(AppSpacing.xl),
          child: EmptyStateView(
            icon: Icons.celebration_outlined,
            title: 'All caught up!',
            description: 'No pending DCRs to approve. Great work staying on top of it.',
          ),
        ),
      ],
    );
  }
}

class _ConfettiBackground extends StatelessWidget {
  const _ConfettiBackground();

  @override
  Widget build(BuildContext context) {
    // Lightweight confetti effect — random colored dots positioned around.
    final colors = [
      AppColors.brand500,
      AppColors.success,
      AppColors.warning,
      AppColors.info,
    ];
    return IgnorePointer(
      child: SizedBox.expand(
        child: Stack(
          children: List.generate(20, (i) {
            final dx = ((i * 37) % 100) / 100.0;
            final dy = ((i * 53) % 100) / 100.0;
            return Positioned(
              left: dx * MediaQuery.of(context).size.width,
              top: dy * 300,
              child: Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  color: colors[i % colors.length].withValues(alpha: 0.5),
                  shape: BoxShape.circle,
                ),
              ),
            );
          }),
        ),
      ),
    );
  }
}
