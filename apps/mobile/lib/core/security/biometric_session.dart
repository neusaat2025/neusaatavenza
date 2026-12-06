import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Records device authentication completed during the current app process.
///
/// This is intentionally not persisted. A cold start must always authenticate
/// when biometric lock is enabled, while enabling the preference should not
/// immediately ask the user to authenticate for a second time.
final biometricSessionProvider = StateProvider<DateTime?>((_) => null);
