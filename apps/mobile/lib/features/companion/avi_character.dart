import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../../core/theme/tokens.dart';
import 'avi_model.dart';

/// Original bundled Flutter vector rig, also used as the reduced-motion still.
/// No remote artwork, animation downloads, or runtime model dependencies.
class AviCharacter extends StatefulWidget {
  const AviCharacter({
    super.key,
    this.appearance = AviAppearance.classic,
    this.mood = AviMood.ready,
    this.progress,
    this.speaking = false,
    this.reducedMotion = false,
    this.gestureId,
    this.size = const Size(120, 154),
  });
  final AviAppearance appearance;
  final AviMood mood;
  final double? progress;
  final bool speaking;
  final bool reducedMotion;
  final String? gestureId;
  final Size size;

  @override
  State<AviCharacter> createState() => _AviCharacterState();
}

class _AviCharacterState extends State<AviCharacter>
    with TickerProviderStateMixin, WidgetsBindingObserver {
  late final _idle =
      AnimationController(vsync: this, duration: const Duration(seconds: 6));
  late final _gesture = AnimationController(
      vsync: this, duration: const Duration(milliseconds: 1900));
  ScrollPosition? _scroll;
  bool _foreground = true;
  bool _enabled = false;
  final _seen = <String>{};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _foreground = WidgetsBinding.instance.lifecycleState == null ||
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final scroll = Scrollable.maybeOf(context)?.position;
    if (scroll != _scroll) {
      _scroll?.removeListener(_updateMotion);
      _scroll = scroll;
      _scroll?.addListener(_updateMotion);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) => _updateMotion());
  }

  @override
  void didUpdateWidget(AviCharacter oldWidget) {
    super.didUpdateWidget(oldWidget);
    WidgetsBinding.instance.addPostFrameCallback((_) => _updateMotion());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _updateMotion();
  }

  @override
  void didChangeMetrics() {
    WidgetsBinding.instance.addPostFrameCallback((_) => _updateMotion());
  }

  void _updateMotion() {
    if (!mounted) return;
    final box = context.findRenderObject();
    var visible = false;
    if (box is RenderBox && box.hasSize && box.attached) {
      final bounds = box.localToGlobal(Offset.zero) & box.size;
      visible = bounds.overlaps(Offset.zero & MediaQuery.sizeOf(context));
      final RenderObject? viewport = RenderAbstractViewport.maybeOf(box);
      if (viewport is RenderBox && viewport.hasSize) {
        visible = visible &&
            bounds
                .overlaps(viewport.localToGlobal(Offset.zero) & viewport.size);
      }
    }
    // Keep compatibility with the Flutter lower bound declared by this app.
    final enabled = visible &&
        _foreground &&
        // ignore: deprecated_member_use
        TickerMode.of(context) &&
        (ModalRoute.of(context)?.isCurrent ?? true) &&
        !widget.reducedMotion &&
        !MediaQuery.disableAnimationsOf(context);
    if (enabled != _enabled) {
      setState(() => _enabled = enabled);
      if (enabled) {
        _idle.repeat();
      } else {
        _idle.stop();
        // Do not resume a half-finished celebration on returning to the app.
        _gesture.stop();
        _gesture.value = 1;
      }
    }
    final id = widget.gestureId;
    if (enabled && id != null && _seen.add(id)) _gesture.forward(from: 0);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _scroll?.removeListener(_updateMotion);
    _idle.dispose();
    _gesture.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
        child: RepaintBoundary(
          child: AnimatedBuilder(
            animation: Listenable.merge([_idle, _gesture]),
            builder: (_, __) => CustomPaint(
              size: widget.size,
              painter: AviCharacterPainter(
                appearance: widget.appearance,
                mood: _enabled &&
                        _gesture.isAnimating &&
                        widget.gestureId?.startsWith('greeting:') == true
                    ? AviMood.ready
                    : _enabled &&
                            _gesture.isAnimating &&
                            widget.gestureId?.startsWith('visit:') == true
                        ? AviMood.celebration
                        : widget.mood,
                progress: widget.progress,
                time: _enabled ? _idle.value : 0,
                gesture: _enabled && _gesture.isAnimating ? _gesture.value : 1,
                speaking: _enabled && widget.speaking,
                dark: Theme.of(context).brightness == Brightness.dark,
              ),
            ),
          ),
        ),
      );
}

