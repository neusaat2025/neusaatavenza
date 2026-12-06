import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/db/sync_notifier.dart';

void main() {
  test('healthy pending mutations are queued rather than failed', () {
    expect(completedSyncStatus(pending: 3, failed: 0), SyncStatus.queued);
    expect(completedSyncStatus(pending: 0, failed: 1), SyncStatus.error);
    expect(completedSyncStatus(pending: 0, failed: 0), SyncStatus.idle);
  });

  test('foreground snapshots become stale at five minutes', () {
    final now = DateTime(2026, 9, 20, 12);
    expect(isSyncSnapshotStale(now.subtract(const Duration(minutes: 4)), now), isFalse);
    expect(isSyncSnapshotStale(now.subtract(const Duration(minutes: 5)), now), isTrue);
    expect(isSyncSnapshotStale(null, now), isTrue);
  });
}
