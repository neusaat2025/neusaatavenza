import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';

/// The application's single app-bar contract.
///
/// Module routes (via `AppShell`) and pushed detail routes both use this, so
/// height, colour, elevation and spacing are identical everywhere — previously
/// the shell hand-rolled a `Container`+`Row` while ~43 screens used a plain
/// Material `AppBar`, giving two different bars with different behaviour.
///
/// Built on the real `AppBar` deliberately: it brings correct `SafeArea`
/// handling, `leading`/back semantics, overflow handling and hit-testing for
/// free, which a hand-rolled row has to re-earn.
class PrAppBar extends StatelessWidget implements PreferredSizeWidget {
  const PrAppBar({
    required this.title,
    this.subtitle,
    this.leading,
    this.actions = const [],
    this.onSearch,
    this.searchHint,
    this.scrolled = false,
    this.bottom,
    super.key,
  });

  final String title;

  /// Optional context line under the title (record count, sync time, filter).
  final String? subtitle;

  final Widget? leading;

  /// Primary actions. Keep to three or fewer; put the rest in an overflow menu.
  final List<Widget> actions;

  /// When set, a search affordance is shown that calls this.
  final VoidCallback? onSearch;
  final String? searchHint;

  /// Raises elevation once content has scrolled under the bar.
  final bool scrolled;

  final PreferredSizeWidget? bottom;

  static const double _barHeight = 64;

  @override
  Size get preferredSize =>
      Size.fromHeight(_barHeight + (bottom?.preferredSize.height ?? 0));

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return AppBar(
      toolbarHeight: _barHeight,
      leading: leading,
      automaticallyImplyLeading: leading == null,
      titleSpacing: leading == null ? AppSpacing.lg : 0,
      // The bar is an elevated surface above the tinted rail and the neutral
      // page — the depth cue is elevation, not another background tint.
      backgroundColor: theme.colorScheme.surface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      shadowColor: Colors.transparent,
      bottom: bottom,
      title: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: theme.textTheme.headlineMedium?.copyWith(
              color: theme.colorScheme.onSurface,
              // 18, not Material's 20/22: the headline slot is Poppins, which
              // sets visually larger than Roboto at the same pixel size.
              fontSize: 18,
            ),
          ),
          if (subtitle != null)
            Text(
              subtitle!,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTextStyles.labelSm.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
        ],
      ),
      actions: [
        if (onSearch != null)
          IconButton(
            tooltip: searchHint ?? 'Search',
            onPressed: onSearch,
            icon: const Icon(Icons.search_rounded),
          ),
        ...actions,
        const SizedBox(width: AppSpacing.xs),
      ],
      flexibleSpace: DecoratedBox(
        decoration: BoxDecoration(
          color: theme.colorScheme.surface,
          boxShadow:
              scrolled ? AppElevation.level1(theme.brightness) : AppElevation.none,
        ),
      ),
    );
  }
}
