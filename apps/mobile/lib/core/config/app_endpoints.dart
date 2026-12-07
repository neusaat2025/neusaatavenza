/// Where the app talks to, by build type.
///
/// Debug and profile builds (flutter run, debug APKs) use the local demo API,
/// reached on a phone through `adb reverse tcp:4300 tcp:4300`. Release builds
/// (the Play Store bundle, release APKs) use production. In both, a
/// `--dart-define` wins; `.env` is read only in debug, so a developer's local
/// address can never ship in a release.
class AppEndpoints {
  AppEndpoints._();

  static const productionApi = 'https://api.avenza.neusaat.com/api/v1';
  static const productionWeb = 'https://avenza.neusaat.com';
  static const localApi = 'http://localhost:4300/api/v1';
  static const localWeb = 'http://localhost:3300';
}

/// The address to use: build flag, then (debug only) `.env`, then the default
/// for the build type.
String resolveEndpoint({
  required bool release,
  required String define,
  required String? envFile,
  required String local,
  required String production,
}) {
  if (define.trim().isNotEmpty) return define.trim();
  if (release) return production;
  final fromEnv = envFile?.trim() ?? '';
  return fromEnv.isNotEmpty ? fromEnv : local;
}
