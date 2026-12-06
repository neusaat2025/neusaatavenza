import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// Enhanced list tile with a leading icon inside a rounded coloured container.
class PrListTile extends StatelessWidget {
  const PrListTile({
    required this.title,
    required this.leading,
    this.subtitle,
    this.trailing,
    this.leadingColor,
    this.onTap,
    super.key,
  });

  final String title;
  final IconData leading;
  final String? subtitle;
  final Widget? trailing;
  final Color? leadingColor;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final color = leadingColor ?? AppColors.brand500;
    return ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.xs),
      onTap: onTap,
      leading: Container(
        width: 40,
        height: 40,
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: Icon(leading, color: color, size: 20),
      ),
      title: Text(title, style: AppTextStyles.headingSm, maxLines: 1, overflow: TextOverflow.ellipsis),
      subtitle: subtitle != null
          ? Text(subtitle!,
              style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
              maxLines: 2,
              overflow: TextOverflow.ellipsis)
          : null,
      trailing: trailing,
    );
  }
}
