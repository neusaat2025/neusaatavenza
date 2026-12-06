import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

enum PrBadgeTone { success, warning, danger, info, neutral, brand, sales }

/// Semantic pill badge — replaces ad-hoc status containers throughout the app.
class PrBadge extends StatelessWidget {
  const PrBadge(this.label, {this.tone = PrBadgeTone.neutral, super.key});

  final String label;
  final PrBadgeTone tone;

  @override
  Widget build(BuildContext context) {
    final (bg, fg) = _colors(tone);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [bg, Color.alphaBlend(fg.withValues(alpha: 0.16), bg)],
        ),
        borderRadius: BorderRadius.circular(AppRadius.full),
      ),
      child: Text(label, style: AppTextStyles.labelSm.copyWith(color: fg, fontWeight: FontWeight.w600)),
    );
  }

  static (Color bg, Color fg) _colors(PrBadgeTone t) => switch (t) {
        PrBadgeTone.success => (AppColors.successLight, AppColors.success),
        PrBadgeTone.warning => (AppColors.warningLight, AppColors.warning),
        PrBadgeTone.danger  => (AppColors.dangerLight,  AppColors.danger),
        PrBadgeTone.info    => (AppColors.infoLight,    AppColors.info),
        PrBadgeTone.brand   => (AppColors.brand50,      AppColors.brand600),
        PrBadgeTone.sales    => (AppColors.sales50,       AppColors.sales600),
        PrBadgeTone.neutral => (const Color(0xFFF1F3F5), const Color(0xFF6B7280)),
      };
}