class AviCharacterPainter extends CustomPainter {
  const AviCharacterPainter({
    required this.appearance,
    required this.mood,
    this.progress,
    this.time = 0,
    this.gesture = 1,
    this.speaking = false,
    this.dark = false,
  });
  final AviAppearance appearance;
  final AviMood mood;
  final double? progress;
  final double time;
  final double gesture;
  final bool speaking;
  final bool dark;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    final scale = math.min(size.width / 180, size.height / 230);
    canvas.translate(
        (size.width - 180 * scale) / 2, (size.height - 230 * scale) / 2);
    canvas.scale(scale);
    final skin = switch (appearance) {
      AviAppearance.classic => const Color(0xFFBF835F),
      AviAppearance.swept => const Color(0xFFDEA880),
      AviAppearance.curls => const Color(0xFF895638),
    };
    final hair = appearance == AviAppearance.curls
        ? const Color(0xFF29202A)
        : const Color(0xFF253036);
    void oval(Rect rect, Color color) =>
        canvas.drawOval(rect, Paint()..color = color);
    void line(Offset from, Offset to, Color color, double width) =>
        canvas.drawLine(
            from,
            to,
            Paint()
              ..color = color
              ..strokeWidth = width
              ..strokeCap = StrokeCap.round);
    void shape(Path path, Color color) =>
        canvas.drawPath(path, Paint()..color = color);
    void round(Rect rect, double radius, Color color) => canvas.drawRRect(
        RRect.fromRectAndRadius(rect, Radius.circular(radius)),
        Paint()..color = color);

    // A small stage, route and checkpoint lights anchor the human illustration.
    oval(const Rect.fromLTWH(16, 28, 150, 162),
        dark ? const Color(0xFF253B43) : const Color(0xFFE0EFED));
    oval(const Rect.fromLTWH(37, 190, 116, 18), const Color(0x181F393E));
    final route = Path()
      ..moveTo(17, 210)
      ..cubicTo(48, 188, 109, 229, 163, 207);
    canvas.drawPath(
        route,
        Paint()
          ..color = dark ? const Color(0xFF455A60) : const Color(0xFFB7CCCB)
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3
          ..strokeCap = StrokeCap.round);
    const points = [
      Offset(20, 208),
      Offset(63, 207),
      Offset(108, 216),
      Offset(160, 209)
    ];
    for (var i = 0; i < points.length; i++) {
      final lit = progress != null &&
          progress! > 0 &&
          progress! >= (i + 1) / points.length;
      canvas.drawCircle(
          points[i],
          lit ? 5 : 4,
          Paint()
            ..color = lit
                ? AppColors.brand500
                : (dark ? const Color(0xFF526C71) : Colors.white));
      if (lit) canvas.drawCircle(points[i], 1.7, Paint()..color = Colors.white);
    }
    if (mood == AviMood.complete && progress == 1) {
      canvas.drawCircle(points.last, 9, Paint()..color = AppColors.brand500);
      line(points.last + const Offset(-4, 0), points.last + const Offset(-1, 3),
          Colors.white, 2);
      line(points.last + const Offset(-1, 3), points.last + const Offset(4, -3),
          Colors.white, 2);
    }

