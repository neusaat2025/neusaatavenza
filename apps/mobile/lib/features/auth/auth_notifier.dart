import '../../core/diagnostics/mobile_diagnostics.dart';
import 'dart:async';
import 'package:flutter/widgets.dart';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/dio_client.dart';
import '../../core/api/session_health.dart';
import '../../core/auth/token_storage.dart';
import '../../core/db/app_database.dart';
import '../../core/notifications/notifications_service.dart';
import 'auth_state.dart';

class AuthNotifier extends AsyncNotifier<AuthState> {
  late TokenStorage _storage;
  late Dio _dio;
  bool _disposed = false;
  Future<bool>? _loginInFlight;
  Future<void>? _sessionCleanup;
  Future<AppUser>? _profileInFlight;
  String? _profileGeneration;
  Timer? _storageRecovery;
  Timer? _scopeRefresh;
  AppLifecycleListener? _lifecycle;

  @override
  Future<AuthState> build() async {
    final restoration = Stopwatch()..start();
    _storage = ref.read(tokenStorageProvider);
    _dio = ref.read(apiClientProvider);

    // Riverpod runs pending disposals before re-running build, so resetting
    // here leaves any in-flight background revalidation from a previous build
    // unable to write to the new state.
    _disposed = false;
    _lifecycle = AppLifecycleListener(onResume: () { if (!_disposed && state.valueOrNull?.user != null) unawaited(_revalidate()); });
    _scopeRefresh = Timer.periodic(const Duration(seconds:60), (_) { if (!_disposed && state.valueOrNull?.user != null && WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) unawaited(_revalidate()); });
    ref.onDispose(() { _disposed = true; _storageRecovery?.cancel(); _scopeRefresh?.cancel(); _lifecycle?.dispose(); });

    ref.read(authSignalProvider).onLogout = () async {
      if (_disposed || await _storage.readAccess() != null) return;
      _sessionCleanup = _clearUserData(state.valueOrNull?.user);
      try { await _sessionCleanup; } catch (_) { /* Cached data can be rebuilt. */ }
      if (_disposed || await _storage.readAccess() != null) return;
      state = const AsyncData(AuthState(error: 'Your session expired. Please sign in again.'));
      _invalidateUserScopedMemory();
    };

    // A locked/unavailable keystore must release the splash without deleting
    // credentials. Retry restoration automatically when storage becomes usable.
    String? access;
    String? rawUser;
    try {
      final session = await _storage.snapshot();
      access = session.access;
      rawUser = session.user;
    } catch (error) {
      if (kDebugMode) {
        debugPrint('Session storage temporarily unavailable: ${error.runtimeType}');
      }
      _storageRecovery = Timer(const Duration(seconds: 10), () {
        if (!_disposed) ref.invalidateSelf();
      });
      return const AuthState(error: 'Unable to unlock the saved session right now. Your saved work is retained.');
    }

    if (access == null || access.isEmpty) { unawaited(MobileDiagnostics.configure(null)); return const AuthState(); }
    final cached = AppUser.tryDecode(rawUser);

    // Offline-first session restore. A stored profile is enough to open the
    // app, so a launch never waits on the network. Awaiting /users/me here
    // held the splash for the full 15s connect timeout whenever the API was
    // slow or unreachable — the normal case for a rep in the field, and the
    // reason a cold start could sit on the splash for fifteen seconds before
    // falling back to this very same cached profile.
    //
    // The profile is refreshed in the background instead; a session revoked
    // server-side is caught there and drops back to the login screen.
    if (cached != null) {
      unawaited(MobileDiagnostics.configure(cached.toJson()));
      if (!kReleaseMode) debugPrint('[Auth] cachedRestoreMs=${restoration.elapsedMilliseconds}');
      unawaited(Future<void>.delayed(Duration.zero, () async {
        if (_disposed) return;
        unawaited(_revalidate());
        unawaited(ref.read(notificationsServiceProvider).syncTokenRegistration());
      }));
      return AuthState(user: cached);
    }

    // No cached profile — we genuinely don't know who this is yet, so this
    // one call has to be awaited.
    return _restore();
  }

  /// Loads the signed-in profile and caches it. Throws on any failure.
  Future<AppUser> _fetchProfile() async {
    final generation = await _storage.generation();
    if (_profileInFlight != null && _profileGeneration == generation) {
      return _profileInFlight!;
    }
    _profileGeneration = generation;
    final next = _loadProfile(generation);
    _profileInFlight = next;
    try {
      return await next;
    } finally {
      if (identical(next, _profileInFlight)) _profileInFlight = null;
    }
  }

  Future<AppUser> _loadProfile(String generation) async {
    final timing = Stopwatch()..start();
    final response = await _dio.get<dynamic>('/users/me');
    if (response.data is! Map) {
      throw const ApiFailure(
        ApiFailureKind.malformed,
        'Invalid profile response',
      );
    }
    final data = Map<String, dynamic>.from(response.data as Map);
    final userRaw = data['user'];
    final user = AppUser.fromJson(
      userRaw is Map ? Map<String, dynamic>.from(userRaw) : data,
    );
    if (!await _storage.saveUserIfCurrent(generation, user.encode())) {
      throw DioException(requestOptions: response.requestOptions,
        type: DioExceptionType.cancel, error: 'Session changed');
    }
    unawaited(MobileDiagnostics.configure(user.toJson()));
    if (kDebugMode) debugPrint('[Auth] profile ${timing.elapsedMilliseconds}ms');
    return user;
  }

  /// First-ever restore on this device: there is a token but no cached
  /// profile, so the profile must be fetched before the app can open.
  Future<AuthState> _restore() async {
    try {
      final user = await _fetchProfile();
      unawaited(ref.read(notificationsServiceProvider).syncTokenRegistration());
      return AuthState(user: user);
    } catch (error) {
      return const AuthState();
    }
  }

