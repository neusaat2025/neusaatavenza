import 'package:flutter/foundation.dart';
import 'package:flutter_dotenv/flutter_dotenv.dart';

import 'app_endpoints.dart';

/// Global app config: build flags, `.env` in debug builds, and per-build-type
/// defaults (local in debug, production in release; see [AppEndpoints]).
class AppConfig {
  AppConfig._();

  static const _apiBaseDefine = String.fromEnvironment('API_BASE');
  static const _envDefine = String.fromEnvironment('APP_ENV');

  static String? _envValue(String key) {
    try {
      return dotenv.maybeGet(key);
    } catch (_) {
      return null;
    }
  }

  /// Debug: the local demo API (or .env / --dart-define). Release: production.
  /// See [AppEndpoints].
  static String get apiBaseUrl => resolveEndpoint(
        release: kReleaseMode,
        define: _apiBaseDefine,
        envFile: kReleaseMode ? null : _envValue('API_BASE_URL'),
        local: AppEndpoints.localApi,
        production: AppEndpoints.productionApi,
      );

  static const _webDefine = String.fromEnvironment('WEB_APP_URL');

  /// The web app, for office staff and anything the phone does not do.
  static String get webAppUrl => resolveEndpoint(
        release: kReleaseMode,
        define: _webDefine,
        envFile: kReleaseMode ? null : _envValue('WEB_APP_URL'),
        local: AppEndpoints.localWeb,
        production: AppEndpoints.productionWeb,
      );

  static String get appName => _envValue('APP_NAME') ?? 'Neusaat Avenza';

  /// Neusaat's credit. Plain text, small and at the bottom — the menu drawer,
  /// Settings › About, sign-in and splash — never in a header, which belongs
  /// to the client's own brand. One definition so the spelling never drifts.
  static const vendorName = 'Neusaat Technologies';
  static const poweredBy = 'Powered by $vendorName';

  static String get env {
    if (_envDefine.isNotEmpty) return _envDefine;
    if (kReleaseMode) return 'production';
    return _envValue('ENV') ?? 'development';
  }

  static bool get isProduction => env == 'production';
}
