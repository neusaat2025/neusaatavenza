import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// The four application roles. Labels and descriptions mirror web's
/// `ROLE_LABELS` / `ROLE_NOTES` verbatim.
enum AppRole {
  superAdmin('super_admin', 'Super Admin', 'Full platform control across every module.'),
  admin('admin', 'Admin', 'Tenant-wide operations and user management.'),
  manager('manager', 'Manager', 'Team supervision, approvals, and reporting.'),
  mr('mr', 'MR', 'Field execution for visits, samples, RCPA, and orders.');

  const AppRole(this.wire, this.label, this.note);

  final String wire;
  final String label;
  final String note;

  static AppRole fromWire(String? value) =>
      AppRole.values.firstWhere((r) => r.wire == value, orElse: () => AppRole.mr);
}

/// Which roles an actor may assign, matching web's `availableRoles`: only a
/// super admin can hand out super admin.
List<AppRole> assignableRolesFor(AppRole actorRole) => actorRole == AppRole.superAdmin
    ? AppRole.values
    : [AppRole.admin, AppRole.manager, AppRole.mr];

/// Whether [actor] may change [target]'s role. Mirrors web's `canChangeRole`
/// *and* the API's own guards: nobody edits their own role, and only a super
/// admin may touch a super admin.
bool canChangeRole({required AppRole actorRole, required String actorId, required UserRow target}) {
  if (target.id == actorId) return false;
  if (actorRole == AppRole.superAdmin) return true;
  return actorRole == AppRole.admin && target.role != AppRole.superAdmin;
}

class UserTerritoryAssignment {
  const UserTerritoryAssignment({
    required this.territoryId,
    required this.isPrimary,
    required this.territoryName,
    required this.territoryCity,
  });

  final String territoryId;
  final bool isPrimary;
  final String territoryName;
  final String territoryCity;

  factory UserTerritoryAssignment.fromJson(Map<String, dynamic> j) {
    final territory = j['territory'] as Map<String, dynamic>?;
    return UserTerritoryAssignment(
      territoryId: (j['territoryId'] ?? territory?['id'] ?? '').toString(),
      isPrimary: j['isPrimary'] as bool? ?? false,
      territoryName: (territory?['name'] ?? '').toString(),
      territoryCity: (territory?['city'] ?? '').toString(),
    );
  }
}

class ManagedTerritory {
  const ManagedTerritory({required this.id, required this.name});
  final String id;
  final String name;
}

class UserRow {
  const UserRow({
    required this.id,
    required this.name,
    required this.email,
    required this.role,
    required this.createdAt,
    required this.territoryAssignments,
    required this.managedTerritories,
    this.lastCheckInAt,
    this.territoryId,
    this.territoryName,
  });

  final String id;
  final String name;
  final String email;
  final AppRole role;
  final DateTime? lastCheckInAt;
  final DateTime createdAt;

  /// The single-FK `user.territoryId` relation, kept alongside the richer
  /// many-to-many assignments because web seeds its picker from both.
  final String? territoryId;
  final String? territoryName;

  final List<UserTerritoryAssignment> territoryAssignments;

  /// Territories where this user is the *head* (manager), not a rep.
  final List<ManagedTerritory> managedTerritories;

  /// Only MRs can be mapped to territories — the API's
  /// `PUT /admin/users/:id/territories` 404s on any other role.
  bool get canMapTerritories => role == AppRole.mr || role == AppRole.manager;

  /// Primary-first, as web sorts before rendering the badges.
  List<UserTerritoryAssignment> get assignmentsSortedByPrimary =>
      [...territoryAssignments]..sort((a, b) => (b.isPrimary ? 1 : 0).compareTo(a.isPrimary ? 1 : 0));

  factory UserRow.fromJson(Map<String, dynamic> j) {
    final territory = j['territory'] as Map<String, dynamic>?;
    return UserRow(
      id: j['id'].toString(),
      name: (j['name'] ?? '').toString(),
      email: (j['email'] ?? '').toString(),
      role: AppRole.fromWire(j['role']?.toString()),
      lastCheckInAt: j['lastCheckInAt'] == null ? null : DateTime.tryParse(j['lastCheckInAt'].toString())?.toLocal(),
      createdAt: DateTime.tryParse(j['createdAt']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
      territoryId: territory?['id']?.toString(),
      territoryName: territory?['name']?.toString(),
      territoryAssignments: (j['territoryAssignments'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => UserTerritoryAssignment.fromJson(Map<String, dynamic>.from(row)))
          .toList(),
      managedTerritories: (j['managedTerritories'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => ManagedTerritory(id: row['id'].toString(), name: (row['name'] ?? '').toString()))
          .toList(),
    );
  }
}

/// Whether this tenant's user records are provisioned by an HRMS sync.
class HrmsManagedStatus {
  const HrmsManagedStatus({required this.configured, required this.enabled, this.providerName});
  final bool configured;
  final bool enabled;
  final String? providerName;

  static const notConfigured = HrmsManagedStatus(configured: false, enabled: false);
}

class UsersApi {
  UsersApi(this._dio);
  final Dio _dio;

  Future<List<UserRow>> list() async {
    final r = await _dio.get<dynamic>('/admin/users');
    final raw = r.data is Map ? r.data['users'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((row) => UserRow.fromJson(Map<String, dynamic>.from(row))).toList();
  }

  Future<bool> assignRole(String userId, AppRole role) async {
    final r = await _dio.patch<dynamic>('/admin/users/$userId/role', data: {'role': role.wire});
    return (r.statusCode ?? 0) < 300;
  }

  /// Replaces the rep's whole territory set. The API dedupes, validates every
  /// id against the tenant, and falls back to the first id when
  /// [primaryTerritoryId] is null or not among them — so a null primary is
  /// legal on the wire even though the UI asks for one.
  Future<bool> mapTerritories(
    String userId, {
    required List<String> territoryIds,
    String? primaryTerritoryId,
  }) async {
    final r = await _dio.put<dynamic>('/admin/users/$userId/territories', data: {
      'territoryIds': territoryIds,
      'primaryTerritoryId': primaryTerritoryId,
    });
    return (r.statusCode ?? 0) < 300;
  }

  /// A 404 means no HRMS integration row exists for the tenant; anything else
  /// failing is treated as "not managed" too, since this only drives an
  /// advisory banner and must never block the directory from rendering.
  Future<HrmsManagedStatus> hrmsStatus() async {
    try {
      final r = await _dio.get<dynamic>('/integrations/hrms');
      final integration = (r.data as Map?)?['integration'] as Map?;
      if (integration == null) return HrmsManagedStatus.notConfigured;
      return HrmsManagedStatus(
        configured: true,
        enabled: integration['isEnabled'] as bool? ?? false,
        providerName: integration['providerName']?.toString(),
      );
    } catch (_) {
      return HrmsManagedStatus.notConfigured;
    }
  }
}

final usersApiProvider = Provider<UsersApi>((ref) => UsersApi(ref.watch(apiClientProvider)));

final usersListProvider = FutureProvider<List<UserRow>>((ref) => ref.watch(usersApiProvider).list());

final hrmsManagedStatusProvider =
    FutureProvider<HrmsManagedStatus>((ref) => ref.watch(usersApiProvider).hrmsStatus());
