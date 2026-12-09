import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// A tenant user eligible for an assignment picker (territory head, rep
/// assignment). `GET /admin/assignable-users` returns every user in the
/// tenant regardless of role — manager/admin/super_admin can call it.
class AssignableUser {
  const AssignableUser({required this.id, required this.name, required this.email, required this.role});

  final String id;
  final String name;
  final String email;
  final String role;

  String get roleLabel => switch (role) {
        'super_admin' => 'Super Admin',
        'admin' => 'Admin',
        'manager' => 'Manager',
        'mr' => 'MR',
        _ => role,
      };

  factory AssignableUser.fromJson(Map<String, dynamic> j) => AssignableUser(
        id: j['id']?.toString() ?? '',
        name: j['name']?.toString() ?? 'Unnamed',
        email: j['email']?.toString() ?? '',
        role: j['role']?.toString() ?? '',
      );
}

/// Web's role-group order for the territory-head `<select>`'s optgroups.
const assignableRoleOrder = ['super_admin', 'admin', 'manager', 'mr'];

final assignableUsersProvider = FutureProvider<List<AssignableUser>>((ref) async {
  final response = await ref.watch(apiClientProvider).get<dynamic>('/admin/assignable-users');
  final raw = response.data is Map ? response.data['users'] : null;
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((row) => AssignableUser.fromJson(Map<String, dynamic>.from(row)))
      .where((u) => u.id.isNotEmpty)
      .toList();
});
