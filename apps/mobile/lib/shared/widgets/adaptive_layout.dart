import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';
import 'app_shell.dart';
import 'pr_card.dart';
import 'premium_surface.dart';

class AdaptivePage extends StatelessWidget {
  const AdaptivePage({
    required this.child,
    this.scrollable = false,
    this.maxWidth = 1440,
    this.padding,
    this.controller,
    super.key,
  });

  final Widget child;
  final bool scrollable;
  final double maxWidth;
  final EdgeInsetsGeometry? padding;
  final ScrollController? controller;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final layout = layoutClassFor(constraints.maxWidth);
        final resolvedPadding = padding ?? EdgeInsets.all(
          layout == AppLayoutClass.compact ? AppSpacing.lg : AppSpacing.xl,
        );
        Widget content = Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: maxWidth),
            child: Padding(padding: resolvedPadding, child: child),
          ),
        );
        if (scrollable) {
          content = SingleChildScrollView(
            controller: controller,
            physics: const AlwaysScrollableScrollPhysics(),
            child: content,
          );
        }
        return content;
      },
    );
  }
}

class PageHeader extends StatelessWidget {
  const PageHeader({
    required this.title,
    this.subtitle,
    this.leading,
    this.actions = const [],
    this.eyebrow,
    super.key,
  });

  final String title;
  final String? subtitle;
  final Widget? leading;
  final List<Widget> actions;
  final String? eyebrow;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 600;
        final identity = Row(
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
                  if (eyebrow != null) ...[
                    Text(
                      eyebrow!.toUpperCase(),
                      style: AppTextStyles.overline.copyWith(color: AppColors.brand500),
                    ),
                    const SizedBox(height: AppSpacing.xs),
                  ],
                  // 20px on a phone, not 24. This marks a section *inside* a
                  // page, so it must sit below the 18px app-bar title rather
                  // than shouting over it — at displayMd it read as a second,
                  // louder page title.
                  Text(
                    title,
                    style: (compact ? AppTextStyles.headingLg : AppTextStyles.displayMd)
                        .copyWith(color: theme.colorScheme.onSurface),
                  ),
                  if (subtitle != null) ...[
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      subtitle!,
                      style: (compact ? AppTextStyles.labelMd : AppTextStyles.bodyMd)
                          .copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                  ],
                ],
              ),
            ),
          ],
        );
        if (compact || actions.isEmpty) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              identity,
              if (actions.isNotEmpty) ...[
                const SizedBox(height: AppSpacing.md),
                Wrap(spacing: AppSpacing.sm, runSpacing: AppSpacing.sm, children: actions),
              ],
            ],
          );
        }
        return Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(child: identity),
            const SizedBox(width: AppSpacing.xl),
            Wrap(spacing: AppSpacing.sm, runSpacing: AppSpacing.sm, children: actions),
          ],
        );
      },
    );
  }
}

class CommandBar extends StatelessWidget {
  const CommandBar({
    this.search,
    this.filters = const [],
    this.actions = const [],
    super.key,
  });

  final Widget? search;
  final List<Widget> filters;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 700;
        final controls = <Widget>[...filters, ...actions];
        final content = compact
            ? Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (search != null) search!,
              if (search != null && controls.isNotEmpty) const SizedBox(height: AppSpacing.sm),
              if (controls.isNotEmpty)
                Wrap(spacing: AppSpacing.sm, runSpacing: AppSpacing.sm, children: controls),
            ],
          )
            : Row(
          children: [
            if (search != null) Expanded(child: search!),
            if (search != null && controls.isNotEmpty) const SizedBox(width: AppSpacing.md),
            ...controls.expand((item) => [item, const SizedBox(width: AppSpacing.sm)]),
          ],
        );
        return PremiumPanel(
          padding: const EdgeInsets.all(AppSpacing.sm),
          child: content,
        );
      },
    );
  }
}

class ResponsiveGrid extends StatelessWidget {
  const ResponsiveGrid({
    required this.children,
    this.minItemWidth = 260,
    this.maxColumns = 4,
    this.spacing = AppSpacing.md,
    super.key,
  });

