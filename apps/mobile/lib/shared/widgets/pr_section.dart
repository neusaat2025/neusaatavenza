import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// A quiet uppercase grouping label with its content beneath.
///
/// Use this to divide a list into named groups. For a heading the eye should
/// land on, use `SectionHeader`, which renders a full-size title.
class PrSection extends StatelessWidget {
  const PrSection({
    required this.title,
    required this.children,
    this.action,
    this.padding = const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
    super.key,
  });

  final String title;
  final List<Widget> children;
  final Widget? action;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: padding,
          child: Row(
            children: [
              Expanded(
                child: Text(
                  title.toUpperCase(),
                  style: AppTextStyles.overline.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                ),
              ),
              if (action != null) action!,
            ],
          ),
        ),
        ...children,
      ],
    );
  }
}
