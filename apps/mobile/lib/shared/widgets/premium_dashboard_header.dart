import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';

import '../../core/theme/tokens.dart';

class DashboardHeaderAction {
  const DashboardHeaderAction({required this.label, required this.icon, required this.onPressed, this.primary = false});
  final String label;
  final IconData icon;
  final VoidCallback onPressed;
  final bool primary;
}

class PremiumDashboardHeader extends StatelessWidget {
  const PremiumDashboardHeader({
    required this.eyebrow,
    required this.title,
    required this.subtitle,
    required this.icon,
    this.actions = const [],
    super.key,
  });

  final String eyebrow;
  final String title;
  final String subtitle;
  final IconData icon;
  final List<DashboardHeaderAction> actions;

  @override
  Widget build(BuildContext context) {
    final reduced = AppMotion.reduced(context);
    // LayoutBuilder wraps the container so padding and the icon can shrink with
    // the width too, not just the row/column arrangement. At 360dp the old
    // fixed 20px padding + 48px icon left the title ~148dp, and 30px Poppins
    // then broke inside a word ("per / formance").
    final header = LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 720;
        final tight = constraints.maxWidth < 480;
        final iconSize = tight ? 40.0 : 48.0;
        final titleStyle = tight ? AppTextStyles.displayMd : AppTextStyles.displayLg;

        final identity = Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: iconSize,
              height: iconSize,
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(AppRadius.md),
                border: Border.all(color: Colors.white.withValues(alpha: 0.18)),
              ),
              child: Icon(icon, color: Colors.white, size: tight ? 21 : 25),
            ),
            SizedBox(width: tight ? AppSpacing.md : AppSpacing.lg),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(eyebrow.toUpperCase(), style: AppTextStyles.overline.copyWith(color: Colors.white.withValues(alpha: 0.76))),
                  const SizedBox(height: AppSpacing.xs),
                  Text(title, style: titleStyle.copyWith(color: Colors.white)),
                  const SizedBox(height: AppSpacing.xs),
                  Text(subtitle, style: AppTextStyles.bodyMd.copyWith(color: Colors.white.withValues(alpha: 0.84))),
                ],
              ),
            ),
          ],
        );
        final actionBar = Wrap(
          spacing: AppSpacing.sm,
          runSpacing: AppSpacing.sm,
          children: [
            for (final action in actions)
              action.primary
                  ? FilledButton.icon(
                      onPressed: action.onPressed,
                      style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: AppColors.brand700),
                      icon: Icon(action.icon),
                      label: Text(action.label),
                    )
                  : OutlinedButton.icon(
                      onPressed: action.onPressed,
                      style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: BorderSide(color: Colors.white.withValues(alpha: 0.5))),
                      icon: Icon(action.icon),
                      label: Text(action.label),
                    ),
          ],
        );
        final Widget content = compact || actions.isEmpty
            ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [identity, if (actions.isNotEmpty) ...[const SizedBox(height: AppSpacing.lg), actionBar]])
            : Row(children: [Expanded(child: identity), const SizedBox(width: AppSpacing.xl), actionBar]);

        return Container(
          padding: EdgeInsets.all(tight ? AppSpacing.lg : AppSpacing.xl),
          decoration: BoxDecoration(
            gradient: AppGradients.medical,
            borderRadius: BorderRadius.circular(AppRadius.xl),
            boxShadow: AppElevation.level2(Brightness.light),
          ),
          child: content,
        );
      },
    );
    return reduced ? header : header.animate().fadeIn(duration: AppMotion.normal).slideY(begin: -0.025, curve: AppMotion.emphasized);
  }
}
