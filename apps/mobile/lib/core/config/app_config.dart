import 'package:flutter_dotenv/flutter_dotenv.dart';

/// Global app config sourced from `.env` (loaded at bootstrap).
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

  static String get apiBaseUrl {
    if (_apiBaseDefine.isNotEmpty) return _apiBaseDefine;
    final fromEnv = _envValue('API_BASE_URL')?.trim() ?? '';
    return fromEnv;
  }

  static const _webDefine = String.fromEnvironment('WEB_APP_URL');

  /// The web app, for office staff and anything the phone does not do.
  /// Empty when not configured; the screens then name it without a link.
  static String get webAppUrl {
    if (_webDefine.isNotEmpty) return _webDefine;
    return _envValue('WEB_APP_URL')?.trim() ?? '';
  }

  static String get appName => _envValue('APP_NAME') ?? 'Neusaat Avenza';

  /// Neusaat's credit. Plain text, small and at the bottom — the menu drawer,
  /// Settings › About, sign-in and splash — never in a header, which belongs
  /// to the client's own brand. One definition so the spelling never drifts.
  static const vendorName = 'Neusaat Technologies';
  static const poweredBy = 'Powered by $vendorName';

  static String get env {
    if (_envDefine.isNotEmpty) return _envDefine;
    return _envValue('ENV') ?? 'development';
  }

  static bool get isProduction => env == 'production';
}
