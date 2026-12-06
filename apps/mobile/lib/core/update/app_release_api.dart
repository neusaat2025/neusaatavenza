import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api/dio_client.dart';
import 'release_policy.dart';

/// The running build, as Play understands it.
class BuildIdentity {
  const BuildIdentity({required this.version, required this.versionCode});

  /// Human-readable, e.g. `1.0.0`.
  final String version;

  /// Play's `versionCode` — the only number worth comparing.
  final int versionCode;

  static const unknown = BuildIdentity(version: '0.0.0', versionCode: 0);
}

final buildIdentityProvider = FutureProvider<BuildIdentity>((ref) async {
  try {
    final info = await PackageInfo.fromPlatform();
    return BuildIdentity(
      version: info.version,
      // `buildNumber` is the versionCode on Android. It is a string and can be
      // empty on a malformed build, so a bad parse degrades to 0 — which reads
      // as "older than everything" and would force an update, so it is
      // deliberately treated as unknown by `decideAction` instead.
      versionCode: int.tryParse(info.buildNumber) ?? 0,
    );
  } catch (_) {
    return BuildIdentity.unknown;
  }
});

/// Fetches the release policy for this build.
///
/// The endpoint is unauthenticated by design: a build old enough to be forced
/// to update may be old enough that its login request no longer works, so the
/// gate has to sit in front of auth rather than behind it.
class AppReleaseApi {
  AppReleaseApi(this._dio);

  final Dio _dio;

  static const _cacheKey = 'app_release_policy_v1';

  Future<ReleasePolicy> fetch(BuildIdentity build) async {
    final platform = Platform.isIOS ? 'ios' : 'android';
    final response = await _dio.get<dynamic>(
      '/app-release/config',
      queryParameters: {'platform': platform, 'versionCode': build.versionCode},
      options: Options(
        // Short: this runs on every resume and must never be the reason a
        // launch feels slow. A miss simply falls back to the cached policy.
        sendTimeout: const Duration(seconds: 6),
        receiveTimeout: const Duration(seconds: 6),
      ),
    );
    final data = response.data;
    if (data is! Map<String, dynamic>) return ReleasePolicy.permissive;
    return ReleasePolicy.fromJson(data);
  }

  /// Last good policy, so an offline launch still enforces a force-update that
  /// was already known about.
  Future<ReleasePolicy?> readCache() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_cacheKey);
      if (raw == null) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return null;
      return ReleasePolicy.fromJson(decoded);
    } catch (_) {
      return null;
    }
  }

  Future<void> writeCache(ReleasePolicy policy) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_cacheKey, jsonEncode(policy.toJson()));
    } catch (_) {
      // A cache that cannot be written is not a reason to fail the check.
    }
  }
}

final appReleaseApiProvider =
    Provider<AppReleaseApi>((ref) => AppReleaseApi(ref.watch(apiClientProvider)));
