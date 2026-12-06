import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';
import '../haptics.dart';

/// One selectable filter option.
class PrFilterOption<T> {
  const PrFilterOption({required this.value, required this.label, this.icon, this.count});

  /// `null` conventionally means "All".
  final T? value;
  final String label;
  final IconData? icon;

  /// Optional result count shown as a trailing pill.
  final int? count;
}

/// Horizontal row of animated single-select filter chips.
///
/// Replaces the `PopupMenuButton` tier filters, where the active filter was
/// invisible until opened — a real problem on a list screen where reps need to
/// see at a glance whether they're looking at everything or a subset.
class PrFilterChips<T> extends StatelessWidget {
  const PrFilterChips({
    required this.options,
    required this.selected,
    required this.onSelected,
    this.tone,
    this.scrollable = true,
    super.key,
  });

  final List<PrFilterOption<T>> options;
  final T? selected;
  final ValueChanged<T?> onSelected;

  /// Accent for the selected state. Defaults to the brand colour.
  final Color? tone;

  final bool scrollable;

  @override
  Widget build(BuildContext context) {
    final accent = tone ?? AppColors.brand500;
    final chips = [
      for (final option in options)
        Padding(
          padding: const EdgeInsets.only(right: AppSpacing.sm),
          child: _Chip<T>(
            option: option,
            selected: option.value == selected,
            accent: accent,
            onTap: () {
              AppHaptics.select();
              onSelected(option.value);
            },
          ),
        ),
    ];

    if (!scrollable) {
      return Wrap(spacing: 0, runSpacing: AppSpacing.sm, children: chips);
    }
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(mainAxisSize: MainAxisSize.min, children: chips),
    );
  }
}

class _Chip<T> extends StatelessWidget {
  const _Chip({
    required this.option,
    required this.selected,
    required this.accent,
    required this.onTap,
  });

  final PrFilterOption<T> option;
  final bool selected;
  final Color accent;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isLight = theme.brightness == Brightness.light;
    final fg = selected ? (isLight ? accent : Colors.white) : theme.colorScheme.onSurfaceVariant;
    final selectedBg = isLight
        ? LinearGradient(colors: [accent.withValues(alpha: 0.18), accent.withValues(alpha: 0.08)])
        : LinearGradient(colors: [accent, accent.withValues(alpha: 0.82)]);
    final restBg = LinearGradient(
      colors: [theme.colorScheme.surfaceContainerHigh, theme.colorScheme.surfaceContainerHighest],
    );

    return Semantics(
      button: true,
      selected: selected,
      label: option.label,
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(AppRadius.full),
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadius.full),
          onTap: onTap,
          child: AnimatedContainer(
            duration: AppMotion.fast,
            curve: AppMotion.curveInOut,
            // 44px min touch target.
            constraints: const BoxConstraints(minHeight: 44),
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
            decoration: BoxDecoration(
              gradient: selected ? selectedBg : restBg,
              borderRadius: BorderRadius.circular(AppRadius.full),
              boxShadow: selected ? AppElevation.level1(theme.brightness) : null,
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (option.icon != null) ...[
                  Icon(option.icon, size: 16, color: fg),
                  const SizedBox(width: AppSpacing.sm),
                ],
                AnimatedDefaultTextStyle(
                  duration: AppMotion.fast,
                  style: AppTextStyles.headingSm.copyWith(
                    color: fg,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                  ),
                  child: Text(option.label),
                ),
                if (option.count != null) ...[
                  const SizedBox(width: AppSpacing.sm),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: 1),
                    decoration: BoxDecoration(
                      color: selected ? accent.withValues(alpha: 0.18) : theme.colorScheme.surfaceContainerHigh,
                      borderRadius: BorderRadius.circular(AppRadius.full),
                    ),
                    child: Text(
                      '${option.count}',
                      style: AppTextStyles.labelSm.copyWith(color: fg, fontWeight: FontWeight.w700),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
