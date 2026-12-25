import 'package:pharmarep_mobile/core/auth/token_storage.dart';

/// A [TokenStorage] that runs without SQLite.
///
/// The default storage versions the session in the app database, and sqflite
/// has no plugin under `flutter test`, so every read throws
/// `MissingPluginException`. Screens that check the session generation before
/// loading (the module screens, auth restore) then take their failure path and
/// render nothing. With a mutation lock the version lives in memory instead,
/// and the secrets are still read from `FlutterSecureStorage`, which tests mock
/// with `FlutterSecureStorage.setMockInitialValues`.
TokenStorage memoryTokenStorage() {
  Future<void> tail = Future.value();
  return TokenStorage(mutationLock: (operation) {
    final next = tail.then((_) => operation());
    tail = next.catchError((_) {});
    return next;
  });
}
