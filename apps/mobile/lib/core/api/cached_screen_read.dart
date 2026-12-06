import '../diagnostics/mobile_diagnostics.dart';
import 'dart:async';
import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../features/auth/auth_notifier.dart';
import '../rbac/permissions.dart';
import 'dio_client.dart';
import 'session_health.dart';

final _sharedScreenRequests = <String, Future<Response<dynamic>>>{};
Future<Response<dynamic>> sharedScreenRequest(
    String key, Future<Response<dynamic>> Function() fetch) async {
  final existing = _sharedScreenRequests[key];
  if (existing != null) return existing;
  final work = fetch();
  _sharedScreenRequests[key] = work;
  try {
    return await work;
  } finally {
    if (identical(_sharedScreenRequests[key], work)) {
      _sharedScreenRequests.remove(key);
    }
  }
}

/// Presentation cache only. Mutations and inventory validation always use API.
/// Callers publish fresh data without putting the screen back into loading.
Future<T> cachedScreenRead<T>(
  Ref ref, {
  required String path,
  Map<String, dynamic> query = const {},
  String? module,
  bool preferNetwork = false,
  bool stablePermissions = false,
  String? sharedRequestKey,
  bool allPages = false,
  String? legacyKey,
  required T Function(dynamic) decode,
  required void Function(T) publish,
  required void Function(Object, StackTrace) reject,
}) async {
  var alive = true;
  Timer? retry;
  ref.onDispose(() {
    alive = false;
    retry?.cancel();
  });
  void ensureAlive() {
    if (!alive) {
      throw DioException(
          requestOptions: RequestOptions(path: path),
          type: DioExceptionType.cancel);
    }
  }

  final timer = Stopwatch()..start();
  final dio = ref.watch(apiClientProvider);
  ref.watch(authNotifierProvider.select((state) {
    final user = state.valueOrNull?.user;
    return (user?.tenantId, user?.id, user?.role, user?.accessScopeRevision);
  }));
  final storage = ref.read(tokenStorageProvider);
  final session = await storage.snapshot();
  ensureAlive();
  final user = ref.read(authNotifierProvider).valueOrNull?.user;
  if (user == null) throw StateError('Sign in to load this screen');
  if (module != null) {
    if (stablePermissions) {
      ref.watch(permissionsProvider.select((s) {
        final p = s.valueOrNull;
        final entries = p?.permissions.entries.toList() ?? [];
        entries.sort((a, b) => a.key.compareTo(b.key));
        return '${p?.loaded}:${p?.workspace}:${entries.map((e) => '${e.key}:${e.value.name}').join(',')}';
      }));
    }
    final access = await (stablePermissions
        ? ref.read(permissionsProvider.future)
        : ref.watch(permissionsProvider.future));
    ensureAlive();
    if (!access.can(module)) {
      throw StateError('You do not have access to this screen');
    }
  }
  final baseKey =
      'screen.v1.${user.tenantId}.${user.id}.${user.role}.${user.accessScopeRevision}.$path.${jsonEncode(query)}';
  final key = stablePermissions ? '$baseKey.$sharedRequestKey' : baseKey;
  final prefs = await SharedPreferences.getInstance();
  ensureAlive();
  var failed = false;
  Future<T>? inFlight;
  bool foreground() =>
      WidgetsBinding.instance.lifecycleState == null ||
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;
  Future<T> fetch() {
    return inFlight ??= (() async {
      final response = await (sharedRequestKey == null
          ? dio.get<dynamic>(path, queryParameters: query)
          : sharedScreenRequest('${session.generation}:$key:$sharedRequestKey',
              () => dio.get<dynamic>(path, queryParameters: query)));
      if (allPages && response.data is Map) {
        final data = Map<String, dynamic>.from(response.data as Map);
        final items = List<dynamic>.from(data['items'] as List? ?? []);
        final limit = (query['limit'] as int?) ?? 100;
        final pages = ((data['total'] as num? ?? items.length) / limit).ceil();
        for (var page = 2; page <= pages; page++) {
          final next = await dio
              .get<dynamic>(path, queryParameters: {...query, 'page': page});
          if (!alive || session.generation != await storage.generation()) {
            throw DioException(
                requestOptions: next.requestOptions,
                type: DioExceptionType.cancel);
          }
          items.addAll((next.data as Map)['items'] as List);
        }
        response.data = {...data, 'items': items};
      }
      final value = decode(response.data);
      if (!alive || session.generation != await storage.generation()) {
        throw DioException(
            requestOptions: response.requestOptions,
            type: DioExceptionType.cancel);
      }
      await prefs.setString(key, jsonEncode(response.data));
      failed = false;
      MobileDiagnostics.event(
          {'screenFreshMs': timer.elapsedMilliseconds, 'screenFreshCount': 1},
          identity: {'tenant': user.tenantId, 'user': user.id},
          feature: const {
            'doctors',
            'orders',
            'samples',
            'visits',
            'tour-plan',
            'field-days',
            'dashboard'
          }.contains(path.split('/').where((v) => v.isNotEmpty).firstOrNull)
              ? path.split('/').where((v) => v.isNotEmpty).first
              : 'other');
      if (!kReleaseMode) {
        debugPrint('[Screen] $path freshMs=${timer.elapsedMilliseconds}');
      }
      return value;
    })()
        .whenComplete(() => inFlight = null);
  }

  void refresh() {
    if (!alive || !foreground()) return;
    unawaited(fetch().then((value) {
      if (alive) publish(value);
    }, onError: (Object error, StackTrace stack) {
      if (!alive) return;
      if (!kReleaseMode) {
        debugPrint('[Screen] $path refreshFailure=${error.runtimeType}');
      }
      if (error is DioException &&
          (error.response?.statusCode == 401 ||
              error.response?.statusCode == 403 ||
              error.type == DioExceptionType.cancel)) {
        unawaited(prefs.remove(key));
        reject(error, stack);
        return;
      }
      failed = true;
    }));
  }

  // Recovery also runs when hotspot internet returns without a Wi-Fi change.
  retry = Timer.periodic(const Duration(seconds: 30), (_) {
    if (failed) refresh();
  });
  ref.listen(sessionHealthProvider.select((state) => state.status),
      (previous, next) {
    if (failed && next == SessionHealthStatus.healthy && previous != next) {
      refresh();
    }
  });
  var raw = prefs.getString(key) ??
      (legacyKey == null ? null : prefs.getString(legacyKey));
  if (raw == null && stablePermissions) {
    final legacy = prefs.getString(baseKey);
    if (legacy != null) {
      try {
        final data = jsonDecode(legacy);
        final access = ref.read(permissionsProvider).valueOrNull;
        // Reuse a prior read cache only when its server-declared modules remain authorised.
        if (data is Map &&
            data['availableModules'] is List &&
            access?.loaded == true &&
            (data['availableModules'] as List)
                .every((m) => access!.can(m.toString()))) {
          raw = legacy;
        }
      } catch (_) {/* An incompatible presentation cache is a miss. */}
    }
  }
  if (raw != null) {
    T? cached;
    var valid = false;
    try {
      cached = decode(jsonDecode(raw));
      valid = true;
    } catch (_) {
      await prefs.remove(key);
    }
    if (valid) {
      if (preferNetwork) {
        try {
          return await fetch();
        } on DioException catch (error) {
          if (error.response?.statusCode == 401 ||
              error.response?.statusCode == 403 ||
              error.type == DioExceptionType.cancel) {
            await prefs.remove(key);
            rethrow;
          }
          failed = true;
          return cached as T;
        }
      }
      if (!kReleaseMode) {
        debugPrint('[Screen] $path cachedMs=${timer.elapsedMilliseconds}');
      }
      MobileDiagnostics.event(
          {'screenCachedMs': timer.elapsedMilliseconds, 'screenCachedCount': 1},
          identity: {'tenant': user.tenantId, 'user': user.id},
          feature: path.startsWith('/dashboard') ? 'dashboard' : 'other');
      // Let FutureProvider publish the cached value before the fresh result.
      Timer.run(refresh);
      return cached as T;
    }
  }
  try {
    return await fetch();
  } catch (_) {
    failed = true;
    rethrow;
  }
}
