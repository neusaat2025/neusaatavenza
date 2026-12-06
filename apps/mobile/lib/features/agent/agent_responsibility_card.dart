import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/tokens.dart';
import '../../shared/widgets/premium_surface.dart';
import 'agent_models.dart';
import 'local_role_agent.dart';

class AgentResponsibilityCard extends ConsumerWidget {
  const AgentResponsibilityCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final responsibilities = ref.watch(agentResponsibilitiesProvider);
    return PremiumPanel(
      padding: EdgeInsets.zero,
      tone: PremiumSurfaceTone.brand,
      emphasized: true,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ListTile(
            leading: Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                color: AppColors.brand500.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(AppRadius.md),
              ),
              child: const Icon(Icons.assistant_outlined, color: AppColors.brand500),
            ),
            title: const Text('My Agent', style: AppTextStyles.headingSm),
            subtitle: const Text('Private priorities prepared on this device'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.go('/agent'),
          ),
          const Divider(height: 1),
          responsibilities.when(
            loading: () => const Padding(
              padding: EdgeInsets.all(AppSpacing.lg),
              child: LinearProgressIndicator(),
            ),
            error: (_, __) => const Padding(
              padding: EdgeInsets.all(AppSpacing.lg),
              child: Text('Local priorities are temporarily unavailable.'),
            ),
            data: (items) {
              final visible = items.take(3).toList();
              if (visible.isEmpty) {
                return const Padding(
                  padding: EdgeInsets.all(AppSpacing.lg),
                  child: Text('No authorized responsibilities require attention.'),
                );
              }
              return Padding(
                padding: const EdgeInsets.fromLTRB(AppSpacing.md, AppSpacing.sm, AppSpacing.md, AppSpacing.md),
                child: Column(
                  children: [
                    for (final item in visible)
                      InkWell(
                        borderRadius: BorderRadius.circular(AppRadius.sm),
                        onTap: item.route == null ? null : () => context.go(item.route!),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 10),
                          child: Row(
                            children: [
                              Icon(Icons.circle, size: 9, color: _priorityColor(item.priority)),
                              const SizedBox(width: AppSpacing.sm),
                              Expanded(
                                child: Text(
                                  item.title,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTextStyles.headingSm,
                                ),
                              ),
                              if (item.route != null) const Icon(Icons.arrow_forward, size: 18),
                            ],
                          ),
                        ),
                      ),
                  ],
                ),
              );
            },
          ),
        ],
      ),
    );
  }

  static Color _priorityColor(AgentPriority priority) => switch (priority) {
        AgentPriority.urgent => AppColors.danger,
        AgentPriority.high => AppColors.warning,
        AgentPriority.normal => AppColors.brand500,
        AgentPriority.low => AppColors.textSecondaryLight,
      };
}
