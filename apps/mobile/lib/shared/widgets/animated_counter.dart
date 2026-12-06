import 'package:flutter/widgets.dart';

/// Counts from 0 (or [from]) up to [value] over [duration].
/// Smoothly re-animates when [value] changes.
class AnimatedCounter extends StatelessWidget {
  const AnimatedCounter({
    required this.value,
    this.from = 0,
    this.duration = const Duration(milliseconds: 800),
    this.style,
    this.formatter,
    super.key,
  });

  final int value;
  final int from;
  final Duration duration;
  final TextStyle? style;
  final String Function(int)? formatter;

  @override
  Widget build(BuildContext context) {
    return TweenAnimationBuilder<int>(
      key: ValueKey<int>(value),
      tween: IntTween(begin: from, end: value),
      duration: duration,
      curve: Curves.easeOutCubic,
      builder: (_, v, __) => Text(
        formatter != null ? formatter!(v) : v.toString(),
        style: style,
      ),
    );
  }
}

/// Convenience wrapper for full-screen success flashes used after a
/// destructive/positive action completes (e.g. visit logged, DCR approved).
class SuccessFlashOverlay {
  SuccessFlashOverlay._();

  static OverlayEntry? _entry;

  static void show(BuildContext context, {String message = 'Done'}) {
    _entry?.remove();
    final overlay = Overlay.maybeOf(context, rootOverlay: true);
    if (overlay == null) return;

    _entry = OverlayEntry(builder: (_) => _FlashContent(message: message));
    overlay.insert(_entry!);

    Future<void>.delayed(const Duration(milliseconds: 1100), () {
      _entry?.remove();
      _entry = null;
    });
  }
}

class _FlashContent extends StatefulWidget {
  const _FlashContent({required this.message});
  final String message;

  @override
  State<_FlashContent> createState() => _FlashContentState();
}

class _FlashContentState extends State<_FlashContent>
    with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(
    duration: const Duration(milliseconds: 900),
    vsync: this,
  )..forward();

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Positioned.fill(
      child: IgnorePointer(
        child: AnimatedBuilder(
          animation: _c,
          builder: (_, __) {
            final t = _c.value;
            final fade = (t < 0.4) ? (t / 0.4) : (1.0 - ((t - 0.4) / 0.6));
            final scale = 0.5 + (t * 0.7);
            return Container(
              color: const Color(0xFF2F9E44).withValues(alpha: 0.30 * fade),
              child: Center(
                child: Transform.scale(
                  scale: scale.clamp(0.2, 1.2),
                  child: Opacity(
                    opacity: fade,
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Icon(
                          IconData(0xe156, fontFamily: 'MaterialIcons'),
                          size: 96,
                          color: Color(0xFFFFFFFF),
                        ),
                        const SizedBox(height: 12),
                        Text(
                          widget.message,
                          style: const TextStyle(
                            color: Color(0xFFFFFFFF),
                            fontSize: 18,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
