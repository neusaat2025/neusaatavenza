import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/router/app_router.dart';
import '../../core/rbac/permissions.dart';

import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/premium_surface.dart';
import 'ai_messages.dart';
import 'model_manager/model_manager.dart';

class AiHubScreen extends ConsumerWidget {
  const AiHubScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (ref.watch(permissionsProvider).valueOrNull?.canAi() != true) {
      return const Scaffold(body: SizedBox.shrink());
    }
    final manager = ref.watch(modelManagerProvider);
    return Scaffold(
      body: AdaptivePage(
        scrollable: true,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const PageHeader(
              eyebrow: 'Avenza AI',
              title: 'Your assistant',
              subtitle: 'Notes, meetings and your daily brief — prepared privately on your phone.',
            ),
            const SizedBox(height: AppSpacing.xl),
            ResponsiveGrid(
              minItemWidth: 260,
              maxColumns: 4,
              children: [
                PremiumActionTile(
                  icon: Icons.mic_none_rounded,
                  title: 'Voice note',
                  subtitle: 'Capture a private field note',
                  onTap: () => context.push('/ai/voice-note'),
                ),
                PremiumActionTile(
                  icon: Icons.graphic_eq_rounded,
                  title: 'Record meeting',
                  subtitle: 'Record and review a conversation',
                  tone: PremiumSurfaceTone.sales,
                  onTap: () => context.push('/ai/meetings/new'),
                ),
                PremiumActionTile(
                  icon: Icons.wb_sunny_outlined,
                  title: 'Daily brief',
                  subtitle: 'Review today\'s priorities',
                  tone: PremiumSurfaceTone.warning,
                  // Was `go('/dashboard')`: the tile promised today's
                  // priorities and delivered a rep to the dashboard to find a
                  // card themselves.
                  onTap: () => context.push(AppRoutes.aiDailyBrief),
                ),
                PremiumActionTile(
                  icon: Icons.history_rounded,
                  title: 'Past meetings',
                  subtitle: 'Open your saved meetings',
                  tone: PremiumSurfaceTone.success,
                  onTap: () => context.push('/ai/meetings'),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.xl),
            manager.when(
              loading: () => const PremiumPanel(child: LinearProgressIndicator()),
              error: (error, _) => PremiumPanel(
                tone: PremiumSurfaceTone.danger,
                emphasized: true,
                child: Text(friendlyAiError(error)),
              ),
              data: (state) {
                final active = state.activeModel;
                return PremiumPanel(
                  tone: PremiumSurfaceTone.brand,
                  emphasized: true,
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      final compact = constraints.maxWidth < 620;
                      final identity = Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: 46,
                            height: 46,
                            decoration: BoxDecoration(
                              color: AppColors.brand500.withValues(alpha: 0.12),
                              borderRadius: BorderRadius.circular(AppRadius.md),
                            ),
                            child: const Icon(Icons.auto_awesome_rounded, color: AppColors.brand500),
                          ),
                          const SizedBox(width: AppSpacing.md),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                const Text('Avenza AI', style: AppTextStyles.headingMd),
                                const SizedBox(height: 2),
                                Text(
                                  active == null ? 'Not downloaded yet' : '${active.name} · Ready to use',
                                  style: AppTextStyles.bodyMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                                ),
                              ],
                            ),
                          ),
                        ],
                      );
                      final actions = Wrap(
                        spacing: AppSpacing.sm,
                        runSpacing: AppSpacing.sm,
                        children: [
                          OutlinedButton.icon(
                            onPressed: () => context.push('/ai/setup'),
                            icon: const Icon(Icons.tune_rounded),
                            label: Text(active == null ? 'Get Avenza AI' : 'Change pack'),
                          ),
                        ],
                      );
                      if (compact) {
                        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [identity, const SizedBox(height: AppSpacing.lg), actions]);
                      }
                      return Row(children: [Expanded(child: identity), const SizedBox(width: AppSpacing.xl), actions]);
                    },
                  ),
                );
              },
            ),
            const SizedBox(height: AppSpacing.xxxl),
          ],
        ),
      ),
    );
  }
}
