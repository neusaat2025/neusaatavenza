import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';
import '../haptics.dart';

/// One action offered on a record.
class RecordAction {
  const RecordAction({
    required this.icon,
    required this.label,
    required this.onTap,
    this.description,
    this.destructive = false,
  });

  final IconData icon;
  final String label;

  /// Optional second line — use it to disambiguate similar actions, e.g.
  /// "today" vs "a future date" on Log visit / Plan visit.
  final String? description;
  final VoidCallback onTap;
  final bool destructive;
}

/// Bottom sheet listing what you can do with a record.
///
/// Replaces the `MasterDetail` split pane. That widget put a list on the left
/// and a detail pane on the right above 720px, so the same screen behaved
/// differently depending on how the device was held — and it was the source of
/// the tablet-portrait crash. A single column plus this sheet is identical at
/// every width.
///
/// Draggable so it can be flicked down to dismiss, and capped at 90% height so
/// the list underneath stays visible as context.
class RecordActionSheet extends StatelessWidget {
  const RecordActionSheet({
    required this.title,
    required this.actions,
    this.subtitle,
    this.badge,
    this.leading,
    super.key,
  });

  final String title;
  final String? subtitle;

  /// Short status/tier chip shown against the title.
  final Widget? badge;
  final Widget? leading;
  final List<RecordAction> actions;

  static Future<void> show(
    BuildContext context, {
    required String title,
    required List<RecordAction> actions,
    String? subtitle,
    Widget? badge,
    Widget? leading,
  }) {
    AppHaptics.light();
    return showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      // Transparent so the sheet's own rounded surface is what the user sees
      // while dragging it down.
      backgroundColor: Colors.transparent,
      builder: (_) => RecordActionSheet(
        title: title,
        subtitle: subtitle,
        badge: badge,
        leading: leading,
        actions: actions,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return DraggableScrollableSheet(
      expand: false,
      // Sized to the content: enough for the header plus the actions, never
      // more than most of the screen.
      initialChildSize: _preferredExtent(context),
      minChildSize: 0.25,
      maxChildSize: 0.9,
      // Material, not a DecoratedBox: ListTile paints its ink splash on the
      // nearest Material ancestor, so a plain coloured box would hide the tap
      // ripple on every action.
      builder: (context, controller) => Material(
        color: theme.colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: ListView(
          controller: controller,
          padding: EdgeInsets.zero,
          children: [
            // Drag handle — the affordance for swipe-down-to-close.
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.symmetric(vertical: AppSpacing.md),
                decoration: BoxDecoration(
                  color: theme.dividerColor,
                  borderRadius: BorderRadius.circular(AppRadius.full),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                  AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.md),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (leading != null) ...[
                    leading!,
                    const SizedBox(width: AppSpacing.md),
                  ],
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(title, style: AppTextStyles.headingLg),
                        if (subtitle != null && subtitle!.isNotEmpty) ...[
                          const SizedBox(height: 2),
                          Text(
                            subtitle!,
                            style: AppTextStyles.bodySm.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  if (badge != null) ...[
                    const SizedBox(width: AppSpacing.sm),
                    badge!,
                  ],
                ],
              ),
            ),
            Divider(height: 1, color: theme.dividerColor),
            for (final action in actions)
              ListTile(
                leading: Icon(
                  action.icon,
                  color: action.destructive ? AppColors.danger : AppColors.brand500,
                ),
                title: Text(
                  action.label,
                  style: AppTextStyles.bodyMd.copyWith(
                    fontWeight: FontWeight.w600,
                    color: action.destructive ? AppColors.danger : theme.colorScheme.onSurface,
                  ),
                ),
                subtitle: action.description == null ? null : Text(action.description!),
                onTap: () {
                  AppHaptics.select();
                  // Close first so the caller can push a route or open another
                  // sheet without stacking on top of this one.
                  Navigator.of(context).pop();
                  action.onTap();
                },
              ),
            // Clears the system navigation bar, not just the usual margin —
            // without this the last action sat behind 3-button navigation.
            SizedBox(height: AppSpacing.lg + MediaQuery.viewPaddingOf(context).bottom),
          ],
        ),
      ),
    );
  }

  /// Roughly the height the content needs, as a fraction of the screen, so the
  /// sheet does not open with a large empty gap under two actions.
  double _preferredExtent(BuildContext context) {
    const headerHeight = 96.0;
    const actionHeight = 64.0;
    final needed = headerHeight + actions.length * actionHeight + AppSpacing.lg;
    final fraction = needed / MediaQuery.sizeOf(context).height;
    return fraction.clamp(0.25, 0.9);
  }
}
