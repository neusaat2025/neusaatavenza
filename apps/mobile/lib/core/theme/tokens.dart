import 'package:flutter/material.dart';

/// Design tokens.
///
/// Shape, type, elevation and motion intentionally lead `apps/web` as of the
/// 2026-08 mobile redesign — port them back to web when that app is refreshed.
/// The brand ramp also diverges: mobile moved to teal while web is still on
/// the previous indigo.
class AppColors {
  AppColors._();

  // Brand — teal.
  //
  // NOTE ON CONTRAST: white on brand500 is ~4.77:1. That clears WCAG AA for
  // normal text, but with little margin, so brand500 is only safe as a
  // *background* behind white. For brand-coloured text on a light surface use
  // brand600/brand700 instead.
  static const Color brand500 = Color(0xFF008080);
  static const Color brand600 = Color(0xFF006B6B);
  static const Color brand700 = Color(0xFF005757);
  static const Color brand50  = Color(0xFFE6F2F2);
  static const Color brand100 = Color(0xFFCCE5E5);
  static const Color brand200 = Color(0xFF99CCCC);

  // Sales accent — violet. Distinguishes POB / chemist / stockist / order
  // features from the primary brand, which is what the old teal accent did
  // before teal became the brand itself.
  static const Color sales500 = Color(0xFF5B4BC4);
  static const Color sales600 = Color(0xFF4A3CA8);
  static const Color sales50  = Color(0xFFF0EDFB);

  // Supporting medical green used for care, coverage, and healthy progress.
  static const Color medicalGreen = Color(0xFF26A269);
  static const Color medicalGreenLight = Color(0xFFE7F7EF);

  // Aurora signature accent (hero/brand moments) — parity with web --pr-violet-500.
  static const Color violet500 = Color(0xFF5B4BC4);
  static const Color violet50  = Color(0xFFF0EDFB);

  // Semantic
  static const Color success     = Color(0xFF2F9E44);
  static const Color successLight = Color(0xFFD3F9D8);
  static const Color warning     = Color(0xFFE67700);
  static const Color warningLight = Color(0xFFFFF3BF);
  static const Color danger      = Color(0xFFC92A2A);
  static const Color dangerLight  = Color(0xFFFFE3E3);
  static const Color info        = Color(0xFF1971C2);
  static const Color infoLight   = Color(0xFFD0EBFF);

  // Neutrals — light
  static const Color bgLight       = Color(0xFFF7F9FD);
  static const Color bgCardLight   = Color(0xFFFFFFFF);
  static const Color bgElevated    = Color(0xFFF1F5FF);
  /// Navigation rail surface. Brand-tinted rather than another near-white
  /// grey, so rail / bar / page read as three distinct depth levels instead of
  /// three shades within a few percent of each other.
  static const Color navLight      = Color(0xFFE3EFEF);
  static const Color surfaceLight  = Color(0xFFFFFFFF);
  static const Color surfaceSunken = Color(0xFFF0F3F9);
  static const Color borderLight   = Color(0xFFE5EAF3);
  static const Color borderMed     = Color(0xFFD1D5DB);
  static const Color textPrimaryLight   = Color(0xFF1A1D2B);
  static const Color textSecondaryLight = Color(0xFF5B6474); // ~5.9:1 on white
  static const Color textMutedLight     = Color(0xFF6B7280); // ~4.6:1 on white, passes AA

  // Neutrals — dark
  static const Color bgDark          = Color(0xFF0F1117);
  static const Color bgCardDark      = Color(0xFF1A1D2B);
  static const Color surfaceDark     = Color(0xFF1A1D2B);
  static const Color surfaceRaisedDark = Color(0xFF232739); // one step above card
  static const Color surfaceSunkenDark = Color(0xFF14161F);
  static const Color navDark          = Color(0xFF151824);
  static const Color borderDark      = Color(0xFF2D3148);
  static const Color textPrimaryDark   = Color(0xFFF3F4F6);
  static const Color textSecondaryDark = Color(0xFFD1D5DB);
  static const Color textMutedDark     = Color(0xFF9CA3AF);
}