  /// Background refresh of a session restored from cache. Only an
  /// authentication failure changes anything — a network error leaves the
  /// cached session in place so the app keeps working offline.
  Future<void> _revalidate() async {
    try {
      final generation = await _storage.generation();
      final user = await _fetchProfile();
      if (_disposed || generation != await _storage.generation()) return;
      if (state.valueOrNull?.user?.encode() != user.encode()) {
        final changedScope = state.valueOrNull?.user?.accessScopeRevision != user.accessScopeRevision;
        state = AsyncData(AuthState(user: user));
        if (changedScope) _invalidateUserScopedMemory();
      }
    } catch (error) {
      if (_disposed ||
          ApiFailure.from(error).kind != ApiFailureKind.authentication) {
        return;
      }
      // The interceptor conditionally invalidates the originating credentials.
      // An old profile response must never clear a subsequent login.
    }
  }

  Future<bool> login({required String email, required String password}) {
    return _loginInFlight ??= _login(email: email, password: password)
      .whenComplete(() => _loginInFlight = null);
  }

  Future<bool> _login({required String email, required String password}) async {
    try { await _sessionCleanup; } catch (_) { /* A cache failure cannot prevent sign-in. */ }
    final timing = Stopwatch()..start();
    state = AsyncData(
      (state.valueOrNull ?? const AuthState()).copyWith(
        isLoading: true,
        clearError: true,
      ),
    );
    try {
      final response = await _dio.post<dynamic>(
        '/auth/login',
        data: {'email': email, 'password': password},
      );
      if (response.data is! Map) {
        state = const AsyncData(AuthState(error: 'Malformed login response'));
        return false;
      }
      final data = Map<String, dynamic>.from(response.data as Map);
      final access = data['accessToken'] as String?;
      final refresh = data['refreshToken'] as String?;
      final userRaw = data['user'];
      if (access == null || refresh == null || userRaw is! Map) {
        state = const AsyncData(AuthState(error: 'Malformed login response'));
        return false;
      }
      final user = AppUser.fromJson(Map<String, dynamic>.from(userRaw));
      await _storage.startSession(access: access, refresh: refresh, user: user.encode());
      unawaited(MobileDiagnostics.configure(user.toJson()));
      ref.read(sessionHealthProvider.notifier).success();
      if (kDebugMode) debugPrint('[Auth] login ${timing.elapsedMilliseconds}ms');
      state = AsyncData(AuthState(user: user));
      unawaited(ref.read(notificationsServiceProvider).syncTokenRegistration());
      return true;
    } on DioException catch (error) {
      state = AsyncData(AuthState(error: ApiFailure.from(error).userMessage));
      return false;
    } catch (error) {
      state = AsyncData(AuthState(error: error.toString()));
      return false;
    }
  }

  /// Record that this account's password lives in HRMS, not here.
  ///
  /// Called when the server refuses a password change as `managed_externally`.
  /// The flag normally arrives with the profile, but a device that was signed in
  /// before this field existed opens on a cached user that says the form is
  /// available — so the refusal is treated as the authoritative answer and
  /// written through to the cache, rather than being shown as an error the person
  /// could retry.
  Future<void> markPasswordManagedExternally() async {
    final current = state.valueOrNull;
    final user = current?.user;
    if (user == null || !user.canChangePassword) return;
    final updated = user.copyWith(canChangePassword: false);
    final generation = await _storage.generation();
    if (!await _storage.saveUserIfCurrent(generation, updated.encode())) return;
    if (_disposed) return;
    state = AsyncData(AuthState(user: updated));
  }

  Future<void> logout() async {
    final generation = await _storage.generation();
    final user = state.valueOrNull?.user;
    // Before the token is cleared, while the call can still authenticate.
    // Otherwise a shared handset keeps delivering this rep's approvals to
    // whoever signs in next — the FCM token stays valid and stays mapped here.
    await ref.read(notificationsServiceProvider).unregisterDevice();
    try {
      await _dio.post<dynamic>('/auth/logout');
    } catch (_) {}
    if (!await _storage.clearGeneration(generation)) return;
    await _clearUserData(user);
    if (await _storage.readAccess() != null) return;
    ref.read(sessionHealthProvider.notifier).reset();
    state = const AsyncData(AuthState());
    _invalidateUserScopedMemory();
  }

  /// Drop every server-state provider that is downstream of the shared Dio
  /// client. Riverpod's dependency invalidation clears completed FutureProvider
  /// values too, so the next employee cannot briefly receive the previous
  /// employee's course/order/client data from process memory.
  ///
  /// [AuthNotifier] reads (rather than watches) the client, so invalidating it
  /// does not dispose this notifier or interfere with the next login request.
  void _invalidateUserScopedMemory() {
    ref.invalidate(apiClientProvider);
  }

  Future<void> _clearUserData(AppUser? user) async {
    await (await ref.read(appDatabaseProvider.future)).clearUserData();
    if (user == null) return;
    final preferences = await SharedPreferences.getInstance();
    await preferences
        .remove('effective_permissions_${user.tenantId}_${user.id}');
    // Branding is public, non-sensitive presentation data. Keep its cache so
    // the next login and app shell paint the correct logo/name immediately;
    // the branding providers refresh it quietly after the screen is visible.
    for (final key in preferences.getKeys().where((key) =>
        key.startsWith('company_updates.v1.${user.tenantId}.${user.id}.'))) {
      await preferences.remove(key);
    }
  }
}

final authNotifierProvider =
    AsyncNotifierProvider<AuthNotifier, AuthState>(AuthNotifier.new);
