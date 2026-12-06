import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/tokens.dart';

class AiOnboardingScreen extends ConsumerStatefulWidget {
  const AiOnboardingScreen({super.key});
  @override
  ConsumerState<AiOnboardingScreen> createState() => _AiOnboardingScreenState();
}

class _AiOnboardingScreenState extends ConsumerState<AiOnboardingScreen> {
  final _controller = PageController();
  int _page = 0;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _skip() => context.go('/dashboard');

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Align(
              alignment: Alignment.topRight,
              child: TextButton(onPressed: _skip, child: const Text('Skip, set up later')),
            ),
            Expanded(
              child: PageView(
                controller: _controller,
                onPageChanged: (i) => setState(() => _page = i),
                children: const [
                  _OnboardingPage(
                    icon: Icons.psychology_alt,
                    title: 'Your AI, on your phone',
                    body: 'Avenza AI works without internet. Everything runs on your phone, and your data stays private. One-time download.',
                  ),
                  _OnboardingPage(
                    icon: Icons.auto_awesome,
                    title: 'What AI can do for you',
                    bullets: [
                      ('🎙️', 'Voice notes → structured visit notes'),
                      ('🎤', 'Meeting recorder → key points & action items'),
                      ('📋', 'Daily brief → personalized morning summary'),
                      ('💊', 'Visit prep → doctor-specific talking points'),
                      ('🧾', 'Expense OCR → auto-fill from receipts'),
                    ],
                  ),
                  _OnboardingPage(
                    icon: Icons.download_for_offline,
                    title: 'Pick your Avenza AI pack',
                    body: 'On the next screen, the best pack for your phone is marked Recommended and listed first.',
                  ),
                ],
              ),
            ),
            _Dots(count: 3, index: _page),
            const SizedBox(height: AppSpacing.lg),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: () {
                    if (_page < 2) {
                      _controller.nextPage(duration: const Duration(milliseconds: 280), curve: Curves.easeOutCubic);
                    } else {
                      context.go('/ai/setup');
                    }
                  },
                  child: Text(_page < 2 ? 'Next' : 'Set up AI'),
                ),
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
          ],
        ),
      ),
    );
  }
}

class _OnboardingPage extends StatelessWidget {
  const _OnboardingPage({required this.icon, required this.title, this.body, this.bullets});
  final IconData icon;
  final String title;
  final String? body;
  final List<(String, String)>? bullets;
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 96,
            height: 96,
            decoration: BoxDecoration(
              gradient: AppGradients.brand,
              borderRadius: BorderRadius.circular(AppRadius.xl),
            ),
            alignment: Alignment.center,
            child: Icon(icon, color: Colors.white, size: 48),
          ),
          const SizedBox(height: AppSpacing.lg),
          Text(title, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
          const SizedBox(height: AppSpacing.md),
          if (body != null)
            Text(body!, style: AppTextStyles.bodyLg.copyWith(color: Theme.of(context).colorScheme.onSurface)),
          if (bullets != null)
            ...bullets!.map((b) => Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(b.$1, style: const TextStyle(fontSize: 22)),
                    const SizedBox(width: 12),
                    Expanded(child: Text(b.$2, style: const TextStyle(fontSize: 14.5, height: 1.4))),
                  ]),
                )),
        ],
      ),
    );
  }
}

class _Dots extends StatelessWidget {
  const _Dots({required this.count, required this.index});
  final int count;
  final int index;
  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: List.generate(
        count,
        (i) => AnimatedContainer(
          duration: const Duration(milliseconds: 240),
          margin: const EdgeInsets.symmetric(horizontal: 4),
          width: i == index ? 22 : 8,
          height: 8,
          decoration: BoxDecoration(
            color: i == index ? AppColors.brand500 : Theme.of(context).colorScheme.outlineVariant,
            borderRadius: BorderRadius.circular(99),
          ),
        ),
      ),
    );
  }
}
