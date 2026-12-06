import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:local_auth/local_auth.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../../core/config/app_config.dart';
import '../../core/db/sync_notifier.dart';
import '../../core/notifications/fcm_diagnostics.dart';
import '../../core/preferences/app_preferences.dart';
import '../../core/security/biometric_session.dart';
import '../../core/theme/tokens.dart';

/// Device-local preferences. Tenant administration remains web-only.
class SettingsScreen extends ConsumerStatefulWidget {
  const SettingsScreen({super.key});

  @override
  ConsumerState<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends ConsumerState<SettingsScreen> {
  PackageInfo? _info;

  @override
  void initState() {
    super.initState();
    PackageInfo.fromPlatform().then((value) {
      if (mounted) setState(() => _info = value);
    }).catchError((_) {});
  }

  bool _checkingPush = false;
  bool _checkingBiometric = false;

  Future<void> _setBiometricLock(bool enabled) async {
    if (!enabled) {
      ref.read(biometricSessionProvider.notifier).state = null;
      await ref.read(appPreferencesProvider.notifier).setBiometricLock(false);
      return;
    }
    setState(() => _checkingBiometric = true);
    final auth = LocalAuthentication();
    try {
      final supported = await auth.isDeviceSupported();
      final canCheck = await auth.canCheckBiometrics;
      final enrolled = await auth.getAvailableBiometrics();
      if (!supported || !canCheck || enrolled.isEmpty) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('Set up fingerprint or Face ID in device settings before enabling app lock.'),
        ));
        return;
      }
      final verified = await auth.authenticate(
        localizedReason: 'Confirm device authentication to enable Neusaat Avenza app lock',
        options: const AuthenticationOptions(biometricOnly: false, stickyAuth: true),
      );
      if (verified) {
        // Reuse the successful confirmation for this foreground session. The
        // gate will ask again after a real background transition or restart.
        ref.read(biometricSessionProvider.notifier).state = DateTime.now();
        await ref.read(appPreferencesProvider.notifier).setBiometricLock(true);
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('Device authentication could not be completed. App lock remains off.'),
        ));
      }
    } finally {
      if (mounted) setState(() => _checkingBiometric = false);
    }
  }

  /// Run the real delivery check and show where it stopped.
  ///
  /// This replaced a button that displayed a *local* notification and reported
  /// "Notifications are working". That proved the channel existed and the OS
  /// permission was granted, and nothing else — not that Firebase started, not
  /// that a token was issued, not that the server holds it, and not that a
  /// message can travel from the server to this handset. It said push worked on
  /// devices where none would ever arrive.
  Future<void> _runPushCheck() async {
    setState(() => _checkingPush = true);
    final result = await ref.read(fcmDiagnosticsProvider).run();
    if (!mounted) return;
    setState(() => _checkingPush = false);

    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        icon: Icon(
          result.ok ? Icons.check_circle_outline : Icons.error_outline,
          color: result.ok ? AppColors.success : AppColors.warning,
        ),
        title: Text(result.title),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(result.detail, style: AppTextStyles.bodySm),
            if (result.fix != null) ...[
              const SizedBox(height: AppSpacing.md),
              Text('What to do',
                  style: AppTextStyles.labelSm.copyWith(
                      color: Theme.of(dialogContext).colorScheme.onSurfaceVariant)),
              const SizedBox(height: 2),
              Text(result.fix!, style: AppTextStyles.bodySm),
            ],
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final preferences = ref.watch(appPreferencesProvider);
    final sync = ref.watch(syncNotifierProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('App Preferences')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(8, 8, 8, 24),
        children: [
          const _SectionLabel('Account'),
          ListTile(
            leading: const Icon(Icons.person_outline),
            title: const Text('My profile'),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.go('/profile'),
          ),
          const _SectionLabel('Appearance'),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            child: SegmentedButton<ThemeMode>(
              segments: const [
                ButtonSegment(value: ThemeMode.system, icon: Icon(Icons.brightness_auto_outlined), label: Text('System')),
                ButtonSegment(value: ThemeMode.light, icon: Icon(Icons.light_mode_outlined), label: Text('Light')),
                ButtonSegment(value: ThemeMode.dark, icon: Icon(Icons.dark_mode_outlined), label: Text('Dark')),
              ],
              selected: {preferences.themeMode},
              onSelectionChanged: (selection) => ref.read(appPreferencesProvider.notifier).setThemeMode(selection.first),
            ),
          ),
          SwitchListTile(
            secondary: const Icon(Icons.density_medium_outlined),
            title: const Text('Compact density'),
            subtitle: const Text('Show more information on tablet screens'),
            value: preferences.density == AppDensity.compact,
            onChanged: (value) => ref.read(appPreferencesProvider.notifier).setDensity(value ? AppDensity.compact : AppDensity.comfortable),
          ),
          SwitchListTile(
            secondary: const Icon(Icons.fingerprint),
            title: const Text('Biometric app lock'),
            subtitle: const Text('Require device authentication when reopening the app'),
            value: preferences.biometricLock,
            onChanged: _checkingBiometric ? null : _setBiometricLock,
          ),
          const _SectionLabel('Notifications'),
          ListTile(
            leading: const Icon(Icons.notifications_active_outlined),
            title: const Text('Check push notifications'),
            // Says what it actually does. The old copy — "confirm alerts work"
            // — was a promise the local-only test could not keep.
            subtitle: const Text('Sends a real message from the server to this device'),
            trailing: _checkingPush
                ? const SizedBox.square(
                    dimension: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Icon(Icons.play_arrow_rounded),
            onTap: _checkingPush ? null : _runPushCheck,
          ),
          const _SectionLabel('Offline and sync'),
          ListTile(
            leading: const Icon(Icons.sync_outlined),
            title: Text(sync.pending == 0 ? 'Everything is synced' : '${sync.pending} changes waiting'),
            subtitle: Text(sync.lastSync == null ? 'Not synced yet' : 'Last sync ${sync.lastSync}'),
            trailing: IconButton(
              tooltip: 'Sync now',
              onPressed: sync.status == SyncStatus.syncing ? null : () => ref.read(syncNotifierProvider.notifier).sync(),
              icon: sync.status == SyncStatus.syncing
                  ? const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.sync),
            ),
          ),
          const _SectionLabel('About'),
          ListTile(
            leading: const Icon(Icons.info_outline),
            title: const Text('Version'),
            subtitle: Text(_info == null ? '-' : '${_info!.version}+${_info!.buildNumber}'),
          ),
          const ListTile(
            leading: Icon(Icons.business_outlined),
            title: Text('Developed by'),
            subtitle: Text(AppConfig.vendorName),
          ),
          const Padding(
            padding: EdgeInsets.all(16),
            child: Text('Tenant branding, access control, integrations, webhooks, billing, and security policy are managed in the web application.', style: AppTextStyles.bodySm),
          ),
        ],
      ),
    );
  }
}

class _SectionLabel extends StatelessWidget {
  const _SectionLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 18, 16, 6),
        child: Text(text.toUpperCase(), style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      );
}
