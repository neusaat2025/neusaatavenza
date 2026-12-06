import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';
import 'avi_character.dart';
import 'avi_model.dart';
import 'employee_hero.dart';

/// Pure presentation. Operational routing and server facts belong to the live
/// adapter, not the animated illustration or its preview fixtures.
class AviHeader extends StatelessWidget {
  const AviHeader({
    super.key,
    required this.presentation,
    required this.onAction,
    required this.onSettings,
    required this.onSpeak,
    this.appearance = AviAppearance.classic,
    this.reducedMotion = false,
    this.hidden = false,
    this.speaking = false,
    this.speechBusy = false,
    this.gestureId,
    this.preview = false,
    this.rich = false,
    this.identity = '',
    this.date = '',
    this.footer,
  });
  final AviPresentation presentation;
  final VoidCallback onAction;
  final VoidCallback onSettings;
  final VoidCallback onSpeak;
  final AviAppearance appearance;
  final bool reducedMotion;
  final bool hidden;
  final bool speaking;
  final bool speechBusy;
  final String? gestureId;
  final bool preview;
  final bool rich;
  final String identity, date;
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    if (rich) {
      return EmployeeHero(
          greeting: presentation.greeting,
          identity: identity,
          date: date,
          footer: footer,
          character: hidden
              ? null
              : AviCharacter(
                  size: const Size(92, 112),
                  appearance: appearance,
                  mood: presentation.mood,
                  progress: presentation.progress,
                  reducedMotion: reducedMotion,
                  speaking: speaking,
                  gestureId: gestureId),
          controls: Row(children: [
            if (!hidden)
              TextButton.icon(
                  onPressed: onSpeak,
                  style: TextButton.styleFrom(
                      foregroundColor: dark
                          ? const Color(0xFFE6F7F6)
                          : const Color(0xFF075962),
                      minimumSize: const Size(48, 48)),
                  icon: Icon(
                      speaking || speechBusy
                          ? Icons.stop_circle_outlined
                          : Icons.volume_up_outlined,
                      size: 18),
                  label: const Text('My brief')),
            IconButton(
                onPressed: onSettings,
                tooltip: 'Customize Avi',
                color: dark ? const Color(0xFFE6F7F6) : const Color(0xFF075962),
                icon: const Icon(Icons.more_horiz)),
          ]));
    }
    if (hidden) {
      return Row(children: [
        Expanded(
            child: Text(presentation.greeting, style: AppTextStyles.headingLg)),
        IconButton(
            onPressed: onSettings,
            tooltip: 'Show or customize Avi',
            icon: const Icon(Icons.tune_rounded)),
      ]);
    }
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(AppRadius.xxl),
        gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: dark
                ? const [Color(0xFF182D33), Color(0xFF202336)]
                : const [
                    Color(0xFFF2F9F6),
                    Color(0xFFEAF2F3),
                    Color(0xFFF1EFF8)
                  ]),
        border: Border.all(
            color: dark ? const Color(0xFF36464D) : const Color(0xFFD6E6E2)),
      ),
      padding: const EdgeInsets.fromLTRB(16, 12, 12, 8),
      child: LayoutBuilder(builder: (context, constraints) {
        final largeText = MediaQuery.textScalerOf(context).scale(14) > 20;
        final tiny = constraints.maxWidth < 300;
        final artWidth = largeText
            ? 58.0
            : tiny
                ? 80.0
                : 92.0;
        final artHeight = largeText ? 78.0 : 102.0;
        return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(children: [
                Icon(Icons.wb_sunny_outlined,
                    size: 15,
                    color: dark ? AppColors.brand200 : AppColors.brand600),
                const SizedBox(width: 6),
                Expanded(
                    child: Text(
                        preview
                            ? 'AVI / DESIGN PREVIEW'
                            : 'WITH YOU, THROUGH THE DAY',
                        style: AppTextStyles.overline.copyWith(
                            fontSize: 10,
                            letterSpacing: 1.3,
                            color: dark
                                ? AppColors.brand200
                                : AppColors.brand700))),
              ]),
              Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
                Expanded(
                    child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                      Text(presentation.greeting,
                          style: AppTextStyles.headingLg.copyWith(
                              fontSize: tiny ? 18 : 20,
                              height: 1.22,
                              color: colors.onSurface)),
                      const SizedBox(height: 8),
                      Text(presentation.message,
                          style: AppTextStyles.bodySm.copyWith(
                              height: 1.45, color: colors.onSurfaceVariant)),
                    ])),
                const SizedBox(width: 4),
                AviCharacter(
                  size: Size(artWidth, artHeight),
                  appearance: appearance,
                  mood: presentation.mood,
                  progress: presentation.progress,
                  reducedMotion: reducedMotion,
                  speaking: speaking,
                  gestureId: gestureId,
                ),
              ]),
              Text(presentation.progressLabel,
                  style: AppTextStyles.labelMd
                      .copyWith(color: colors.onSurfaceVariant)),
              if (presentation.progress != null) ...[
                const SizedBox(height: 5),
                Semantics(
                    label: presentation.progressLabel,
                    child: LinearProgressIndicator(
                      value: presentation.progress!.clamp(0, 1),
                      minHeight: 4,
                      borderRadius: BorderRadius.circular(4),
                      color: AppColors.brand500,
                      backgroundColor: dark
                          ? const Color(0xFF395254)
                          : const Color(0xFFD5E6E1),
                    )),
              ],
              const SizedBox(height: 8),
              Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    FilledButton.icon(
                        onPressed: onAction,
                        style: FilledButton.styleFrom(
                            minimumSize: const Size(0, 48),
                            backgroundColor: AppColors.brand600,
                            foregroundColor: Colors.white,
                            padding:
                                const EdgeInsets.symmetric(horizontal: 14)),
                        icon: const Icon(Icons.arrow_forward_rounded,
                            size: 17, color: Colors.white),
                        label: Text(presentation.actionLabel,
                            style: const TextStyle(color: Colors.white))),
                    IconButton(
                        onPressed: onSpeak,
                        tooltip: speaking
                            ? 'Stop briefing'
                            : speechBusy
                                ? 'Cancel briefing'
                                : 'Hear my brief',
                        color: dark ? AppColors.brand200 : AppColors.brand700,
                        constraints:
                            const BoxConstraints(minWidth: 48, minHeight: 48),
                        icon: Icon(
                            speaking || speechBusy
                                ? Icons.stop_circle_outlined
                                : Icons.volume_up_outlined,
                            size: 21)),
                    IconButton(
                        onPressed: onSettings,
                        tooltip: 'Customize Avi',
                        icon: const Icon(Icons.more_horiz_rounded, size: 21)),
                  ]),
            ]);
      }),
    );
  }
}