/// Corner radii.
///
/// Previously `md`, `lg` and `xl` were all `8`, which gave every surface in the
/// app the same flat corner. The scale below is deliberately spread so shape
/// can express hierarchy: controls read tighter than cards, cards tighter than
/// sheets.
class AppRadius {
  AppRadius._();
  static const double xs   = 4;   // tiny accents, inline chips
  static const double sm   = 8;   // inputs, small buttons, icon tiles
  static const double md   = 10;  // buttons, list tiles
  static const double lg   = 12;  // CARDS — the canonical card radius
  static const double xl   = 16;  // dialogs, prominent panels
  static const double xxl  = 20;  // bottom sheets, hero surfaces
  static const double full = 999; // pills, avatars
}

class AppSpacing {
  AppSpacing._();
  static const double xs   = 4;
  static const double sm   = 8;
  static const double md   = 12;
  static const double lg   = 16;
  static const double xl   = 24;
  static const double xxl  = 32;
  static const double xxxl = 48;  // between major page sections
}

/// Layered shadows.
///
/// Cards previously had `elevation: 0` plus a 1px border and nothing else,
/// which is the main reason the UI read as flat. These use two offset layers
/// (a tight contact shadow plus a wider ambient one) at low opacity — the
/// standard way to get depth that still looks calm.
///
/// Dark surfaces get almost nothing from a black drop shadow, so there the
/// depth cue is a lifted surface colour plus a border; keep shadows minimal.
class AppElevation {
  AppElevation._();

  static const List<BoxShadow> none = <BoxShadow>[];

  static const List<BoxShadow> _light1 = [
    BoxShadow(color: Color(0x0A101828), blurRadius: 2, offset: Offset(0, 1)),
    BoxShadow(color: Color(0x0F101828), blurRadius: 3, offset: Offset(0, 1)),
  ];
  static const List<BoxShadow> _light2 = [
    BoxShadow(color: Color(0x0D101828), blurRadius: 4, offset: Offset(0, 2)),
    BoxShadow(color: Color(0x14101828), blurRadius: 10, offset: Offset(0, 4), spreadRadius: -2),
  ];
  static const List<BoxShadow> _light3 = [
    BoxShadow(color: Color(0x0F101828), blurRadius: 8, offset: Offset(0, 4), spreadRadius: -2),
    BoxShadow(color: Color(0x1A101828), blurRadius: 24, offset: Offset(0, 12), spreadRadius: -4),
  ];

  static const List<BoxShadow> _dark1 = [
    BoxShadow(color: Color(0x40000000), blurRadius: 3, offset: Offset(0, 1)),
  ];
  static const List<BoxShadow> _dark2 = [
    BoxShadow(color: Color(0x4D000000), blurRadius: 10, offset: Offset(0, 4), spreadRadius: -2),
  ];
  static const List<BoxShadow> _dark3 = [
    BoxShadow(color: Color(0x59000000), blurRadius: 24, offset: Offset(0, 12), spreadRadius: -4),
  ];

  /// Resting elevation for cards and list tiles.
  static List<BoxShadow> level1(Brightness b) =>
      b == Brightness.light ? _light1 : _dark1;

  /// Hovered/pressed cards, sticky bars, raised chips.
  static List<BoxShadow> level2(Brightness b) =>
      b == Brightness.light ? _light2 : _dark2;

  /// Dialogs, sheets, menus, FABs.
  static List<BoxShadow> level3(Brightness b) =>
      b == Brightness.light ? _light3 : _dark3;

  /// Convenience for widgets that already have a [BuildContext].
  static List<BoxShadow> of(BuildContext context, {int level = 1}) {
    final b = Theme.of(context).brightness;
    return switch (level) {
      0 => none,
      2 => level2(b),
      3 => level3(b),
      _ => level1(b),
    };
  }
}

class AppMotion {
  AppMotion._();
  static const Duration instant = Duration(milliseconds: 90);
  static const Duration fast    = Duration(milliseconds: 180);
  static const Duration normal  = Duration(milliseconds: 280);
  static const Duration slow    = Duration(milliseconds: 420);

