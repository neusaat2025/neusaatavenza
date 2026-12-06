import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';

import '../../core/notifications/notifications_service.dart';
import '../../core/router/app_router.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_button.dart';
import 'onboarding_controller.dart';

/// C1 — first-run guided onboarding.
///
/// Plain-language welcome + permission pre-prompts so a layman field rep
/// understands *why* the app asks for location and notifications before the
/// OS dialog appears. Shown once per install, then never again.
class OnboardingScreen extends ConsumerStatefulWidget {
  const OnboardingScreen({super.key});

  @override
  ConsumerState<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends ConsumerState<OnboardingScreen> {
  final _pageCtrl = PageController();
  int _step = 0;
  bool _busy = false;

  static const _pages = <_OnboardingPage>[
    _OnboardingPage(
      icon: Icons.waving_hand_outlined,
      title: 'Welcome to Neusaat Avenza',
      body:
          'Your daily companion for doctor visits, samples, expenses and reports — '
          'all in one place, even when you are offline.',
      cta: 'Get started',
    ),
    _OnboardingPage(
      icon: Icons.location_on_outlined,
      title: 'Location helps verify your visits',
      body:
          'We use your location only while you check in at a clinic, so your visits '
          'are confirmed automatically. You never have to mark attendance by hand.',
      cta: 'Allow location',
      permission: _OnboardingPermission.location,
    ),
    _OnboardingPage(
      icon: Icons.notifications_active_outlined,
      title: 'Stay on top of your day',
      body:
          'Get reminders for planned visits, approvals and important updates from '
          'your manager. You can change this anytime in settings.',
      cta: 'Allow notifications',
      permission: _OnboardingPermission.notifications,
    ),
    _OnboardingPage(
      icon: Icons.check_circle_outline,
      title: 'You are all set',
      body:
          'That is it! When you log your first visit, we will ask for camera access '
          'so you can capture a quick selfie at the clinic.',
      cta: 'Start using Neusaat Avenza',
    ),
  ];

  bool get _isLast => _step == _pages.length - 1;

  Future<void> _next() async {
    final page = _pages[_step];
    if (page.permission != null) {
      setState(() => _busy = true);
      await _request(page.permission!);
      if (!mounted) return;
      setState(() => _busy = false);
    }
    if (_isLast) {
      await _finish();
    } else {
      setState(() => _step++);
      _pageCtrl.animateToPage(
        _step,
        duration: AppMotion.normal,
        curve: AppMotion.curveOut,
      );
    }
  }

  Future<void> _request(_OnboardingPermission p) async {
    try {
      switch (p) {
        case _OnboardingPermission.location:
          var perm = await Geolocator.checkPermission();
          if (perm == LocationPermission.denied) {
            perm = await Geolocator.requestPermission();
          }
          break;
        case _OnboardingPermission.notifications:
          await ref.read(notificationsServiceProvider).init();
          break;
      }
    } catch (_) {
      // Permission flows are best-effort here; the app re-requests at the
      // point of use, so a denial now is not fatal.
    }
  }

  Future<void> _finish() async {
    await ref.read(onboardingControllerProvider.notifier).complete();
    if (!mounted) return;
    context.go(AppRoutes.dashboard);
  }

  Future<void> _skip() => _finish();

  @override
  void dispose() {
    _pageCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Align(
              alignment: Alignment.centerRight,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm),
                child: TextButton(
                  onPressed: _busy ? null : _skip,
                  child: const Text('Skip'),
                ),
              ),
            ),
            Expanded(
              child: PageView.builder(
                controller: _pageCtrl,
                physics: const NeverScrollableScrollPhysics(),
                itemCount: _pages.length,
                itemBuilder: (context, i) => _OnboardingPageView(page: _pages[i]),
              ),
            ),
            _Dots(count: _pages.length, active: _step),
            const SizedBox(height: AppSpacing.lg),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg,
                0,
                AppSpacing.lg,
                AppSpacing.lg,
              ),
              child: PrButton(
                _pages[_step].cta,
                onPressed: _busy ? null : _next,
                loading: _busy,
                fullWidth: true,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OnboardingPageView extends StatelessWidget {
  const _OnboardingPageView({required this.page});
  final _OnboardingPage page;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).textTheme.bodyMedium?.color;
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 680),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
          child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Container(
            width: 104,
            height: 104,
            decoration: BoxDecoration(
              gradient: AppGradients.brand,
              borderRadius: BorderRadius.circular(AppRadius.xl),
            ),
            child: Icon(page.icon, color: Colors.white, size: 48),
          ).animate(key: ValueKey(page.title)).fadeIn(duration: 400.ms).scale(
                begin: const Offset(0.85, 0.85),
                end: const Offset(1, 1),
                curve: AppMotion.spring,
              ),
          const SizedBox(height: AppSpacing.xl),
          Text(
            page.title,
            textAlign: TextAlign.center,
            style: AppTextStyles.displayMd,
          ).animate(key: ValueKey('${page.title}-t')).fadeIn(delay: 80.ms, duration: 400.ms),
          const SizedBox(height: AppSpacing.md),
          Text(
            page.body,
            textAlign: TextAlign.center,
            style: AppTextStyles.bodyLg.copyWith(color: muted),
          ).animate(key: ValueKey('${page.title}-b')).fadeIn(delay: 140.ms, duration: 400.ms),
        ],
          ),
        ),
      ),
    );
  }
}

class _Dots extends StatelessWidget {
  const _Dots({required this.count, required this.active});
  final int count;
  final int active;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: List.generate(count, (i) {
        final on = i == active;
        return AnimatedContainer(
          duration: AppMotion.fast,
          margin: const EdgeInsets.symmetric(horizontal: 4),
          width: on ? 22 : 8,
          height: 8,
          decoration: BoxDecoration(
            color: on ? AppColors.brand500 : AppColors.borderLight,
            borderRadius: BorderRadius.circular(AppRadius.full),
          ),
        );
      }),
    );
  }
}

enum _OnboardingPermission { location, notifications }

class _OnboardingPage {
  const _OnboardingPage({
    required this.icon,
    required this.title,
    required this.body,
    required this.cta,
    this.permission,
  });

  final IconData icon;
  final String title;
  final String body;
  final String cta;
  final _OnboardingPermission? permission;
}
