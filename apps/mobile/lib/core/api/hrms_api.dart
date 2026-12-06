import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api_failure.dart';
import 'dio_client.dart';

class HrmsPrivilege {
  const HrmsPrivilege({required this.module, required this.access});
  final String module;
  final String access;

  factory HrmsPrivilege.fromJson(Map<String, dynamic> j) =>
      HrmsPrivilege(module: (j['module'] ?? '').toString(), access: (j['access'] ?? '').toString());

  Map<String, dynamic> toJson() => {'module': module, 'access': access};
}

class HrmsEmployee {
  const HrmsEmployee({
    required this.id,
    required this.name,
    required this.email,
    required this.status,
    required this.roles,
    required this.privileges,
    this.phone,
    this.designation,
    this.reportingManagerId,
    this.reportingManagerName,
    this.reportingManagerEmail,
    this.userId,
    this.relationshipStatus,
  });

  /// The HRMS employee id — **not** a PharmaRep user id.
  final String id;

  /// The matching PharmaRep `User.id`, resolved server-side by email.
  ///
  /// HRMS and PharmaRep are separate identity spaces: `syncHrmsTenant` matches
  /// them on email and lets Prisma mint its own cuid. Null when the employee
  /// has not been synced, in which case they have no PharmaRep records to open.
  final String? userId;

  /// True when this employee exists in PharmaRep and can be linked to.
  bool get isLinked => (userId ?? '').isNotEmpty;
  final String name;
  final String email;
  final String? phone;
  final String? designation;
  final String? reportingManagerId;
  final String? reportingManagerName;
  final String? reportingManagerEmail;
  final String? relationshipStatus;
  final String status;
  final List<String> roles;
  final List<HrmsPrivilege> privileges;

  bool get isActive => status.toLowerCase() == 'active';

  int get fullAccessCount => privileges.where((p) => p.access == 'full').length;
  int get editAccessCount => privileges.where((p) => p.access == 'edit').length;

  factory HrmsEmployee.fromJson(Map<String, dynamic> j) {
    final reportingManager = j['reportingManager'] as Map<String, dynamic>?;
    return HrmsEmployee(
      id: j['id']?.toString() ?? '',
      userId: j['userId']?.toString(),
      name: (j['name'] ?? '').toString(),
      email: (j['email'] ?? '').toString(),
      phone: j['phone']?.toString(),
      designation: j['designation']?.toString(),
      reportingManagerId: j['reporting_manager_id']?.toString(),
      reportingManagerName: (j['reporting_manager_name'] ?? reportingManager?['name'])?.toString(),
      reportingManagerEmail: (j['reporting_manager_email'] ?? reportingManager?['email'])?.toString(),
      relationshipStatus: j['relationshipStatus']?.toString(),
      status: (j['status'] ?? '').toString(),
      roles: (j['roles'] as List? ?? const []).map((r) => r.toString()).toList(),
      privileges: (j['privileges'] as List? ?? const [])
          .whereType<Map>()
          .map((row) => HrmsPrivilege.fromJson(Map<String, dynamic>.from(row)))
          .toList(),
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        if (userId != null) 'userId': userId,
        'name': name,
        'email': email,
        if (phone != null) 'phone': phone,
        if (designation != null) 'designation': designation,
        'reporting_manager_id': reportingManagerId,
        if (reportingManagerName != null) 'reporting_manager_name': reportingManagerName,
        if (reportingManagerEmail != null) 'reporting_manager_email': reportingManagerEmail,
        if (relationshipStatus != null) 'relationshipStatus': relationshipStatus,
        'status': status,
        'roles': roles,
        'privileges': privileges.map((p) => p.toJson()).toList(),
      };
}

class HrmsEmployeesResponse {
  const HrmsEmployeesResponse({required this.employees, required this.provider, this.lastSyncAt, this.source = 'local', this.stale = false, this.syncRequired = false, this.hierarchyRows = const [], this.hierarchyWarnings = const []});
  final List<HrmsEmployee> employees;
  final String provider;
  final DateTime? lastSyncAt;
  final String source;
  final bool stale;
  final bool syncRequired;
  final List<HrmsHierarchyRow> hierarchyRows;
  final List<String> hierarchyWarnings;

