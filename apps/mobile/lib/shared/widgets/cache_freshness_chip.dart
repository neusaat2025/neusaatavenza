import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';

/// Small "Synced X min ago" chip shown below screen titles to indicate
/// cache freshness. Turns amber when the data is stale (> [staleAfter]).
class CacheFreshnessChip extends StatelessWidget {
  const CacheFreshnessChip({
    required this.lastSyncedAt,
    this.onRefresh,
    this.staleAfter = const Duration(hours: 4),
    super.key,
  });

  final DateTime? lastSyncedAt;
  final VoidCallback? onRefresh;
  final Duration staleAfter;

  String _format(Duration d) {
    if (d.inMinutes < 1) return 'just now';
    if (d.inMinutes < 60) return '${d.inMinutes} min ago';
    if (d.inHours < 24) return '${d.inHours} h ago';
    return '${d.inDays} d ago';
  }

  @override
  Widget build(BuildContext context) {
    if (lastSyncedAt == null) return const SizedBox.shrink();
    final age = DateTime.now().difference(lastSyncedAt!);
    final stale = age > staleAfter;
    final color = stale ? AppColors.warning : AppColors.textMutedLight;
    final bg = stale ? AppColors.warning.withValues(alpha: 0.12) : Colors.transparent;

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
      child: InkWell(
        onTap: onRefresh,
        borderRadius: BorderRadius.circular(AppRadius.sm),
        child: Container(
          padding: const EdgeInsets.symmetric(
            horizontal: AppSpacing.sm,
            vertical: 4,
          ),
          decoration: BoxDecoration(
            color: bg,
            borderRadius: BorderRadius.circular(AppRadius.sm),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                stale ? Icons.warning_amber_rounded : Icons.check_circle_outline,
                size: 12,
                color: color,
              ),
              const SizedBox(width: 4),
              Text(
                stale
                    ? 'Data may be outdated · Refresh'
                    : 'Synced ${_format(age)}',
                style: TextStyle(fontSize: 11, color: color, fontWeight: FontWeight.w500),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
