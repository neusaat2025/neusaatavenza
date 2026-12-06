import 'dart:convert';

class AppUser {
  const AppUser({
    required this.id,
    required this.email,
    required this.name,
    required this.role,
    required this.tenantId,
    this.canChangePassword = true,
    this.accessScopeRevision = "",
    this.mobileDiagnostics = const {},
    this.designation,
    this.departmentName,
    this.roleDashboardEnabled = false,
  });

  final String id;
  final String email;
  final String name;
  final String? designation;
  final String? departmentName;
  final bool roleDashboardEnabled;
  final String role;
  final String tenantId;
  final String accessScopeRevision;
  final Map<String,dynamic> mobileDiagnostics;

  /// Whether this account has a local password to change.
  ///
  /// False for anyone synced from HRMS: the credential lives there, and the hash
  /// held here is an unmatchable random string, so the app must not offer a form
  /// that cannot succeed. The server decides — `/auth/login` and `/users/me`
  /// both send it — because the rule depends on `User.hrmsEmployeeId`, which no
  /// client can see.
  ///
  /// Defaults to true, which is the value a *local* user has, so an account
  /// cached by an older build (before this field existed) keeps its password
  /// controls rather than losing them until the next revalidation. Getting this
  /// wrong in the other direction would silently take a security action away
  /// from someone entitled to it; getting it wrong this way shows an HRMS user a
  /// form that the server refuses cleanly, and the refusal itself corrects the
  /// screen.
  final bool canChangePassword;

  bool get isManager => role == 'manager' || role == 'admin' || role == 'super_admin';
  bool get isAdmin => role == 'admin' || role == 'super_admin';

  factory AppUser.fromJson(Map<String, dynamic> json) => AppUser(
        id: json['id'] as String,
        email: json['email'] as String,
        name: json['name'] as String,
        designation: json['designation'] as String?,
        departmentName: json['departmentName'] as String?,
        roleDashboardEnabled: json['roleDashboardEnabled'] == true,
        role: json['role'] as String,
        tenantId: json['tenantId'] as String,
        accessScopeRevision: json['accessScopeRevision']?.toString() ?? '',
        mobileDiagnostics: Map<String,dynamic>.from(json['mobileDiagnostics'] as Map? ?? {}),
        // Absent means an older cached record or an older server; see the field
        // comment for why that reads as true.
        canChangePassword: json['canChangePassword'] as bool? ?? true,
      );

  /// Round-trips every field, this one included.
  ///
  /// The cached user is written through `encode()` and read back by `tryDecode`
  /// on launch, so a field missing here is a field that silently resets to its
  /// default every time the app restarts.
  Map<String, dynamic> toJson() => {
        'id': id,
        'email': email,
        'name': name,
        'designation': designation,
        'departmentName': departmentName,
        'roleDashboardEnabled': roleDashboardEnabled,
        'role': role,
        'tenantId': tenantId,
        'accessScopeRevision': accessScopeRevision,
        'mobileDiagnostics': mobileDiagnostics,
        'canChangePassword': canChangePassword,
      };

  AppUser copyWith({bool? canChangePassword}) => AppUser(
        id: id,
        email: email,
        name: name,
        designation: designation,
        departmentName: departmentName,
        roleDashboardEnabled: roleDashboardEnabled,
        role: role,
        tenantId: tenantId,
        accessScopeRevision: accessScopeRevision,
        mobileDiagnostics: mobileDiagnostics,
        canChangePassword: canChangePassword ?? this.canChangePassword,
      );

  static AppUser? tryDecode(String? raw) {
    if (raw == null || raw.isEmpty) return null;
    try {
      final m = jsonDecode(raw);
      if (m is Map<String, dynamic>) return AppUser.fromJson(m);
    } catch (_) {}
    return null;
  }

  String encode() => jsonEncode(toJson());
}

class AuthState {
  const AuthState({this.user, this.isLoading = false, this.error});

  final AppUser? user;
  final bool isLoading;
  final String? error;

  bool get isAuthenticated => user != null;

  AuthState copyWith({AppUser? user, bool? isLoading, String? error, bool clearUser = false, bool clearError = false}) {
    return AuthState(
      user: clearUser ? null : (user ?? this.user),
      isLoading: isLoading ?? this.isLoading,
      error: clearError ? null : (error ?? this.error),
    );
  }
}
