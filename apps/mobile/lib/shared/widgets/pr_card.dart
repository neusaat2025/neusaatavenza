import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// Base card with an optional 3px left accent stripe and optional elevated style.
///
/// Use [accentColor] for status-coloured cards (visit completed = green, missed = red).
/// Use [elevated] for hero/summary cards that need the brand-tinted background.
///
/// Tappable cards animate on press (scale + lift). Depth comes from
/// [AppElevation] rather than a flat border alone.
class PrCard extends StatefulWidget {
  const PrCard({
    required this.child,
    this.accentColor,
    this.elevated = false,
    this.padding = const EdgeInsets.all(AppSpacing.lg),
    this.onTap,
    super.key,
  });

  final Widget child;
  final Color? accentColor;
  final bool elevated;
  final EdgeInsetsGeometry padding;
  final VoidCallback? onTap;

  @override
  State<PrCard> createState() => _PrCardState();
}

class _PrCardState extends State<PrCard> {
  bool _pressed = false;

  void _setPressed(bool value) {
    if (widget.onTap == null || _pressed == value) return;
    setState(() => _pressed = value);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final brightness = theme.brightness;
    final reduced = AppMotion.reduced(context);

    final gradient = widget.elevated
        ? AppGradients.cardElevated(brightness)
        : AppGradients.cardFill(brightness);

    final shadow = _pressed
        ? AppElevation.level2(brightness)
        : (widget.elevated ? AppElevation.level2(brightness) : AppElevation.level1(brightness));

    Widget card = AnimatedContainer(
      duration: AppMotion.instant,
      curve: AppMotion.curveInOut,
      decoration: BoxDecoration(
        gradient: gradient,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        boxShadow: shadow,
      ),
      clipBehavior: Clip.antiAlias,
      child: Stack(
        children: [
          if (widget.accentColor != null)
            Positioned(left: 0, top: 0, bottom: 0, width: 3, child: ColoredBox(color: widget.accentColor!)),
          Padding(
            padding: widget.accentColor == null
                ? widget.padding
                : widget.padding.add(const EdgeInsets.only(left: 3)),
            child: widget.child,
          ),
        ],
      ),
    );

    if (widget.onTap == null) return card;

    card = Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(AppRadius.lg),
      child: InkWell(
        onTap: widget.onTap,
        onHighlightChanged: _setPressed,
        borderRadius: BorderRadius.circular(AppRadius.lg),
        child: card,
      ),
    );

    if (reduced) return card;

    return AnimatedScale(
      scale: _pressed ? 0.985 : 1,
      duration: AppMotion.instant,
      curve: AppMotion.curveInOut,
      child: card,
    );
  }
}
