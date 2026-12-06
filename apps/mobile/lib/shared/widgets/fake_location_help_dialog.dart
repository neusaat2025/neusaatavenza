import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_button.dart';

/// C2 — fake-GPS / mock-location help.
///
/// Shown when a visit submission is blocked because the device reports a mocked
/// location. Explains the problem in plain language and offers a one-tap deep
/// link to the device location settings so a layman rep can fix it themselves.
///
/// No accusatory language ("fraud", "cheat") — the rep may simply have a
/// developer/test app installed by accident.
class FakeLocationHelpDialog extends StatelessWidget {
  const FakeLocationHelpDialog({super.key});

  static Future<void> show(BuildContext context) {
    return showDialog<void>(
      context: context,
      builder: (_) => const FakeLocationHelpDialog(),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      icon: Container(
        width: 56,
        height: 56,
        decoration: BoxDecoration(
          color: AppColors.warningLight,
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: const Icon(
          Icons.location_disabled_outlined,
          color: AppColors.warning,
          size: 28,
        ),
      ),
      title: const Text("We couldn't confirm your location"),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'It looks like a mock or fake-location app is active on your phone. '
            'Please switch it off so we can verify your visit.',
            style: AppTextStyles.bodyMd,
          ),
          const SizedBox(height: AppSpacing.lg),
          const _HelpStep(
            number: '1',
            text: 'Open your phone Settings.',
          ),
          const _HelpStep(
            number: '2',
            text: 'Go to Developer options and turn off "Select mock location app".',
          ),
          const _HelpStep(
            number: '3',
            text: 'Uninstall any fake-GPS or location-spoofing apps, then try again.',
          ),
          const SizedBox(height: AppSpacing.lg),
          PrButton(
            'Open location settings',
            variant: PrButtonVariant.secondary,
            fullWidth: true,
            icon: const Icon(Icons.settings_outlined, size: 18),
            onPressed: () async {
              await Geolocator.openLocationSettings();
              if (context.mounted) Navigator.of(context).pop();
            },
          ),
          const SizedBox(height: AppSpacing.sm),
          PrButton(
            'Got it',
            fullWidth: true,
            onPressed: () => Navigator.of(context).pop(),
          ),
        ],
      ),
    );
  }
}

class _HelpStep extends StatelessWidget {
  const _HelpStep({required this.number, required this.text});
  final String number;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 22,
            height: 22,
            alignment: Alignment.center,
            decoration: const BoxDecoration(
              color: AppColors.brand50,
              shape: BoxShape.circle,
            ),
            child: Text(
              number,
              style: AppTextStyles.labelSm.copyWith(color: AppColors.brand600),
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Text(text, style: AppTextStyles.bodySm),
          ),
        ],
      ),
    );
  }
}
