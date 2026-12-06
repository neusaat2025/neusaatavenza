import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'widgets/app_snack.dart';

/// Places a call to [number] via the platform dialler.
///
/// The doctor list card has always had a call button; its handler was
/// `onCall: () {}`, so tapping it did nothing. Reports it honestly when the
/// device has no dialler (tablets without a SIM) instead of failing silently.
Future<void> launchPhone(BuildContext context, String number) async {
  final digits = number.replaceAll(RegExp(r'[^\d+]'), '');
  if (digits.isEmpty) return;

  final uri = Uri(scheme: 'tel', path: digits);
  try {
    final launched = await launchUrl(uri);
    if (!launched && context.mounted) {
      showAppSnack(context, 'No dialler available on this device', error: true);
    }
  } catch (_) {
    if (context.mounted) {
      showAppSnack(context, 'Could not start the call', error: true);
    }
  }
}