  static const Curve curveOut   = Curves.easeOutExpo;
  static const Curve curveInOut = Curves.easeInOutCubic;
  static const Curve spring     = Curves.easeOutBack;

  /// Material 3 "emphasized" easing — the default for page-level motion.
  static const Curve emphasized = Cubic(0.2, 0.0, 0.0, 1.0);

  /// True when the platform asks for reduced motion; skip decorative animation.
  static bool reduced(BuildContext context) =>
      MediaQuery.maybeDisableAnimationsOf(context) ?? false;
}

/// Typography scale.
///
/// `AppTheme` builds `ThemeData.textTheme` from these, so
/// `Theme.of(context).textTheme` and `AppTextStyles` are the same scale —
/// previously they were defined independently and disagreed.
///
/// Sizes/weights carry no colour so each widget applies its own.
class AppTextStyles {
  AppTextStyles._();

  // Display — negative tracking is what stops large text looking amateurish.
  static const TextStyle displayLg = TextStyle(fontFamily: 'Poppins', fontSize: 30, fontWeight: FontWeight.w600, height: 1.18, letterSpacing: 0);
  static const TextStyle displayMd = TextStyle(fontFamily: 'Poppins', fontSize: 24, fontWeight: FontWeight.w600, height: 1.22, letterSpacing: 0);

  // Headings
  static const TextStyle headingLg = TextStyle(fontFamily: 'Poppins', fontSize: 20, fontWeight: FontWeight.w600, height: 1.3, letterSpacing: 0);
  static const TextStyle titleLg   = TextStyle(fontFamily: 'Poppins', fontSize: 18, fontWeight: FontWeight.w600, height: 1.35, letterSpacing: 0);
  static const TextStyle headingMd = TextStyle(fontFamily: 'Poppins', fontSize: 16, fontWeight: FontWeight.w600, height: 1.35, letterSpacing: 0);
  static const TextStyle headingSm = TextStyle(fontFamily: 'Inter', fontSize: 14, fontWeight: FontWeight.w600, height: 1.4);

  // Body
  static const TextStyle bodyLg = TextStyle(fontFamily: 'Inter', fontSize: 15, fontWeight: FontWeight.w400, height: 1.55);
  static const TextStyle bodyMd = TextStyle(fontFamily: 'Inter', fontSize: 14, fontWeight: FontWeight.w400, height: 1.55);
  static const TextStyle bodySm = TextStyle(fontFamily: 'Inter', fontSize: 13, fontWeight: FontWeight.w400, height: 1.5);

  // Labels
  static const TextStyle labelMd = TextStyle(fontFamily: 'Inter', fontSize: 12, fontWeight: FontWeight.w500, height: 1.3);
  static const TextStyle labelSm = TextStyle(fontFamily: 'Inter', fontSize: 12, fontWeight: FontWeight.w500, height: 1.2, letterSpacing: 0);

  /// Uppercase section eyebrows — nav group headers ("OVERVIEW"), stat labels
  /// ("TREND"). Wide tracking is what makes small caps legible.
  static const TextStyle overline = TextStyle(fontFamily: 'Inter', fontSize: 12, fontWeight: FontWeight.w700, height: 1.2, letterSpacing: 0);

  static const TextStyle mono = TextStyle(fontSize: 13, fontFamily: 'monospace', height: 1.5);
}

/// Common gradients reused across login, hero headers, and cards.
class AppGradients {
  AppGradients._();

