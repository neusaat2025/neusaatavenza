import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// A field rep, for the "Rep" filter on order lists.
class RepOption {
  const RepOption({required this.id, required this.name});
  final String id;
  final String name;
}

/// `GET /admin/users`, filtered to `role == 'mr'` — mirrors web's
/// `repOptions` in apps/web/app/(app)/orders/page.tsx.
///
/// The route itself is `requireRole(["admin","super_admin"])` server-side, a
/// narrower gate than the `orders: write` permission the filter is shown
/// under (which a manager or MR also holds by default). Web doesn't reconcile
/// that gap either — it just lets the fetch 403 and the dropdown quietly
/// degrades to "All reps" only. This does the same rather than inventing a
/// stricter rule web itself doesn't enforce.
final repOptionsProvider = FutureProvider<List<RepOption>>((ref) async {
  try {
    final response = await ref.watch(apiClientProvider).get<dynamic>('/admin/users');
    final data = response.data;
    final raw = data is Map ? data['users'] : null;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .where((row) => row['role'] == 'mr')
        .map((row) => RepOption(
              id: row['id']?.toString() ?? '',
              name: row['name']?.toString() ?? 'Unnamed',
            ))
        .where((rep) => rep.id.isNotEmpty)
        .toList();
  } catch (_) {
    return const [];
  }
});
