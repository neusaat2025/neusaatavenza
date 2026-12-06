import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/hr_self_api.dart';
import '../../core/rbac/permissions.dart';

/// Leave (with take-backs and comp-offs) and overtime claims waiting for the
/// signed-in approver. Null when the plan or role has no such module, so the
/// manager home shows a tile only where there is something to decide on.
typedef HrApprovalCounts = ({int? leave, int? overtime});

final hrApprovalCountsProvider = FutureProvider.autoDispose<HrApprovalCounts>((ref) async {
  final permissions = ref.watch(permissionsProvider).valueOrNull;
  final api = ref.watch(hrSelfApiProvider);
  Future<int?> count(bool allowed, Future<int> Function() load) async {
    if (!allowed) return null;
    try {
      return await load();
    } catch (_) {
      return null; // The tile is a shortcut; the screens show their own errors.
    }
  }

  final results = await Future.wait([
    count(permissions?.can('hr_my_leave') ?? false, () async => (await api.leaveApprovals()).count),
    count(permissions?.can('hr_my_overtime') ?? false, () async => (await api.overtimeApprovals()).length),
  ]);
  return (leave: results[0], overtime: results[1]);
});

/// The "Waiting on you" total, with leave and overtime where the plan has them.
int approvalTotal(int base, {required int? leave, required int? overtime}) => base + (leave ?? 0) + (overtime ?? 0);