  static const LinearGradient brand = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [AppColors.brand500, AppColors.brand600],
  );

  // Deeper hero gradient: teal → violet
  static const LinearGradient hero = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [AppColors.brand500, AppColors.sales500],
  );

  // Aurora signature gradient (brand → violet → green) for hero/brand moments.
  static const LinearGradient aurora = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [AppColors.brand500, AppColors.sales500, AppColors.medicalGreen],
    stops: [0.0, 0.46, 1.0],
  );

  // Subtle surface gradient for elevated cards
  static const LinearGradient elevated = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [AppColors.brand50, AppColors.bgLight],
  );

  // Violet gradient for sales/POB features
  static const LinearGradient sales = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [AppColors.sales500, AppColors.sales600],
  );

  static const LinearGradient medical = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [AppColors.brand600, AppColors.info, AppColors.medicalGreen],
    stops: [0.0, 0.56, 1.0],
  );

  // --- Borderless surface fills -------------------------------------------
  // Separation for cards now comes from a subtle fill gradient + soft shadow
  // instead of a 1px border. Brightness-aware so dark cards lift off the page
  // via a raised surface tint rather than a stroke.

  /// Resting card fill — a near-flat vertical wash that catches light at the
  /// top edge so the card reads as a distinct surface without an outline.
  static LinearGradient cardFill(Brightness b) => b == Brightness.light
      ? const LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFFFFFFFF), Color(0xFFFBFCFE)],
        )
      : const LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFF202435), Color(0xFF1A1D2B)],
        );

  /// Elevated / hero card fill — a brand-tinted diagonal wash for summary and
  /// featured cards.
  static LinearGradient cardElevated(Brightness b) => b == Brightness.light
      ? const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFFF3F7FF), Color(0xFFEAF1FB)],
        )
      : const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFF262B3D), Color(0xFF1F2334)],
        );

  /// Tonal fill for KPI cards, chips and badges — a soft two-stop wash of any
  /// accent colour. Replaces `color.withValues(...)` flat fills + borders.
  static LinearGradient tonal(Color c, Brightness b) => LinearGradient(
        begin: Alignment.topLeft,
        end: Alignment.bottomRight,
        colors: b == Brightness.light
            ? [c.withValues(alpha: 0.16), c.withValues(alpha: 0.05)]
            : [c.withValues(alpha: 0.30), c.withValues(alpha: 0.12)],
      );
}

/// Responsive breakpoints.
///
/// Width thresholds that pair with [ResponsiveContext] so screens adapt to
/// phone / tablet-portrait / tablet-landscape instead of only phone/desktop.
class AppBreakpoints {
  AppBreakpoints._();

  /// Below this the device is a phone.
  static const double compact = 600;

  /// Upper bound of tablet-portrait / lower bound of the expanded layout.
  static const double medium = 840;

  /// Large tablet in landscape / desktop.
  static const double expanded = 1240;
}

/// Device form-factor class derived from width *and* orientation, so an iPad
/// held upright reads as tablet-portrait rather than an oversized phone.
enum DeviceClass { mobile, tabletPortrait, tabletLandscape }

extension ResponsiveContext on BuildContext {
  double get screenWidth => MediaQuery.sizeOf(this).width;
  double get screenHeight => MediaQuery.sizeOf(this).height;
  Orientation get deviceOrientation => MediaQuery.orientationOf(this);

  DeviceClass get deviceClass {
    final w = screenWidth;
    if (w < AppBreakpoints.compact) return DeviceClass.mobile;
    if (deviceOrientation == Orientation.landscape || w >= AppBreakpoints.medium) {
      return DeviceClass.tabletLandscape;
    }
    return DeviceClass.tabletPortrait;
  }

  bool get isMobile => deviceClass == DeviceClass.mobile;
  bool get isTabletPortrait => deviceClass == DeviceClass.tabletPortrait;
  bool get isTabletLandscape => deviceClass == DeviceClass.tabletLandscape;

  /// True on phone-width viewports — the common guard for stacking layouts,
  /// tightening padding and wrapping rows.
  bool get isCompact => screenWidth < AppBreakpoints.compact;

  /// Pick a value per device class, cascading landscape → portrait → mobile.
  T responsive<T>({required T mobile, T? tabletPortrait, T? tabletLandscape}) {
    switch (deviceClass) {
      case DeviceClass.mobile:
        return mobile;
      case DeviceClass.tabletPortrait:
        return tabletPortrait ?? mobile;
      case DeviceClass.tabletLandscape:
        return tabletLandscape ?? tabletPortrait ?? mobile;
    }
  }
}
