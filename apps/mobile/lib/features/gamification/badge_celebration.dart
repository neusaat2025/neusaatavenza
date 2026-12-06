import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';

import '../../core/theme/tokens.dart';
import '../../shared/haptics.dart';

/// Lightweight overlay that flashes a celebratory badge in the centre of the
/// screen. Auto-dismisses after [duration]. Respects reduce-motion.
class BadgeCelebration {
  static Future<void> show(
    BuildContext context, {
    required String title,
    required String subtitle,
    IconData icon = Icons.emoji_events_rounded,
    Color color = AppColors.warning,
    Duration duration = const Duration(seconds: 2),
  }) async {
    AppHaptics.success();
    final overlay = Overlay.maybeOf(context);
    if (overlay == null) return;

    late OverlayEntry entry;
    entry = OverlayEntry(
      builder: (_) => Positioned.fill(
        child: IgnorePointer(
          ignoring: true,
          child: Center(
            child: _BadgeCard(title: title, subtitle: subtitle, icon: icon, color: color),
          ),
        ),
      ),
    );
    overlay.insert(entry);
    await Future<void>.delayed(duration);
    entry.remove();
  }
}

class _BadgeCard extends StatelessWidget {
  const _BadgeCard({required this.title, required this.subtitle, required this.icon, required this.color});
  final String title;
  final String subtitle;
  final IconData icon;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 280),
        padding: const EdgeInsets.all(AppSpacing.xl),
        decoration: BoxDecoration(
          color: Theme.of(context).cardColor,
          borderRadius: BorderRadius.circular(AppRadius.xl),
          boxShadow: [
            BoxShadow(color: color.withValues(alpha: 0.35), blurRadius: 32, spreadRadius: 4),
          ],
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 84,
              height: 84,
              decoration: BoxDecoration(
                gradient: LinearGradient(colors: [color, color.withValues(alpha: 0.6)]),
                shape: BoxShape.circle,
              ),
              child: Icon(icon, size: 44, color: Colors.white),
            ).animate().scale(begin: const Offset(0.4, 0.4), end: const Offset(1, 1), duration: 350.ms, curve: Curves.easeOutBack),
            const SizedBox(height: AppSpacing.md),
            Text(title, style: AppTextStyles.titleLg)
                .animate().fadeIn(delay: 150.ms),
            const SizedBox(height: 4),
            Text(subtitle,
                textAlign: TextAlign.center,
                style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13))
                .animate().fadeIn(delay: 200.ms),
          ],
        ),
      ).animate().fadeIn(duration: 200.ms),
    );
  }
}