  final List<Widget> children;
  final double minItemWidth;
  final int maxColumns;
  final double spacing;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final raw = ((constraints.maxWidth + spacing) / (minItemWidth + spacing)).floor();
        final columns = raw.clamp(1, maxColumns);
        final itemWidth = (constraints.maxWidth - spacing * (columns - 1)) / columns;
        return Wrap(
          spacing: spacing,
          runSpacing: spacing,
          children: [for (final child in children) SizedBox(width: itemWidth, child: child)],
        );
      },
    );
  }
}


/// A form surface that adapts to the layout: a dialog on tablets, a bottom
/// sheet on phones.
///
/// Both branches must sit on the **root** navigator. `showDialog` does so by
/// default; `showModalBottomSheet` does not, and the difference was the reason
/// keyboard handling worked on tablets and silently did nothing on phones —
/// see the note in `shared/sheet_insets.dart`.
Future<T?> showAdaptiveSheet<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  double maxWidth = 720,
  bool guarded = false,
}) {
  if (MediaQuery.sizeOf(context).width >= 600) {
    return showDialog<T>(
      context: context,
      barrierColor: Colors.black.withValues(alpha: 0.48),
      builder: (context) => Dialog(
        insetPadding: const EdgeInsets.all(AppSpacing.xl),
        clipBehavior: Clip.antiAlias,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: maxWidth,
            maxHeight: MediaQuery.sizeOf(context).height * 0.88,
          ),
          child: builder(context),
        ),
      ),
    );
  }
  return showModalBottomSheet<T>(
    context: context,
    useRootNavigator: true,
    isScrollControlled: true,
    useSafeArea: true,
    // `guarded` sheets give up drag-to-dismiss, and they have to.
    //
    // Back and barrier both route through `Navigator.maybePop`, which an
    // `UnsavedChangesGuard` can intercept. A drag does not: `BottomSheet`
    // calls `Navigator.pop` outright, with no `popDisposition` check anywhere
    // in bottom_sheet.dart. Leaving drag on would guard three ways out of four
    // and silently let the fourth through — worse than no guard, because it
    // looks protected.
    enableDrag: !guarded,
    constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.92),
    builder: builder,
  );
}

/// A near-full-screen modal used by dense order entry flows.
///
/// Unlike [showAdaptiveSheet], this deliberately keeps one modal surface on
/// every form factor. The small outer gutter and rounded/elevated edge preserve
/// the visual distinction from a routed page while giving product entry almost
/// all of the usable display. The child owns its scrolling; nesting a
/// `DraggableScrollableSheet` here will reintroduce the old double constraint.
Future<T?> showAdaptiveOrderWorkspace<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  bool guarded = true,
}) {
  return showDialog<T>(
    context: context,
    useRootNavigator: true,
    barrierDismissible: !guarded,
    barrierColor: Colors.black.withValues(alpha: 0.56),
    builder: (dialogContext) {
      final media = MediaQuery.of(dialogContext);
      final size = media.size;
      final availableHeight = (size.height - media.viewInsets.vertical).clamp(240.0, size.height);
      final landscape = size.width > size.height;
      final tablet = size.shortestSide >= 600;
      final large = size.width >= 1200;
      final horizontalGutter = large ? 32.0 : tablet ? 24.0 : landscape ? 16.0 : 10.0;
      final verticalGutter = large
          ? 28.0
          : tablet
              ? availableHeight * 0.04
              : landscape
                  ? availableHeight * 0.035
                  : availableHeight * 0.02;
      final width = large
          ? (size.width - horizontalGutter * 2).clamp(0.0, 1440.0)
          : size.width - horizontalGutter * 2;
      final heightFactor = tablet ? 0.92 : landscape ? 0.94 : 0.96;
      final height = (availableHeight * heightFactor).clamp(0.0, availableHeight - verticalGutter * 2);

      return Dialog(
        insetPadding: EdgeInsets.symmetric(horizontal: horizontalGutter, vertical: verticalGutter),
        elevation: 18,
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.xl)),
        child: SizedBox(width: width, height: height, child: builder(dialogContext)),
      );
    },
  );
}

class EntityRow extends StatelessWidget {
  const EntityRow({
    required this.title,
    this.subtitle,
    this.leading,
    this.trailing,
    this.selected = false,
    this.onTap,
    super.key,
  });

