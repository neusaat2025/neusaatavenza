import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:local_auth/local_auth.dart';

import '../../core/preferences/app_preferences.dart';
import '../../core/security/biometric_session.dart';
import '../../core/theme/tokens.dart';

class BiometricGate extends ConsumerStatefulWidget {
  const BiometricGate({
    required this.child,
    this.authenticateOverride,
    super.key,
  });
  final Widget child;
  final Future<bool> Function()? authenticateOverride;

  @override
  ConsumerState<BiometricGate> createState() => _BiometricGateState();
}

class _BiometricGateState extends ConsumerState<BiometricGate> with WidgetsBindingObserver {
  final _auth = LocalAuthentication();
  bool _unlocked = false;
  bool _checking = false;
  bool _attempted = false;
  DateTime? _backgroundedAt;
  static const _gracePeriod = Duration(seconds: 15);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      // Android/iOS may pause the Flutter activity while the system biometric
      // prompt is visible. That is part of this authentication attempt, not a
      // real app background event, and must not start another lock cycle.
      if (_checking) return;
      _backgroundedAt ??= DateTime.now();
    }
    if (state == AppLifecycleState.resumed) {
      if (_checking) {
        _backgroundedAt = null;
        return;
      }
      if (!ref.read(appPreferencesProvider).biometricLock) {
        _backgroundedAt = null;
        return;
      }
      // A standalone `resumed` event is normal during startup and after a
      // native authentication dialog. Only lock after a matching, real
      // background transition has exceeded the grace period.
      final backgroundedAt = _backgroundedAt;
      if (backgroundedAt == null) return;
      final elapsed = DateTime.now().difference(backgroundedAt);
      _backgroundedAt = null;
      if (elapsed >= _gracePeriod) {
        ref.read(biometricSessionProvider.notifier).state = null;
        setState(() {
          _unlocked = false;
          _attempted = false;
        });
        _authenticate();
      }
    }
  }

  Future<void> _authenticate() async {
    if (_checking) return;
    setState(() {
      _checking = true;
      _attempted = true;
    });
    try {
      final success = widget.authenticateOverride != null
          ? await widget.authenticateOverride!()
          : await _authenticateWithDevice();
      if (mounted) {
        if (success) {
          ref.read(biometricSessionProvider.notifier).state = DateTime.now();
        }
        setState(() => _unlocked = success);
      }
    } catch (_) {
      if (mounted) setState(() => _unlocked = false);
    } finally {
      if (mounted) setState(() => _checking = false);
    }
  }

  Future<bool> _authenticateWithDevice() async {
    final supported = await _auth.isDeviceSupported();
    return supported &&
        await _auth.authenticate(
          localizedReason: 'Unlock Neusaat Avenza',
          options: const AuthenticationOptions(
            biometricOnly: false,
            stickyAuth: true,
          ),
        );
  }

  @override
  Widget build(BuildContext context) {
    final enabled = ref.watch(appPreferencesProvider).biometricLock;
    final authenticatedAt = ref.watch(biometricSessionProvider);
    if (!enabled || _unlocked || authenticatedAt != null) return widget.child;
    if (!_checking && !_attempted) WidgetsBinding.instance.addPostFrameCallback((_) => _authenticate());
    return ColoredBox(
      color: Theme.of(context).scaffoldBackgroundColor,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.fingerprint, size: 64, color: AppColors.brand500),
            const SizedBox(height: 16),
            const Text('Neusaat Avenza is locked', style: AppTextStyles.headingLg),
            const SizedBox(height: 8),
            Text('Authenticate with your device to continue.', style: AppTextStyles.bodyMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
            const SizedBox(height: 20),
            FilledButton.icon(onPressed: _checking ? null : _authenticate, icon: const Icon(Icons.lock_open_outlined), label: Text(_checking ? 'Checking...' : 'Unlock')),
          ]),
        ),
      ),
    );
  }
}
