import 'package:flutter/material.dart';

import '../preferences/app_preferences.dart';
import 'tokens.dart';

class AppTheme {
  AppTheme._();

  static ThemeData light({AppDensity density = AppDensity.comfortable}) => _build(
        brightness: Brightness.light,
        density: density,
        bg: AppColors.bgLight,
        surface: AppColors.bgCardLight,
        surfaceLow: AppColors.bgLight,
        surfaceHigh: AppColors.bgElevated,
        surfaceSunken: AppColors.surfaceSunken,
        border: AppColors.borderLight,
        borderStrong: AppColors.borderMed,
        textPrimary: AppColors.textPrimaryLight,
        textSecondary: AppColors.textSecondaryLight,
        textMuted: AppColors.textMutedLight,
      );

  static ThemeData dark({AppDensity density = AppDensity.comfortable}) => _build(
        brightness: Brightness.dark,
        density: density,
        bg: AppColors.bgDark,
        surface: AppColors.surfaceDark,
        surfaceLow: AppColors.surfaceSunkenDark,
        surfaceHigh: AppColors.surfaceRaisedDark,
        surfaceSunken: AppColors.surfaceSunkenDark,
        border: AppColors.borderDark,
        borderStrong: AppColors.borderDark,
        textPrimary: AppColors.textPrimaryDark,
        textSecondary: AppColors.textSecondaryDark,
        textMuted: AppColors.textMutedDark,
      );

  /// Display face. Paired with Inter (the body face set on `ThemeData`) — a
  /// geometric display over a neutral UI face is what gives the type scale its
  /// hierarchy. Applied to the largest sizes only; anything at body size or
  /// below stays Inter, which is the more legible of the two at small sizes.
  static const String _displayFamily = 'Poppins';

  /// Material `TextTheme` built from [AppTextStyles] so the two scales are one.
  /// Previously `AppTextStyles` and `ThemeData.textTheme` were defined
  /// independently and disagreed, which is why screens drifted into inline
  /// `TextStyle(...)`.
  static TextTheme _textTheme(Color primary, Color secondary) {
    return const TextTheme(
      displayLarge:   AppTextStyles.displayLg,
      displayMedium:  AppTextStyles.displayMd,
      displaySmall:   AppTextStyles.headingLg,
      headlineLarge:  AppTextStyles.displayMd,
      headlineMedium: AppTextStyles.headingLg,
      headlineSmall:  AppTextStyles.titleLg,
      titleLarge:     AppTextStyles.titleLg,
      titleMedium:    AppTextStyles.headingMd,
      titleSmall:     AppTextStyles.headingSm,
      bodyLarge:      AppTextStyles.bodyLg,
      bodyMedium:     AppTextStyles.bodyMd,
      bodySmall:      AppTextStyles.bodySm,
      labelLarge:     AppTextStyles.headingSm,
      labelMedium:    AppTextStyles.labelMd,
      labelSmall:     AppTextStyles.labelSm,
    ).apply(bodyColor: primary, displayColor: primary).copyWith(
      // Display/headline slots take Poppins; the rest inherit Inter.
      displayLarge:   AppTextStyles.displayLg.copyWith(fontFamily: _displayFamily, color: primary),
      displayMedium:  AppTextStyles.displayMd.copyWith(fontFamily: _displayFamily, color: primary),
      displaySmall:   AppTextStyles.headingLg.copyWith(fontFamily: _displayFamily, color: primary),
      headlineLarge:  AppTextStyles.displayMd.copyWith(fontFamily: _displayFamily, color: primary),
      headlineMedium: AppTextStyles.headingLg.copyWith(fontFamily: _displayFamily, color: primary),
    );
  }