  factory HrmsEmployeesResponse.fromJson(Map<String, dynamic> j) {
    final hierarchy = j['hierarchy'] is Map
        ? Map<String, dynamic>.from(j['hierarchy'] as Map)
        : const <String, dynamic>{};
    return HrmsEmployeesResponse(
        employees: (j['employees'] as List? ?? const [])
            .whereType<Map>()
            .map((row) => HrmsEmployee.fromJson(Map<String, dynamic>.from(row)))
            .toList(),
        provider: (j['provider'] ?? 'HRMS').toString(),
        lastSyncAt: j['lastSyncAt'] == null ? null : DateTime.tryParse(j['lastSyncAt'].toString())?.toLocal(),
        source: (j['source'] ?? 'local').toString(),
        stale: j['stale'] == true,
        syncRequired: j['syncRequired'] == true,
        hierarchyRows: (hierarchy['rows'] as List? ?? const [])
            .whereType<Map>()
            .map((row) => HrmsHierarchyRow.fromJson(Map<String, dynamic>.from(row)))
            .toList(),
        hierarchyWarnings: (hierarchy['warnings'] as List? ?? const []).map((value) => value.toString()).toList(),
      );
  }

  Map<String, dynamic> toJson() => {
        'employees': employees.map((employee) => employee.toJson()).toList(),
        'provider': provider,
        'lastSyncAt': lastSyncAt?.toUtc().toIso8601String(),
        'source': source,
        'stale': stale,
        'syncRequired': syncRequired,
        'hierarchy': {
          'rows': hierarchyRows.map((row) => row.toJson()).toList(),
          'warnings': hierarchyWarnings,
        },
      };
}

class HrmsHierarchyRow {
  const HrmsHierarchyRow({required this.userId, required this.depth, required this.directReportCount, this.parentUserId});
  final String userId;
  final String? parentUserId;
  final int depth;
  final int directReportCount;

  factory HrmsHierarchyRow.fromJson(Map<String, dynamic> json) => HrmsHierarchyRow(
        userId: (json['userId'] ?? '').toString(),
        parentUserId: json['parentUserId']?.toString(),
        depth: (json['depth'] as num?)?.toInt() ?? 0,
        directReportCount: (json['directReportCount'] as num?)?.toInt() ?? 0,
      );

  Map<String, dynamic> toJson() => {
        'userId': userId,
        'parentUserId': parentUserId,
        'depth': depth,
        'directReportCount': directReportCount,
      };
}

/// Thrown so the screen can tell "HRMS isn't connected for this tenant"
/// (404/400) apart from a genuine failure.
class HrmsNotConfiguredException implements Exception {}

class HrmsApi {
  HrmsApi(this._dio);
  final Dio _dio;

  Future<HrmsEmployeesResponse> fetchEmployees() async {
    try {
      final r = await _dio.get<dynamic>('/team/directory');
      final data = r.data;
      if (data is! Map) {
        throw const ApiFailure(ApiFailureKind.malformed, 'Invalid HRMS employee response');
      }
      return HrmsEmployeesResponse.fromJson(Map<String, dynamic>.from(data));
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      if (status == 404 || status == 400) throw HrmsNotConfiguredException();
      rethrow;
    }
  }

  Future<HrmsEmployeesResponse> fetchCompanyOrg() async {
    final r = await _dio.get<dynamic>('/team/company-org');
    if (r.data is! Map) {
      throw const ApiFailure(ApiFailureKind.malformed, 'Invalid company hierarchy response');
    }
    return HrmsEmployeesResponse.fromJson(Map<String, dynamic>.from(r.data as Map));
  }
}

final hrmsApiProvider = Provider<HrmsApi>((ref) => HrmsApi(ref.watch(apiClientProvider)));

final hrmsEmployeesProvider = FutureProvider<HrmsEmployeesResponse>(
  (ref) => ref.watch(hrmsApiProvider).fetchEmployees(),
);
