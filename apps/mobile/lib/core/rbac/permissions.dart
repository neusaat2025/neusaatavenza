import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../features/auth/auth_notifier.dart';
import '../api/dio_client.dart';
import '../db/app_database.dart';

enum AccessLevel { none, read, write, full }

class PermissionState {
  const PermissionState({
    this.permissions = const {},
    this.loaded = false,
    this.fromCache = false,
    this.updatedAt,
    this.workspace = 'standard',
    this.fulfilStock = false,
    this.aiEnabled = false,
    this.aiPolicyVersion = 0,
    this.aiLeaseExpiresAt,
    this.role,
    this.subscriptionStatus,
  });

  final Map<String, AccessLevel> permissions;
  final bool loaded;
  final bool fromCache;
  final DateTime? updatedAt;
  final String workspace;
  final bool fulfilStock;
  /// Tenant master switch plus its server-issued, offline-safe lease.
  final bool aiEnabled;
  final int aiPolicyVersion;
  final DateTime? aiLeaseExpiresAt;
  /// The signed-in role as the server resolved it (`mr`, `manager`, `employee`...).
  final String? role;
  /// The company's subscription: `active`, `trial`, `suspended` or `expired`.
  final String? subscriptionStatus;
  bool get isWarehouse => workspace == 'warehouse';

  /// Suspended or expired: the server refuses everything with `TENANT_INACTIVE`.
  bool get companyInactive => subscriptionStatus == 'suspended' || subscriptionStatus == 'expired';

  /// Office staff: employee self-service only, which lives in the web app.
  /// A storekeeper with custody is given the warehouse workspace instead.
  bool get officeStaff => role == 'employee' && !isWarehouse;

  bool can(String module, [AccessLevel required = AccessLevel.read]) {
    if (!loaded) return false;
    if (module == 'client_approvals') return ['doctors', 'chemists', 'stockists', 'farms'].any((key) => (permissions[key]?.index ?? 0) >= required.index);
    return (permissions[module]?.index ?? 0) >= required.index;
  }

  /// AI is deliberately stricter than ordinary RBAC: a role grant is useful
  /// only while the tenant switch is on and the signed lease remains valid.
  bool canAi([AccessLevel required = AccessLevel.read]) =>
      can('ai_agent', required) && _aiOn;

  bool get _aiOn =>
      aiEnabled &&
      aiLeaseExpiresAt != null &&
      DateTime.now().isBefore(aiLeaseExpiresAt!);

  /// Modules that exist only for AI. They are hidden whenever AI is off.
  static const aiModules = {'ai_agent', 'insights'};

  /// Whether a module is usable: the role's grant, and for AI modules the AI
  /// switch as well.
  bool canModule(String module, [AccessLevel required = AccessLevel.read]) =>
      module == 'ai_agent'
          ? canAi(required)
          : can(module, required) && (!aiModules.contains(module) || _aiOn);
}

class PermissionsNotifier extends AsyncNotifier<PermissionState> {
  String? _cacheKey;
  Timer? _aiLeaseTimer;
  Future<PermissionState>? _inFlight;
  String? _fetchKey;

  @override
  Future<PermissionState> build() async {
    ref.onDispose(() => _aiLeaseTimer?.cancel());
    ref.watch(authNotifierProvider.select((value) {
      final user = value.valueOrNull?.user;
      return (user?.tenantId, user?.id, user?.role);
    }));
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) return const PermissionState();
    _cacheKey = 'effective_permissions_${user.tenantId}_${user.id}';
    ref.read(authSignalProvider).onForbidden = refresh;

