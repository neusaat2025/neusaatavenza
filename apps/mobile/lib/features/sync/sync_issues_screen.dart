import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/db/offline_queue.dart';
import '../../core/db/app_database.dart';
import '../../core/db/sync_notifier.dart';
import '../../core/theme/tokens.dart';
import '../../core/location/tracking_reliability.dart';
import '../auth/auth_notifier.dart';

final syncIssuesProvider = FutureProvider<List<QueuedOp>>((ref) async {
  final queue = await ref.watch(offlineQueueProvider.future);
  final all = await queue.peek(limit: 200, includeFailed: true);
  return all.where((item) => item.status == 'failed' || item.status == 'conflict' || item.status == 'quarantined').toList();
});

class EvidenceSyncIssue {
  const EvidenceSyncIssue({required this.reason, required this.count});
  final String reason;
  final int count;
}

final evidenceIssuesProvider = FutureProvider<List<EvidenceSyncIssue>>((ref) async {
  ref.watch(syncNotifierProvider);
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  if (user == null) return const [];
  final db = await ref.watch(appDatabaseProvider.future);
  final rows = await db.db.rawQuery(
    'SELECT upload_error, COUNT(*) AS total FROM field_day_points '
    'WHERE tenant_id = ? AND user_id = ? AND uploaded = 0 AND upload_error IS NOT NULL '
    'GROUP BY upload_error ORDER BY MIN(captured_at)',
    [user.tenantId, user.id],
  );
  final native = await TrackingReliability.nativeEvidenceHealth(user.tenantId, user.id);
  return [...rows.map((row) => EvidenceSyncIssue(
    reason: row['upload_error']?.toString() ?? 'unknown_rejection',
    count: (row['total'] as num).toInt(),
  )), ...((native['issues'] as List?) ?? const []).whereType<Map>().map((row) => EvidenceSyncIssue(
    reason: row['reason']?.toString() ?? 'native_evidence_rejected', count: (row['count'] as num).toInt(),
  ))];
});

class SyncIssuesScreen extends ConsumerWidget {
  const SyncIssuesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final issues = ref.watch(syncIssuesProvider);
    final evidenceIssues = ref.watch(evidenceIssuesProvider).valueOrNull ?? const <EvidenceSyncIssue>[];
    return Scaffold(
      appBar: AppBar(title: const Text('Sync issues')),
      body: Column(children: [
        for (final issue in evidenceIssues) _EvidenceIssueCard(issue: issue),
        Expanded(child: issues.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (error, _) => Center(child: Text('Could not load sync issues: $error')),
        data: (items) => items.isEmpty
            ? const Center(child: Text('Nothing needs your attention.'))
            : ListView.separated(
                padding: const EdgeInsets.all(16),
                itemCount: items.length,
                separatorBuilder: (_, __) => const SizedBox(height: 8),
                itemBuilder: (context, index) => _IssueCard(issue: items[index]),
              ),
      )),
      ]),
    );
  }
}

class _EvidenceIssueCard extends ConsumerWidget {
  const _EvidenceIssueCard({required this.issue});
  final EvidenceSyncIssue issue;

  Future<void> _retry(WidgetRef ref) async {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    if (user == null) return;
    final db = await ref.read(appDatabaseProvider.future);
    await db.db.update(
      'field_day_points',
      {'upload_error': null},
      where: 'tenant_id = ? AND user_id = ? AND uploaded = 0 AND upload_error = ?',
      whereArgs: [user.tenantId, user.id, issue.reason],
    );
    ref.invalidate(evidenceIssuesProvider);
    await ref.read(syncNotifierProvider.notifier).sync();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) => Card(
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Icon(Icons.location_off_outlined, color: AppColors.warning),
          const SizedBox(width: 10),
          Expanded(child: Text(
            '${issue.count} location point${issue.count == 1 ? '' : 's'} need review',
            style: AppTextStyles.headingSm,
          )),
          const Text('SAVED', style: AppTextStyles.labelSm),
        ]),
        const SizedBox(height: 8),
        Text(
          issue.reason.replaceAll('_', ' '),
          style: AppTextStyles.bodySm,
        ),
        const SizedBox(height: 4),
        const Text(
          'The evidence remains on this device and is not counted until accepted. Retry after the related check-in has synced, or contact your manager if it is rejected again.',
          style: AppTextStyles.bodySm,
        ),
        const SizedBox(height: 12),
        Align(
          alignment: Alignment.centerRight,
          child: FilledButton.icon(
            onPressed: () => _retry(ref),
            icon: const Icon(Icons.refresh),
            label: const Text('Retry evidence'),
          ),
        ),
      ]),
    ),
  );
}

class _IssueCard extends ConsumerWidget {
  const _IssueCard({required this.issue});
  final QueuedOp issue;

  Future<void> _retry(WidgetRef ref) async {
    final queue = await ref.read(offlineQueueProvider.future);
    await queue.retry(issue.id);
    ref.invalidate(syncIssuesProvider);
    await ref.read(syncNotifierProvider.notifier).sync();
  }

  Future<void> _discard(BuildContext context, WidgetRef ref) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: const Text('Discard local change?'),
        content: const Text('This removes the queued change from this device and cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Discard')),
        ],
      ),
    );
    if (confirmed != true) return;
    final queue = await ref.read(offlineQueueProvider.future);
    await queue.discard(issue.id);
    ref.invalidate(syncIssuesProvider);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(issue.status == 'conflict' ? Icons.sync_problem_outlined : issue.status == 'quarantined' ? Icons.lock_clock_outlined : Icons.error_outline, color: issue.status == 'conflict' || issue.status == 'quarantined' ? AppColors.warning : AppColors.danger),
              const SizedBox(width: 10),
              Expanded(child: Text(issue.op, style: AppTextStyles.headingSm)),
              Text(issue.status.toUpperCase(), style: AppTextStyles.labelSm),
            ]),
            const SizedBox(height: 8),
            Text(issue.lastError ?? 'The server rejected this change.', style: AppTextStyles.bodySm),
            const SizedBox(height: 12),
            Row(mainAxisAlignment: MainAxisAlignment.end, children: [
              TextButton(onPressed: () => _discard(context, ref), child: const Text('Discard')),
              const SizedBox(width: 8),
              FilledButton.icon(onPressed: () => _retry(ref), icon: const Icon(Icons.refresh), label: const Text('Retry')),
            ]),
          ]),
        ),
      );
}