  final String title;
  final String? subtitle;
  final Widget? leading;
  final Widget? trailing;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Material(
      color: selected ? theme.colorScheme.primaryContainer : Colors.transparent,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: ListTile(
        minTileHeight: 56,
        leading: leading,
        title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
        subtitle: subtitle == null ? null : Text(subtitle!, maxLines: 2, overflow: TextOverflow.ellipsis),
        trailing: trailing,
        selected: selected,
        onTap: onTap,
      ),
    );
  }
}

class MetricTile extends StatelessWidget {
  const MetricTile({
    required this.label,
    required this.value,
    required this.icon,
    this.tone = AppColors.brand500,
    this.supporting,
    this.onTap,
    super.key,
  });

  final String label;
  final String value;
  final IconData icon;
  final Color tone;
  final String? supporting;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    final badge = Container(
      width: 36,
      height: 36,
      decoration: BoxDecoration(color: tone.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(AppRadius.md)),
      child: Icon(icon, color: tone, size: 19),
    );

    final text = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: AppTextStyles.labelMd.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        const SizedBox(height: 2),
        Text(value, style: AppTextStyles.displayMd.copyWith(color: theme.colorScheme.onSurface)),
        if (supporting != null) Text(supporting!, style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
      ],
    );

    return PrCard(
      onTap: onTap,
      // Two-up on a phone leaves ~126dp inside the card. Side-by-side, the
      // 36px badge plus its gap takes 48 of that and labels like
      // "Visits completed" wrap awkwardly in what's left — so stack instead.
      child: LayoutBuilder(
        builder: (context, constraints) {
          if (constraints.maxWidth < 190) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [badge, const SizedBox(height: AppSpacing.md), text],
            );
          }
          return Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [badge, const SizedBox(width: AppSpacing.md), Expanded(child: text)],
          );
        },
      ),
    );
  }
}

enum StatusTone { neutral, info, success, warning, danger }

class StatusBadge extends StatelessWidget {
  const StatusBadge(this.label, {this.tone = StatusTone.neutral, super.key});

  final String label;
  final StatusTone tone;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final color = switch (tone) {
      StatusTone.info => AppColors.info,
      StatusTone.success => AppColors.success,
      StatusTone.warning => AppColors.warning,
      StatusTone.danger => AppColors.danger,
      StatusTone.neutral => theme.colorScheme.onSurfaceVariant,
    };
    return Semantics(
      label: 'Status: $label',
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: AppSpacing.xs),
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [color.withValues(alpha: 0.16), color.withValues(alpha: 0.07)],
          ),
          borderRadius: BorderRadius.circular(AppRadius.full),
        ),
        child: Text(label, style: AppTextStyles.labelSm.copyWith(color: color, fontWeight: FontWeight.w600)),
      ),
    );
  }
}

class TimelineEntry {
  const TimelineEntry({required this.title, this.subtitle, this.tone = AppColors.brand500});
  final String title;
  final String? subtitle;
  final Color tone;
}

class Timeline extends StatelessWidget {
  const Timeline({required this.entries, super.key});
  final List<TimelineEntry> entries;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        for (var i = 0; i < entries.length; i++)
          IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                SizedBox(
                  width: 24,
                  child: Column(
                    children: [
                      Container(width: 10, height: 10, decoration: BoxDecoration(color: entries[i].tone, shape: BoxShape.circle)),
                      if (i < entries.length - 1) Expanded(child: Container(width: 1, color: Theme.of(context).dividerColor)),
                    ],
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.lg),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(entries[i].title, style: AppTextStyles.headingSm),
                        if (entries[i].subtitle != null) Text(entries[i].subtitle!, style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class MapWorkspace extends StatelessWidget {
  const MapWorkspace({
    required this.map,
    required this.panel,
    this.mapFlex = 11,
    this.panelFlex = 9,
    super.key,
  });

  final Widget map;
  final Widget panel;
  final int mapFlex;
  final int panelFlex;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        if (constraints.maxWidth >= 840) {
          return Row(
            children: [
              Expanded(flex: mapFlex, child: map),
              VerticalDivider(width: 1, color: Theme.of(context).dividerColor),
              Expanded(flex: panelFlex, child: panel),
            ],
          );
        }
        return Column(children: [Expanded(flex: 11, child: map), Expanded(flex: 9, child: panel)]);
      },
    );
  }
}