    final cached = await _readCache();
    if (cached != null) {
      unawaited(refresh());
      _scheduleAiLeaseExpiry(cached);
      return cached;
    }
    final fetched = await _fetch();
    _scheduleAiLeaseExpiry(fetched);
    return fetched;
  }

  Future<PermissionState> _fetch() async {
    final generation = await ref.read(tokenStorageProvider).generation();
    if (_inFlight != null && _fetchKey == generation) return _inFlight!;
    _fetchKey = generation;
    final next = _fetchCurrent(generation);
    _inFlight = next;
    try {
      return await next;
    } finally {
      if (identical(next, _inFlight)) _inFlight = null;
    }
  }

  Future<PermissionState> _fetchCurrent(String generation) async {
    final requestedUser = ref.read(authNotifierProvider).valueOrNull?.user;
    final requestedCacheKey = _cacheKey;
    final previousWorkspace = state.valueOrNull?.workspace;
    final response = await ref.read(apiClientProvider).get<dynamic>('/rbac/effective');
    final data = response.data;
    if (response.statusCode != 200 || data is! Map) {
      throw StateError('Unable to load access permissions');
    }
    final raw = data['permissions'];
    if (raw is! Map) throw StateError('Invalid permissions response');
    final permissions = <String, AccessLevel>{};
    for (final entry in raw.entries) {
      permissions[entry.key.toString()] = _parse(entry.value?.toString());
    }
    final ai = data['ai'];
    final next = PermissionState(
      permissions: permissions,
      workspace: data['workspace']?.toString() ?? 'standard',
      fulfilStock: data['capabilities'] is Map && data['capabilities']['fulfilStock'] == true,
      aiEnabled: ai is Map && ai['enabled'] == true,
      aiPolicyVersion: ai is Map && ai['policyVersion'] is num ? (ai['policyVersion'] as num).toInt() : 0,
      aiLeaseExpiresAt: ai is Map ? DateTime.tryParse(ai['expiresAt']?.toString() ?? '') : null,
      role: data['role']?.toString(),
      subscriptionStatus: data['subscription'] is Map ? data['subscription']['status']?.toString() : null,
      loaded: true,
      updatedAt: DateTime.now(),
    );
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    if (user?.id != requestedUser?.id ||
        user?.tenantId != requestedUser?.tenantId ||
        generation != await ref.read(tokenStorageProvider).generation()) {
      throw StateError('Account changed while refreshing permissions');
    }
    if (user != null) {
      final db = await ref.read(appDatabaseProvider.future);
      if (previousWorkspace != null && previousWorkspace != next.workspace) {
        await db.db.delete('entity_cache', where: 'tenant_id = ?', whereArgs: [user.tenantId]);
        await (await SharedPreferences.getInstance()).remove('stock_request_options_${user.tenantId}_${user.id}');
      }
      final modules = await db.db.rawQuery('SELECT DISTINCT module FROM entity_cache WHERE tenant_id = ?', [user.tenantId]);
      for (final row in modules) {
        final module = row['module']?.toString() ?? '';
        if (!next.can(module)) await db.db.delete('entity_cache', where: 'tenant_id = ? AND module = ?', whereArgs: [user.tenantId, module]);
      }
      if (!next.canAi()) await db.db.delete('entity_cache', where: 'tenant_id = ? AND module = ?', whereArgs: [user.tenantId, 'ai_agent']);
      if (!next.can('doctors')) await db.db.delete('cached_doctors');
      if (!next.can('visits')) await db.db.delete('cached_visits');
      final prefs = await SharedPreferences.getInstance();
      if (!next.can('warehouse')) await prefs.remove('warehouse_dashboard_${user.tenantId}_${user.id}');
      if (!next.can('stock_requests')) await prefs.remove('stock_request_options_${user.tenantId}_${user.id}');
    }
    if (_cacheKey != requestedCacheKey) throw StateError('Account changed while refreshing permissions');
    await _writeCache(next, requestedCacheKey);
    return next;
  }

  Future<void> refresh() async {
    try {
      final next = await _fetch();
      state = AsyncData(next);
      _scheduleAiLeaseExpiry(next);
    } catch (_) {
      if (!(state.valueOrNull?.loaded ?? false)) rethrow;
    }
  }

  void _scheduleAiLeaseExpiry(PermissionState permissions) {
    _aiLeaseTimer?.cancel();
    final expiry = permissions.aiLeaseExpiresAt;
    if (expiry == null || !permissions.aiEnabled) return;
    final delay = expiry.difference(DateTime.now());
    _aiLeaseTimer = Timer(delay.isNegative ? Duration.zero : delay, () {
      final current = state.valueOrNull;
      if (current != null && !current.canAi()) state = AsyncData(current);
    });
  }

  Future<PermissionState?> _readCache() async {
    final key = _cacheKey;
    if (key == null) return null;
    final raw = (await SharedPreferences.getInstance()).getString(key);
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      final values = (decoded['permissions'] as Map).map(
        (key, value) => MapEntry(key.toString(), _parse(value?.toString())),
      );
      return PermissionState(
        permissions: values,
        workspace: decoded['workspace']?.toString() ?? 'standard',
        fulfilStock: decoded['fulfilStock'] == true,
        aiEnabled: decoded['aiEnabled'] == true,
        aiPolicyVersion: (decoded['aiPolicyVersion'] as num?)?.toInt() ?? 0,
        aiLeaseExpiresAt: DateTime.tryParse(decoded['aiLeaseExpiresAt']?.toString() ?? ''),
        role: decoded['role']?.toString(),
        subscriptionStatus: decoded['subscriptionStatus']?.toString(),
        loaded: true,
        fromCache: true,
        updatedAt: DateTime.tryParse(decoded['updatedAt']?.toString() ?? ''),
      );
    } catch (_) {
      return null;
    }
  }

  Future<void> _writeCache(PermissionState value, String? key) async {
    if (key == null) return;
    await (await SharedPreferences.getInstance()).setString(
      key,
      jsonEncode({
        'permissions': value.permissions.map((key, value) => MapEntry(key, value.name)),
        'workspace': value.workspace,
        'fulfilStock': value.fulfilStock,
        'aiEnabled': value.aiEnabled,
        'aiPolicyVersion': value.aiPolicyVersion,
        'aiLeaseExpiresAt': value.aiLeaseExpiresAt?.toIso8601String(),
        'role': value.role,
        'subscriptionStatus': value.subscriptionStatus,
        'updatedAt': value.updatedAt?.toIso8601String(),
      }),
    );
  }

  static AccessLevel _parse(String? value) => switch (value) {
        'full' => AccessLevel.full,
        'write' => AccessLevel.write,
        'read' => AccessLevel.read,
        _ => AccessLevel.none,
      };
}

final permissionsProvider = AsyncNotifierProvider<PermissionsNotifier, PermissionState>(PermissionsNotifier.new);

final canAccessProvider = Provider.family<bool, ({String module, AccessLevel level})>((ref, request) {
  final permissions = ref.watch(permissionsProvider).valueOrNull;
  return request.module == 'ai_agent'
      ? permissions?.canAi(request.level) ?? false
      : permissions?.can(request.module, request.level) ?? false;
});
