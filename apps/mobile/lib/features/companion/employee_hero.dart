import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// Shared live/fallback surface. Identity and attendance stay visible without Avi.
class EmployeeHero extends StatelessWidget {
  const EmployeeHero(
      {super.key,
      required this.greeting,
      required this.identity,
      required this.date,
      this.character,
      this.controls,
      this.footer});
  final String greeting, identity, date;
  final Widget? character, controls, footer;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final ink = dark ? const Color(0xFFE6F7F6) : const Color(0xFF123F48);
    return Container(
        decoration: BoxDecoration(
            color: dark ? const Color(0xFF123E50) : const Color(0xFFEAF9FA),
            image: DecorationImage(
                image: const AssetImage(
                    'assets/dashboard/field-pulse-scenery.webp'),
                fit: BoxFit.cover,
                alignment: Alignment.centerRight,
                colorFilter: ColorFilter.mode(
                    dark
                        ? const Color(0xFF10353E).withValues(alpha: .83)
                        : Colors.white.withValues(alpha: .56),
                    BlendMode.srcOver)),
            borderRadius: BorderRadius.circular(18),
            boxShadow: AppElevation.level2(Theme.of(context).brightness)),
        child:
            Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
              padding: const EdgeInsets.fromLTRB(18, 16, 16, 12),
              child: LayoutBuilder(
                  builder: (context, box) => Row(children: [
                        Expanded(
                            child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                              Text(date.toUpperCase(),
                                  style: AppTextStyles.labelSm
                                      .copyWith(color: ink, letterSpacing: 1)),
                              const SizedBox(height: 7),
                              Text(greeting,
                                  style: AppTextStyles.displayMd.copyWith(
                                      color: ink,
                                      fontSize: box.maxWidth < 380 ? 21 : 25)),
                              if (identity.isNotEmpty) ...[
                                const SizedBox(height: 7),
                                Text(identity,
                                    style: AppTextStyles.bodySm
                                        .copyWith(color: ink))
                              ],
                              if (controls != null) controls!,
                            ])),
                        if (character != null &&
                            box.maxWidth >= 300 &&
                            MediaQuery.textScalerOf(context).scale(14) <
                                25) ...[const SizedBox(width: 12), character!],
                      ]))),
          if (footer != null)
            Padding(
                padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
                child: Material(
                    color: Theme.of(context).colorScheme.surface,
                    borderRadius: BorderRadius.circular(18),
                    child: Padding(
                        padding: const EdgeInsets.all(8), child: footer!))),
        ]));
  }
}
