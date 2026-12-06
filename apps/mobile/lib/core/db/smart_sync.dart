/// Conflict surface for the sync UI.
///
/// This file used to also carry `SmartSync.mergeNotes` — a three-way merge for
/// visit notes — and `SmartMergeResult`. Neither ever had a caller: the offline
/// queue records a conflict and hands it to the user, it never attempts an
/// automatic merge. They have been removed rather than left as a description of
/// behaviour the app does not have. `PendingConflict` below is live, consumed by
/// `features/sync/conflict_resolution_screen.dart`.
library;

/// A pending conflict awaiting user decision, surfaced by the offline queue
/// when the server rejects a queued mutation with a 409.
class PendingConflict {
  PendingConflict({
    required this.id,
    required this.entityType,
    required this.entityId,
    required this.field,
    required this.localValue,
    required this.serverValue,
    required this.detectedAt,
  });
  final String id;
  final String entityType;
  final String entityId;
  final String field;
  final String localValue;
  final String serverValue;
  final DateTime detectedAt;
}