    final breath = math.sin(time * math.pi * 2) * 0.9;
    canvas.translate(0, breath);
    // Shoes and tailored trousers.
    shape(
        Path()
          ..moveTo(64, 138)
          ..lineTo(109, 138)
          ..lineTo(115, 190)
          ..lineTo(97, 192)
          ..lineTo(87, 158)
          ..lineTo(81, 191)
          ..lineTo(64, 191)
          ..close(),
        const Color(0xFF283B49));
    line(const Offset(89, 159), const Offset(96, 185), const Color(0xFF405261),
        2);
    round(const Rect.fromLTWH(56, 185, 26, 12), 6, const Color(0xFF1D2934));
    round(const Rect.fromLTWH(97, 185, 28, 12), 6, const Color(0xFF1D2934));
    line(const Offset(58, 197), const Offset(79, 197), const Color(0xFFE9ECEA),
        2.5);
    line(const Offset(99, 197), const Offset(122, 197), const Color(0xFFE9ECEA),
        2.5);

    // Bag behind body, with a single soft highlight.
    round(const Rect.fromLTWH(110, 109, 28, 43), 9, const Color(0xFF5B4BC4));
    round(const Rect.fromLTWH(113, 115, 22, 12), 5, const Color(0xFF8274DB));
    line(const Offset(123, 129), const Offset(123, 135),
        const Color(0xFFE3DEFF), 2);
    final torso = Path()
      ..moveTo(68, 79)
      ..quadraticBezierTo(87, 72, 107, 81)
      ..quadraticBezierTo(118, 92, 112, 141)
      ..quadraticBezierTo(88, 150, 61, 140)
      ..lineTo(60, 99)
      ..quadraticBezierTo(57, 86, 68, 79)
      ..close();
    canvas.drawPath(
        torso,
        Paint()
          ..shader = const LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF279A97), Color(0xFF006969)],
          ).createShader(const Rect.fromLTWH(59, 78, 57, 68)));
    line(const Offset(107, 85), const Offset(116, 133), const Color(0xFF4B3D98),
        4);
    line(const Offset(86, 95), const Offset(86, 137), const Color(0xFF51B3AD),
        1.5);
    shape(
        Path()
          ..moveTo(74, 77)
          ..lineTo(85, 93)
          ..lineTo(94, 78)
          ..close(),
        const Color(0xFFF2F5EC));
    round(const Rect.fromLTWH(79, 65, 16, 18), 6, skin);
    shape(
        Path()
          ..moveTo(67, 81)
          ..lineTo(76, 77)
          ..lineTo(84, 91)
          ..lineTo(73, 92)
          ..close(),
        const Color(0xFF58B6AE));
    shape(
        Path()
          ..moveTo(96, 77)
          ..lineTo(106, 82)
          ..lineTo(97, 94)
          ..lineTo(87, 92)
          ..close(),
        const Color(0xFF319F99));
    round(const Rect.fromLTWH(96, 101, 10, 14), 2, const Color(0xFFF0F3EB));
    line(
        const Offset(99, 106), const Offset(103, 106), AppColors.brand500, 1.4);
    line(const Offset(99, 109), const Offset(102, 109), const Color(0xFF8AA6A1),
        1.2);

    // Left arm: waving once, then resting; actionable states gesture outward.
    final transient = gesture < 1 ? math.sin(gesture * math.pi) : 0.0;
    final wave = (mood == AviMood.ready ||
            mood == AviMood.celebration ||
            mood == AviMood.complete)
        ? transient
        : 0.0;
    final pointing = mood == AviMood.attention || mood == AviMood.active;
    final hand = Offset(48 - wave * 11, pointing ? 110 : 126 - wave * 65);
    line(const Offset(62, 88), Offset(48, 110 - wave * 19),
        const Color(0xFF168681), 15);
    line(Offset(48, 110 - wave * 19), hand, skin, 10);
    oval(Rect.fromCenter(center: hand, width: 12, height: 15), skin);
    if (wave > 0.2) {
      line(hand + const Offset(-3, -2),
          hand + Offset(-6, -12 - 2 * math.sin(gesture * 30)), skin, 3);
      line(hand + const Offset(1, -4), hand + const Offset(1, -14), skin, 3);
      line(hand + const Offset(4, -2), hand + const Offset(6, -10), skin, 3);
    } else if (pointing) {
      line(hand, hand + const Offset(-10, -4), skin, 3.5);
    }

    // Right arm rests across a tablet / review folder.
    line(const Offset(111, 91), const Offset(122, 117), const Color(0xFF087471),
        13);
    canvas.save();
    canvas.translate(96, 122);
    canvas.rotate(-0.18);
    round(const Rect.fromLTWH(-17, -20, 35, 43), 5,
        mood == AviMood.review ? AppColors.sales500 : const Color(0xFF263B4A));
    round(
        const Rect.fromLTWH(-13, -15, 27, 31),
        2,
        mood == AviMood.review
            ? const Color(0xFFF0EDFC)
            : const Color(0xFFC8E7DF));
    for (var i = 0; i < 3; i++) {
      round(Rect.fromLTWH(-8, -10 + i * 8, 4, 4), 1, AppColors.brand500);
      line(Offset(-1, -8 + i * 8), Offset(9, -8 + i * 8),
          const Color(0xFF7AABA3), 1.7);
    }
    canvas.restore();
    line(const Offset(121, 119), const Offset(107, 126), skin, 9);
    oval(const Rect.fromLTWH(100, 121, 13, 10), skin);

    // Hair behind head; three consciously chosen silhouettes.
    if (appearance == AviAppearance.swept) {
      oval(const Rect.fromLTWH(61, 22, 55, 63), hair);
      oval(const Rect.fromLTWH(102, 56, 21, 24), hair);
    }
    oval(const Rect.fromLTWH(59, 46, 12, 18), skin);
    oval(const Rect.fromLTWH(105, 46, 12, 18), skin);
    final face = RRect.fromRectAndCorners(const Rect.fromLTWH(64, 24, 49, 52),
        topLeft: const Radius.circular(22),
        topRight: const Radius.circular(22),
        bottomLeft: const Radius.circular(23),
        bottomRight: const Radius.circular(23));
    canvas.drawRRect(
        face,
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color.lerp(skin, Colors.white, 0.16)!, skin],
          ).createShader(const Rect.fromLTWH(64, 24, 49, 52)));
    if (appearance == AviAppearance.classic) {
      shape(
          Path()
            ..moveTo(63, 49)
            ..quadraticBezierTo(53, 22, 75, 17)
            ..cubicTo(96, 9, 119, 20, 116, 36)
            ..lineTo(111, 49)
            ..lineTo(108, 35)
            ..quadraticBezierTo(89, 44, 74, 30)
            ..lineTo(68, 47)
            ..close(),
          hair);
      shape(
          Path()
            ..moveTo(71, 23)
            ..quadraticBezierTo(90, 14, 104, 25)
            ..quadraticBezierTo(88, 20, 75, 28)
            ..close(),
          const Color(0xFF3F4C50));
    } else if (appearance == AviAppearance.swept) {
      shape(
          Path()
            ..moveTo(62, 52)
            ..quadraticBezierTo(55, 19, 79, 17)
            ..quadraticBezierTo(118, 13, 116, 52)
            ..lineTo(107, 40)
            ..lineTo(100, 28)
            ..quadraticBezierTo(85, 42, 66, 42)
            ..close(),
          hair);
      line(const Offset(69, 26), const Offset(85, 22), const Color(0xFF4C5457),
          2);
    } else {
      for (final p in const [
        Offset(65, 33),
        Offset(70, 23),
        Offset(80, 19),
        Offset(91, 20),
        Offset(103, 22),
        Offset(111, 31)
      ]) {
        canvas.drawCircle(p, 10, Paint()..color = hair);
        canvas.drawArc(
            Rect.fromCircle(center: p, radius: 6),
            3.7,
            1.4,
            false,
            Paint()
              ..color = const Color(0xFF44333B)
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.2);
      }
    }
    // Brows, eyes, nose and smile. A brief blink every six seconds.
    final blink = time > 0.81 && time < 0.85;
    final attentive = mood == AviMood.attention || mood == AviMood.review;
    line(Offset(75, attentive ? 45 : 44), const Offset(83, 44), hair, 2.2);
    line(const Offset(97, 44), Offset(104, attentive ? 43 : 45), hair, 2.2);
    for (final x in [80.0, 100.0]) {
      if (blink) {
        line(Offset(x - 2, 51), Offset(x + 2, 51), hair, 1.7);
      } else {
        oval(Rect.fromCenter(center: Offset(x, 51), width: 3.7, height: 5),
            hair);
        canvas.drawCircle(
            Offset(x + 0.7, 50), 0.7, Paint()..color = Colors.white);
      }
    }
    canvas.drawPath(
        Path()
          ..moveTo(90, 52)
          ..lineTo(88, 59)
          ..quadraticBezierTo(90, 60, 92, 59),
        Paint()
          ..color = Color.lerp(skin, Colors.black, 0.24)!
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.2
          ..strokeCap = StrokeCap.round);
    if (speaking) {
      oval(
          Rect.fromCenter(
              center: const Offset(90, 65),
              width: 9,
              height: 3 + (1 + math.sin(time * math.pi * 40)) * 2.5),
          const Color(0xFF693D36));
    } else {
      canvas.drawPath(
          Path()
            ..moveTo(84, 64)
            ..quadraticBezierTo(90, mood == AviMood.offline ? 67 : 70, 98, 63),
          Paint()
            ..color = const Color(0xFF693D36)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.8
            ..strokeCap = StrokeCap.round);
    }
    if (appearance == AviAppearance.swept) {
      canvas.drawCircle(
          const Offset(64, 60), 2, Paint()..color = const Color(0xFFE3C373));
      canvas.drawCircle(
          const Offset(112, 60), 2, Paint()..color = const Color(0xFFE3C373));
    }

    // Restrained action cue, distinct from the character's expression.
    if (mood == AviMood.waiting ||
        mood == AviMood.offline ||
        mood == AviMood.review) {
      final center = const Offset(143, 64);
      canvas.drawCircle(center, 15,
          Paint()..color = dark ? const Color(0xFF3A4258) : Colors.white);
      final cue =
          mood == AviMood.review ? AppColors.sales500 : AppColors.brand500;
      if (mood == AviMood.offline) {
        canvas.drawArc(
            Rect.fromCircle(center: center, radius: 7),
            math.pi + 0.3,
            math.pi - 0.6,
            false,
            Paint()
              ..color = cue
              ..style = PaintingStyle.stroke
              ..strokeWidth = 2);
        line(
            center + const Offset(-7, -7), center + const Offset(7, 7), cue, 2);
      } else if (mood == AviMood.waiting) {
        canvas.drawCircle(
            center,
            7,
            Paint()
              ..color = cue
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.6);
        line(center, center + const Offset(0, -4), cue, 1.6);
        line(center, center + const Offset(4, 2), cue, 1.6);
      } else {
        line(
            center + const Offset(-5, 0), center + const Offset(-1, 4), cue, 2);
        line(
            center + const Offset(-1, 4), center + const Offset(6, -5), cue, 2);
      }
    }
    if (transient > 0 &&
        (mood == AviMood.complete || mood == AviMood.celebration)) {
      for (var i = 0; i < 3; i++) {
        final x = 32.0 + i * 55;
        final y = 26.0 - transient * 8 + (i % 2) * 17;
        line(Offset(x - 3, y), Offset(x + 3, y),
            AppColors.brand500.withValues(alpha: transient), 2);
        line(Offset(x, y - 3), Offset(x, y + 3),
            AppColors.brand500.withValues(alpha: transient), 2);
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(AviCharacterPainter old) =>
      old.appearance != appearance ||
      old.mood != mood ||
      old.progress != progress ||
      old.time != time ||
      old.gesture != gesture ||
      old.speaking != speaking ||
      old.dark != dark;
}
