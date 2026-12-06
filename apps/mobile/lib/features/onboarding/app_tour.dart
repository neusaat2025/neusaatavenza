import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/theme/tokens.dart';

/// Lightweight 5-step in-app tour. Renders a translucent overlay with a
/// dialog-card and "Next/Skip" controls. Persists `tour_completed` flag.
class AppTour {
  static const _flag = 'tour_completed_v1';

  static Future<bool> hasCompleted() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_flag) ?? false;
  }

  static Future<void> markCompleted() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_flag, true);
  }

  static Future<void> resetForDemo() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_flag);
  }

  static const _steps = <_TourStep>[
    _TourStep(
      title: 'Welcome to Neusaat Avenza',
      body: 'Your offline-first daily companion for field visits.',
      icon: Icons.waving_hand_outlined,
    ),
    _TourStep(
      title: 'Plan your day',
      body: 'The Planner picks the best 6 doctors and routes them by proximity.',
      icon: Icons.event_note_outlined,
    ),
    _TourStep(
      title: 'Quick log in 30s',
      body: 'Long-press the + button to log a visit fast. AI fills the DCR for you.',
      icon: Icons.bolt_outlined,
    ),
    _TourStep(
      title: 'Stay on streak',
      body: 'Daily activity builds streaks and points. Milestones unlock badges.',
      icon: Icons.local_fire_department_outlined,
    ),
    _TourStep(
      title: 'Work offline',
      body: 'Everything works without internet. Changes sync automatically.',
      icon: Icons.cloud_off_outlined,
    ),
  ];

  static Future<void> showIfFirstRun(BuildContext context) async {
    if (await hasCompleted()) return;
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const _TourDialog(),
    );
    await markCompleted();
  }
}

class _TourStep {
  const _TourStep({required this.title, required this.body, required this.icon});
  final String title;
  final String body;
  final IconData icon;
}

class _TourDialog extends StatefulWidget {
  const _TourDialog();
  @override
  State<_TourDialog> createState() => _TourDialogState();
}

class _TourDialogState extends State<_TourDialog> {
  int _i = 0;
  @override
  Widget build(BuildContext context) {
    final step = AppTour._steps[_i];
    final isLast = _i == AppTour._steps.length - 1;
    return Dialog(
      backgroundColor: Theme.of(context).cardColor,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.xl)),
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 72,
              height: 72,
              decoration: const BoxDecoration(gradient: AppGradients.brand, shape: BoxShape.circle),
              child: Icon(step.icon, color: Colors.white, size: 36),
            ),
            const SizedBox(height: AppSpacing.md),
            Text(step.title,
                style: AppTextStyles.titleLg),
            const SizedBox(height: 6),
            Text(step.body,
                textAlign: TextAlign.center,
                style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, height: 1.4)),
            const SizedBox(height: AppSpacing.md),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                for (var i = 0; i < AppTour._steps.length; i++)
                  AnimatedContainer(
                    duration: const Duration(milliseconds: 200),
                    margin: const EdgeInsets.symmetric(horizontal: 3),
                    width: i == _i ? 18 : 8,
                    height: 8,
                    decoration: BoxDecoration(
                      color: i == _i ? AppColors.brand500 : Theme.of(context).dividerColor,
                      borderRadius: BorderRadius.circular(4),
                    ),
                  ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text('Skip'),
                ),
                const Spacer(),
                FilledButton(
                  onPressed: () {
                    if (isLast) {
                      Navigator.of(context).pop();
                    } else {
                      setState(() => _i++);
                    }
                  },
                  child: Text(isLast ? 'Get started' : 'Next'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
