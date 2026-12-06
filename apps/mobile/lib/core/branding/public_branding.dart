import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../config/app_config.dart';
import 'tenant_branding.dart';

/// Tenant branding for screens shown *before* sign-in.
///
/// [tenantBrandingProvider] reads `/users/branding`, which needs a token and a
/// resolved user — neither exists on the login screen, so it always returned
/// the built-in defaults there and the login screen was hardcoded to
/// "PharmaRep" with a generic pill icon.
///
/// `/auth/branding` is the public counterpart the web login already uses. It
/// resolves the tenant from `?tenant=`, then `PRIMARY_TENANT_SLUG`, then the
/// oldest tenant.
///
/// The last successful response is cached so a returning user sees their own
/// logo immediately on a cold start rather than the default flashing first.
const _cacheKey = 'public_branding';

/// The login must never wait for the branding endpoint before it can paint.
///
/// Return the last successful value immediately and refresh it in the
/// background. The previous implementation made the network request first and
/// only read this cache after a failure, so the login header visibly changed on
/// every launch even though the correct branding was already on the device.
final publicBrandingProvider =
    FutureProvider.autoDispose<TenantBranding>((ref) async {
  final prefs = await SharedPreferences.getInstance();
  var disposed = false;
  ref.onDispose(() => disposed = true);

  TenantBranding? cached(String? raw) {
    if (raw == null) return null;
    try {
      return TenantBranding.fromJson(
          Map<String, dynamic>.from(jsonDecode(raw) as Map));
    } catch (_) {
      return null;
    }
  }

  final cachedRaw = prefs.getString(_cacheKey);
  final initial = cached(cachedRaw) ?? const TenantBranding();

  unawaited(Future<void>(() async {
    try {
      // A plain Dio, not apiClientProvider: this runs before sign-in, and the
      // auth interceptor would try to refresh a token that does not exist yet.
      final dio = Dio(BaseOptions(
        baseUrl: AppConfig.apiBaseUrl,
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 10),
      ));
      final response = await dio.get<dynamic>('/auth/branding');
      final data = response.data;
      if (data is! Map || data['branding'] is! Map) return;
      final branding = TenantBranding.fromJson(
        Map<String, dynamic>.from(data['branding'] as Map),
      );
      final freshRaw = jsonEncode(branding.toJson());
      if (freshRaw == cachedRaw) return;
      await prefs.setString(_cacheKey, freshRaw);
      // Rebuild once with the newly cached value. The following refresh sees
      // the same serialized value and therefore does not create a loop.
      if (!disposed) ref.invalidateSelf();
    } catch (_) {
      // Offline or the API is unreachable — the cached/bundled brand remains.
    }
  }));

  return initial;
});