  static ThemeData _build({
    required Brightness brightness,
    required AppDensity density,
    required Color bg,
    required Color surface,
    required Color surfaceLow,
    required Color surfaceHigh,
    required Color surfaceSunken,
    required Color border,
    required Color borderStrong,
    required Color textPrimary,
    required Color textSecondary,
    required Color textMuted,
  }) {
    final isLight = brightness == Brightness.light;
    final base = ThemeData(brightness: brightness, useMaterial3: true, fontFamily: 'Inter');

    final textTheme = _textTheme(textPrimary, textSecondary).apply(
      bodyColor: textPrimary,
      displayColor: textPrimary,
    );

    // Every M3 role is set explicitly. Leaving them to the default constructor
    // meant tonal surfaces resolved against Flutter's stock blue seed and
    // quietly clashed with the brand.
    final colorScheme = ColorScheme(
      brightness: brightness,
      primary: AppColors.brand500,
      onPrimary: Colors.white,
      primaryContainer: isLight ? AppColors.brand50 : AppColors.brand700,
      onPrimaryContainer: isLight ? AppColors.brand700 : AppColors.brand50,
      secondary: AppColors.sales500,
      onSecondary: Colors.white,
      secondaryContainer: isLight ? AppColors.sales50 : AppColors.sales600,
      onSecondaryContainer: isLight ? AppColors.sales600 : AppColors.sales50,
      tertiary: AppColors.violet500,
      onTertiary: Colors.white,
      tertiaryContainer: isLight ? AppColors.violet50 : AppColors.violet500,
      onTertiaryContainer: isLight ? AppColors.violet500 : AppColors.violet50,
      error: AppColors.danger,
      onError: Colors.white,
      errorContainer: isLight ? AppColors.dangerLight : AppColors.danger,
      onErrorContainer: isLight ? AppColors.danger : AppColors.dangerLight,
      surface: surface,
      onSurface: textPrimary,
      onSurfaceVariant: textSecondary,
      surfaceContainerLowest: isLight ? Colors.white : AppColors.bgDark,
      surfaceContainerLow: surfaceLow,
      surfaceContainer: isLight ? AppColors.bgLight : AppColors.surfaceDark,
      surfaceContainerHigh: surfaceHigh,
      surfaceContainerHighest: surfaceHigh,
      surfaceDim: isLight ? AppColors.surfaceSunken : AppColors.bgDark,
      surfaceBright: isLight ? Colors.white : AppColors.surfaceRaisedDark,
      outline: borderStrong,
      outlineVariant: border,
      inverseSurface: isLight ? AppColors.textPrimaryLight : AppColors.bgCardLight,
      onInverseSurface: isLight ? Colors.white : AppColors.textPrimaryLight,
      inversePrimary: isLight ? AppColors.brand100 : AppColors.brand500,
      shadow: Colors.black,
      scrim: Colors.black,
    );

    return base.copyWith(
      scaffoldBackgroundColor: bg,
      canvasColor: bg,
      focusColor: AppColors.brand500.withValues(alpha: 0.16),
      hoverColor: AppColors.brand500.withValues(alpha: 0.06),
      highlightColor: AppColors.brand500.withValues(alpha: 0.08),
      disabledColor: textMuted.withValues(alpha: 0.48),
      colorScheme: colorScheme,
      textTheme: textTheme,
      // Wires the density preference that app_preferences.dart already
      // persists and settings_screen.dart already toggles — it was a no-op.
      visualDensity: density == AppDensity.compact
          ? VisualDensity.compact
          : VisualDensity.standard,
      splashFactory: InkSparkle.splashFactory,
      appBarTheme: AppBarTheme(
        backgroundColor: surface,
        foregroundColor: textPrimary,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        shadowColor: Colors.transparent,
        centerTitle: false,
        toolbarHeight: 68,
        titleSpacing: AppSpacing.lg,
        titleTextStyle: textTheme.titleLarge,
        iconTheme: IconThemeData(color: textSecondary, size: 22),
      ),
      // Raw `Card` widgets (still ~180 call sites) get the same resting depth
      // as PrCard, so the app doesn't read as half-flat. Borderless: depth is
      // a soft shadow + surface fill contrast, not a 1px stroke.
      cardTheme: CardThemeData(
        elevation: 1,
        color: surface,
        margin: EdgeInsets.zero,
        surfaceTintColor: Colors.transparent,
        shadowColor: isLight ? const Color(0x33101828) : Colors.black,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.lg),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: isLight ? surfaceSunken : surfaceSunken,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: AppSpacing.lg,
          vertical: AppSpacing.md + 2,
        ),
        labelStyle: AppTextStyles.bodyMd.copyWith(color: textSecondary),
        floatingLabelStyle: AppTextStyles.labelMd.copyWith(color: AppColors.brand500),
        hintStyle: AppTextStyles.bodyMd.copyWith(color: textMuted),
        helperStyle: AppTextStyles.labelSm.copyWith(color: textMuted),
        errorStyle: AppTextStyles.labelSm.copyWith(color: AppColors.danger),
        prefixIconColor: textMuted,
        suffixIconColor: textMuted,
        // Borderless at rest — the filled surface defines the field. Focus and
        // error still draw a stroke for affordance and accessibility.
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.sm),
          borderSide: BorderSide.none,
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.sm),
          borderSide: BorderSide.none,
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.sm),
          borderSide: const BorderSide(color: AppColors.brand500, width: 2),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.sm),
          borderSide: const BorderSide(color: AppColors.danger, width: 1.5),
        ),
        focusedErrorBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadius.sm),
          borderSide: const BorderSide(color: AppColors.danger, width: 2),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: AppColors.brand500,
          foregroundColor: Colors.white,
          disabledBackgroundColor: isLight ? AppColors.borderLight : AppColors.borderDark,
          disabledForegroundColor: textMuted,
          elevation: 0,
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl, vertical: AppSpacing.lg - 2),
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
          textStyle: AppTextStyles.headingSm,
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: AppColors.brand500,
          foregroundColor: Colors.white,
          elevation: 0,
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl, vertical: AppSpacing.lg - 2),
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
          textStyle: AppTextStyles.headingSm,
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: isLight ? AppColors.brand600 : AppColors.brand500,
          side: BorderSide(color: borderStrong),
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl, vertical: AppSpacing.lg - 2),
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
          textStyle: AppTextStyles.headingSm,
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: isLight ? AppColors.brand600 : AppColors.brand500,
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.sm)),
          textStyle: AppTextStyles.headingSm,
        ),
      ),
      iconButtonTheme: IconButtonThemeData(
        style: IconButton.styleFrom(
          foregroundColor: textSecondary,
          highlightColor: AppColors.brand500.withValues(alpha: 0.08),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.sm)),
        ),
      ),
      floatingActionButtonTheme: FloatingActionButtonThemeData(
        backgroundColor: AppColors.brand500,
        foregroundColor: Colors.white,
        elevation: 3,
        focusElevation: 4,
        hoverElevation: 4,
        highlightElevation: 2,
        extendedTextStyle: AppTextStyles.headingSm.copyWith(color: Colors.white),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.lg)),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: surface,
        indicatorColor: isLight ? AppColors.brand50 : AppColors.brand700,
        indicatorShape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
        height: 72,
        labelTextStyle: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return AppTextStyles.labelSm.copyWith(
            fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
            color: selected ? AppColors.brand500 : textMuted,
          );
        }),
        iconTheme: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return IconThemeData(
            color: selected ? (isLight ? AppColors.brand600 : Colors.white) : textMuted,
            size: 24,
          );
        }),
        elevation: 0,
        shadowColor: Colors.transparent,
        surfaceTintColor: Colors.transparent,
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
      ),
      navigationRailTheme: NavigationRailThemeData(
        backgroundColor: surface,
        indicatorColor: isLight ? AppColors.brand50 : AppColors.brand700,
        indicatorShape: const StadiumBorder(),
        selectedIconTheme: IconThemeData(color: isLight ? AppColors.brand600 : Colors.white, size: 22),
        unselectedIconTheme: IconThemeData(color: textMuted, size: 22),
        selectedLabelTextStyle: AppTextStyles.headingSm.copyWith(color: AppColors.brand600),
        unselectedLabelTextStyle: AppTextStyles.bodySm.copyWith(color: textSecondary),
      ),
      drawerTheme: DrawerThemeData(
        backgroundColor: isLight ? AppColors.navLight : AppColors.navDark,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.horizontal(right: Radius.circular(AppRadius.xxl)),
        ),
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: surface,
        surfaceTintColor: Colors.transparent,
        elevation: 3,
        shadowColor: Colors.black.withValues(alpha: 0.22),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        textStyle: AppTextStyles.bodyMd.copyWith(color: textPrimary),
      ),
      menuTheme: MenuThemeData(
        style: MenuStyle(
          backgroundColor: WidgetStatePropertyAll(surface),
          surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
          elevation: const WidgetStatePropertyAll(3),
          shadowColor: WidgetStatePropertyAll(Colors.black.withValues(alpha: 0.22)),
          shape: WidgetStatePropertyAll(
            RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
          ),
        ),
      ),
      dropdownMenuTheme: DropdownMenuThemeData(
        textStyle: AppTextStyles.bodyMd.copyWith(color: textPrimary),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: surfaceSunken,
          border: OutlineInputBorder(borderRadius: BorderRadius.circular(AppRadius.sm), borderSide: BorderSide.none),
        ),
      ),
      dataTableTheme: DataTableThemeData(
        headingRowColor: WidgetStatePropertyAll(isLight ? AppColors.bgElevated : AppColors.surfaceSunkenDark),
        headingTextStyle: AppTextStyles.labelMd.copyWith(color: textSecondary, fontWeight: FontWeight.w700),
        dataTextStyle: AppTextStyles.bodyMd.copyWith(color: textPrimary),
        dividerThickness: 1,
        decoration: BoxDecoration(
          color: surface,
          borderRadius: BorderRadius.circular(AppRadius.lg),
          boxShadow: AppElevation.level1(brightness),
        ),
      ),
      dividerTheme: DividerThemeData(color: border, space: 1, thickness: 1),
      dialogTheme: DialogThemeData(
        backgroundColor: surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.xl)),
        elevation: 0,
        titleTextStyle: AppTextStyles.headingLg.copyWith(color: textPrimary),
        contentTextStyle: AppTextStyles.bodyMd.copyWith(color: textSecondary),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: surface,
        surfaceTintColor: Colors.transparent,
        modalBarrierColor: Colors.black.withValues(alpha: 0.45),
        elevation: 0,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        ),
        dragHandleColor: borderStrong,
        dragHandleSize: const Size(36, 4),
        showDragHandle: true,
      ),
      chipTheme: ChipThemeData(
        backgroundColor: isLight ? AppColors.bgLight : AppColors.surfaceSunkenDark,
        selectedColor: isLight ? AppColors.brand50 : AppColors.brand700,
        checkmarkColor: AppColors.brand600,
        labelStyle: AppTextStyles.labelMd.copyWith(color: textPrimary),
        secondaryLabelStyle: AppTextStyles.labelMd.copyWith(color: AppColors.brand600),
        side: BorderSide.none,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.full)),
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.xs + 2),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: isLight ? AppColors.textPrimaryLight : AppColors.surfaceRaisedDark,
        contentTextStyle: AppTextStyles.bodyMd.copyWith(color: Colors.white),
        actionTextColor: AppColors.brand100,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
        insetPadding: const EdgeInsets.all(AppSpacing.lg),
        elevation: 0,
      ),
      tooltipTheme: TooltipThemeData(
        decoration: BoxDecoration(
          color: isLight ? AppColors.textPrimaryLight : AppColors.surfaceRaisedDark,
          borderRadius: BorderRadius.circular(AppRadius.xs),
        ),
        textStyle: AppTextStyles.labelSm.copyWith(color: Colors.white),
        padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm, vertical: AppSpacing.xs + 2),
        waitDuration: const Duration(milliseconds: 500),
      ),
      tabBarTheme: TabBarThemeData(
        labelColor: AppColors.brand600,
        unselectedLabelColor: textMuted,
        labelStyle: AppTextStyles.headingSm,
        unselectedLabelStyle: AppTextStyles.bodyMd,
        indicatorSize: TabBarIndicatorSize.label,
        dividerColor: border,
        indicator: const UnderlineTabIndicator(
          borderSide: BorderSide(color: AppColors.brand500, width: 2.5),
          insets: EdgeInsets.symmetric(horizontal: AppSpacing.sm),
        ),
      ),
      listTileTheme: ListTileThemeData(
        iconColor: textMuted,
        textColor: textPrimary,
        titleTextStyle: AppTextStyles.bodyLg.copyWith(color: textPrimary, fontWeight: FontWeight.w500),
        subtitleTextStyle: AppTextStyles.bodySm.copyWith(color: textSecondary),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
        contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.xs),
      ),
      progressIndicatorTheme: const ProgressIndicatorThemeData(
        color: AppColors.brand500,
        linearMinHeight: 6,
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith(
          (s) => s.contains(WidgetState.selected) ? Colors.white : (isLight ? Colors.white : AppColors.textMutedDark),
        ),
        trackColor: WidgetStateProperty.resolveWith(
          (s) => s.contains(WidgetState.selected) ? AppColors.brand500 : (isLight ? AppColors.borderMed : AppColors.borderDark),
        ),
        trackOutlineColor: const WidgetStatePropertyAll(Colors.transparent),
      ),
      checkboxTheme: CheckboxThemeData(
        fillColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.selected) ? AppColors.brand500 : Colors.transparent,
        ),
        checkColor: const WidgetStatePropertyAll(Colors.white),
        side: BorderSide(color: borderStrong, width: 1.5),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.xs)),
      ),
      radioTheme: RadioThemeData(
        fillColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.selected) ? AppColors.brand500 : textMuted,
        ),
      ),
      searchBarTheme: SearchBarThemeData(
        backgroundColor: WidgetStatePropertyAll(isLight ? surfaceSunken : surfaceSunken),
        surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
        elevation: const WidgetStatePropertyAll(0),
        side: const WidgetStatePropertyAll(BorderSide.none),
        shape: WidgetStatePropertyAll(RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md))),
        textStyle: WidgetStatePropertyAll(AppTextStyles.bodyMd.copyWith(color: textPrimary)),
        hintStyle: WidgetStatePropertyAll(AppTextStyles.bodyMd.copyWith(color: textMuted)),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: ButtonStyle(
          textStyle: const WidgetStatePropertyAll(AppTextStyles.headingSm),
          shape: WidgetStatePropertyAll(
            RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
          ),
        ),
      ),
      // Only Android is overridden; iOS keeps its platform-default swipe-back
      // transition. Route-level motion is defined in app_router.dart.
      pageTransitionsTheme: const PageTransitionsTheme(
        builders: {
          TargetPlatform.android: FadeForwardsPageTransitionsBuilder(),
        },
      ),
    );
  }
}
