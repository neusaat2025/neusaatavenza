import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/theme/tokens.dart';
import '../../features/ai/ai_provider.dart';
import '../../features/ai/model_manager/model_manager.dart';

/// Small AI status chip mirroring `SyncStatusBadge` — shown in the AppShell
/// overlay (right of the sync badge). Tapping opens AI settings / setup.
class AiStatusChip extends ConsumerWidget {
  const AiStatusChip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final asyncMgr = ref.watch(modelManagerProvider);
    final thinking = ref.watch(aiIsThinkingProvider);

    return asyncMgr.when(
      loading: () => _Pill(
          color: Theme.of(context).colorScheme.onSurfaceVariant,
          icon: Icons.hourglass_top,
          label: 'AI…'),
      error: (_, __) => const _Pill(color: AppColors.danger, icon: Icons.error_outline, label: 'AI'),
      data: (s) {
        final downloading = s.downloadProgress.entries
            .where((e) => (s.downloadStatus[e.key] == DownloadStatus.downloading))
            .toList();
        if (downloading.isNotEmpty) {
          final pct = (downloading.first.value * 100).toStringAsFixed(0);
          return _Pill(
            color: AppColors.brand500,
            icon: Icons.download,
            label: 'AI $pct%',
            onTap: () => context.push('/ai/setup'),
          );
        }
        if (!s.hasAnyModel) {
          return _Pill(
            color: AppColors.danger,
            icon: Icons.cloud_off,
            label: 'AI off',
            onTap: () => context.push('/ai/setup'),
          );
        }
        if (thinking) {
          return _Pill(
            color: AppColors.warning,
            icon: Icons.auto_awesome,
            label: 'Thinking…',
            spin: true,
            onTap: () => context.push('/ai-hub'),
          );
        }
        return _Pill(
          color: AppColors.success,
          icon: Icons.bolt,
          label: 'AI ready',
          onTap: () => context.push('/ai-hub'),
        );
      },
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill({
    required this.color,
    required this.icon,
    required this.label,
    this.onTap,
    this.spin = false,
  });
  final Color color;
  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  final bool spin;

  @override
  Widget build(BuildContext context) {
    final icn = Icon(icon, size: 14, color: color);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(99),
          border: Border.all(color: color.withValues(alpha: 0.35)),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          spin ? icn.animate(onPlay: (c) => c.repeat()).rotate(duration: 1400.ms) : icn,
          const SizedBox(width: 6),
          Text(label, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: color)),
        ]),
      ),
    );
  }
}
