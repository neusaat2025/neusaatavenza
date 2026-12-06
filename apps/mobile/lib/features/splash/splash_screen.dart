import 'package:flutter/material.dart';

import '../../core/config/app_config.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/brand_mark.dart';

/// Branded splash shown while the app restores its session.
///
/// This screen is deliberately *passive*: it starts no work and owns no
/// timers. Bootstrap runs in providers (`authNotifierProvider` restoring the
/// token and re-validating it against `/auth/me`, `onboardingControllerProvider`
/// reading its persisted flag), and the router's `redirect` moves off this
/// route the moment both have resolved. Navigation is therefore driven by
/// actual completion, never by a fixed delay — if restore finishes in 80ms the
/// splash is gone in 80ms.
///
/// The animation below is decorative only. Nothing waits on it, so a slow
/// device never sits on the splash longer than its own initialisation takes.
class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key});

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> with TickerProviderStateMixin {
  /// Runs once: the logo settles into place.
  late final AnimationController _entrance = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 700),
  )..forward();

  late final Animation<double> _fade = CurvedAnimation(
    parent: _entrance,
    curve: const Interval(0, 0.6, curve: Curves.easeOut),
  );

  late final Animation<double> _scale = Tween<double>(begin: 0.82, end: 1).animate(
    CurvedAnimation(parent: _entrance, curve: Curves.easeOutBack),
  );

  late final Animation<double> _textFade = CurvedAnimation(
    parent: _entrance,
    curve: const Interval(0.45, 1, curve: Curves.easeOut),
  );

  @override
  void dispose() {
    _entrance.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    // Matches the native launch window (values/colors.xml,
    // values-night/colors.xml) so the hand-off from the OS splash is seamless.
    final background = isDark ? AppColors.bgDark : Colors.white;

    return Scaffold(
      backgroundColor: background,
      // Pinned to the bottom edge, clear of the logo, and faded in with the
      // app name so the splash still opens on the brand alone.
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.only(bottom: AppSpacing.lg),
          child: FadeTransition(
            opacity: _textFade,
            child: Text(
              AppConfig.poweredBy,
              textAlign: TextAlign.center,
              style: AppTextStyles.labelSm.copyWith(
                color: isDark ? AppColors.textMutedDark : AppColors.textMutedLight,
              ),
            ),
          ),
        ),
      ),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            FadeTransition(
              opacity: _fade,
              child: ScaleTransition(
                scale: _scale,
                child: _AnimatedLogo(isDark: isDark),
              ),
            ),
            const SizedBox(height: AppSpacing.xl),
            FadeTransition(
              opacity: _textFade,
              child: Column(
                children: [
                  Text(
                    AppConfig.appName,
                    style: AppTextStyles.displayMd.copyWith(
                      color: isDark ? Colors.white : AppColors.textPrimaryLight,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.4,
                    ),
                  ),
                  const SizedBox(height: AppSpacing.xs),
                  Text(
                    'Field intelligence suite',
                    style: AppTextStyles.bodySm.copyWith(
                      color: isDark ? AppColors.textMutedDark : AppColors.textMutedLight,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.xxl),
            FadeTransition(
              opacity: _textFade,
              child: SizedBox(
                width: 132,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(AppRadius.full),
                  child: LinearProgressIndicator(
                    minHeight: 3,
                    backgroundColor: (isDark ? Colors.white : AppColors.brand500).withValues(alpha: 0.12),
                    color: AppColors.brand500,
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Edge of the splash's white logo plate.
const double _plate = 128;

/// The animated Neusaat Avenza logo: a glow sweeping along the arrow, so a
/// slow restore still looks alive rather than frozen. The GIF loops on its own
/// (8 frames, 1.2 s), so no controller drives it.
class _AnimatedLogo extends StatelessWidget {
  const _AnimatedLogo({required this.isDark});

  final bool isDark;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: _plate,
      height: _plate,
      decoration: BoxDecoration(
        // The GIF is drawn on white, so it needs a white plate to sit on in
        // dark mode rather than a dark halo around a white square.
        color: Colors.white,
        borderRadius: BorderRadius.circular(AppRadius.xxl),
        boxShadow: AppElevation.level2(isDark ? Brightness.dark : Brightness.light),
      ),
      clipBehavior: Clip.antiAlias,
      child: Padding(
        // Proportional, not a fixed 12dp: the same `kBrandMarkFill` the nav
        // drawer and login header use, so the mark is the same size relative
        // to its plate on every surface and on the launcher.
        padding: const EdgeInsets.all(_plate * (1 - kBrandMarkFill) / 2),
        child: Image.asset(
          kBrandMarkAnimatedAsset,
          fit: BoxFit.contain,
          filterQuality: FilterQuality.medium,
          gaplessPlayback: true,
          // A missing or undecodable GIF falls back to the still mark, and a
          // missing mark to the initials: the launch must never black-hole.
          errorBuilder: (context, _, __) => Image.asset(
            kBrandMarkAsset,
            fit: BoxFit.contain,
            filterQuality: FilterQuality.medium,
            errorBuilder: (context, _, __) => Center(
              child: Text(
                'NA',
                style: AppTextStyles.displayMd.copyWith(
                  color: AppColors.brand600,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
