import '../../core/db/sync_notifier.dart';
import '../../core/rbac/permissions.dart';
import 'avi_model.dart';

class AviDestination {
  const AviDestination(this.path, this.module, this.level);
  final String path, module;
  final AccessLevel level;
  static AviDestination? parse(dynamic raw) {
    if (raw is! Map || raw['path'] is! String || raw['module'] is! String) {
      return null;
    }
    final path = raw['path'] as String;
    // A server suggestion is not an arbitrary URL or an authorization grant.
    const routes = {
      '/dcr',
      '/manager/dcr-approval',
      '/expenses',
      '/tour-plan',
      '/client-approvals',
      '/stock-requests',
      '/daily-plan',
      '/my-day',
      '/ai/daily-brief'
    };
    if (!routes.contains(Uri.tryParse(path)?.path)) return null;
    final level =
        AccessLevel.values.where((v) => v.name == raw['level']).firstOrNull;
    if (level == null || level == AccessLevel.none) return null;
    return AviDestination(path, raw['module'] as String, level);
  }

  bool allowed(PermissionState permissions) => permissions.can(module, level);
}

class AviQueue {
  const AviQueue(this.label, this.count, this.destination);
  final String label;
  final int count;
  final AviDestination destination;
  static List<AviQueue> parse(dynamic value) => value is! List
      ? []
      : value
          .whereType<Map>()
          .map((v) {
            final destination = AviDestination.parse(v['destination']);
            return destination != null &&
                    v['count'] is int &&
                    v['count'] > 0 &&
                    v['label'] is String
                ? AviQueue(v['label'], v['count'], destination)
                : null;
          })
          .whereType<AviQueue>()
          .toList();
}

class AviSnapshot {
  AviSnapshot(Map<String, dynamic> json)
      : freshAt = DateTime.parse(json['freshAt'] as String),
        effectiveDate = json['effectiveDate'] as String,
        planned = json['progress'] is Map && json['progress']['known'] == true
            ? json['progress']['planned'] as int?
            : null,
        completed = json['progress'] is Map && json['progress']['known'] == true
            ? json['progress']['completed'] as int?
            : null,
        completedVisits = json['completedVisits'] as int?,
        activeVisit = json['activeVisit'] == true,
        fieldDay = json['fieldDay'] as String?,
        dayComplete = json['dayComplete'] == true,
        partial = json['unavailable'] is! List ||
            (json['unavailable'] as List).isNotEmpty,
        eventId = json['completionEvent'] as String?,
        actionable = AviQueue.parse(json['actionable']),
        reviews = AviQueue.parse(json['reviews']),
        waiting = AviQueue.parse(json['waiting']),
        planAction = AviDestination.parse(json['planAction']),
        fieldAction = AviDestination.parse(json['fieldAction']),
        detailsAction = AviDestination.parse(json['detailsAction']);
  final DateTime freshAt;
  final String effectiveDate;
  final int? planned, completed, completedVisits;
  final bool activeVisit, dayComplete, partial;
  final String? fieldDay, eventId;
  final List<AviQueue> actionable, reviews, waiting;
  final AviDestination? planAction, fieldAction, detailsAction;
  bool stale(DateTime now) {
    final indianDate = now
        .toUtc()
        .add(const Duration(hours: 5, minutes: 30))
        .toIso8601String()
        .substring(0, 10);
    return effectiveDate != indianDate ||
        now.difference(freshAt) > const Duration(minutes: 5) ||
        freshAt.difference(now) > const Duration(minutes: 5);
  }
}

class AviGuidance {
  const AviGuidance(this.presentation, this.destination);
  final AviPresentation presentation;
  final AviDestination? destination; // null means retry this read, not a write.
}

/// Explicit priority rules. Unavailable and offline data can never celebrate.
AviGuidance aviGuidance(
    {required AviSnapshot? snapshot,
    required PermissionState permissions,
    required SyncState sync,
    required String name,
    required DateTime now,
    bool fetchFailed = false}) {
  final firstName = name.trim().split(RegExp(r'\s+')).firstOrNull ?? '';
  final greeting =
      '${now.hour < 12 ? 'Good morning' : now.hour < 17 ? 'Good afternoon' : 'Good evening'}, $firstName';
  final s = snapshot;
  final stale = s == null ||
      s.stale(now) ||
      fetchFailed ||
      sync.status == SyncStatus.offline;
  final progress =
      !stale && s.planned != null && s.planned! > 0 && s.completed != null
          ? (s.completed! / s.planned!).clamp(0.0, 1.0)
          : null;
  final progressLabel = stale
      ? 'Live progress unavailable'
      : s.planned == null
          ? 'Plan progress not verified'
          : s.planned == 0
              ? 'No planned visits recorded'
              : '${s.completed} of ${s.planned} approved-plan stops complete';
  AviGuidance result(AviMood mood, String message, String label,
          AviDestination? destination, {String? event}) =>
      AviGuidance(
          AviPresentation(
              mood: mood,
              greeting: greeting,
              message: message,
              actionLabel: label,
              progressLabel: progressLabel,
              progress: progress,
              brief:
                  '$greeting. $message. ${stale ? 'Connect and refresh to check the latest status.' : progressLabel == 'Plan progress not verified' ? 'Your complete plan is not available yet.' : '$progressLabel.'}',
              eventId: event),
          destination);
  if (sync.failed > 0 || sync.status == SyncStatus.error) {
    return result(
        AviMood.attention,
        'Some device updates need attention before progress can be confirmed',
        'Check sync',
        const AviDestination('/sync-issues', 'dashboard', AccessLevel.read));
  }
  if (stale) {
    return result(
        AviMood.offline,
        s == null
            ? 'Connect to load your day’s progress'
            : 'Showing your last synced progress',
        'Refresh progress',
        null);
  }
  AviDestination? allowed(AviDestination? d) =>
      d?.allowed(permissions) == true ? d : null;
  final field = allowed(s.fieldAction), plan = allowed(s.planAction);
  if (s.activeVisit && field != null) {
    return result(
        AviMood.active,
        'A visit is in progress. Continue when you’re ready',
        'Continue visit',
        field);
  }
  if (s.fieldDay == 'active' && field != null) {
    return result(
        AviMood.active,
        'Your field day is underway. Check your next stop',
        'My field day',
        field);
  }
  final tasks = s.actionable.where((q) => q.destination.allowed(permissions));
  if (tasks.isNotEmpty) {
    final q = tasks.first;
    return result(
        AviMood.attention, '${q.count} ${q.label}', 'Open task', q.destination);
  }
  final reviews = s.reviews.where((q) => q.destination.allowed(permissions));
  if (reviews.isNotEmpty) {
    final q = reviews.first;
    return result(
        AviMood.review,
        '${s.partial ? 'At least ' : ''}${reviews.fold<int>(0, (n, r) => n + r.count)} requests are waiting for your review',
        q.destination.path.contains('?request=')
            ? 'Review oldest'
            : 'Review requests',
        q.destination);
  }
  if (sync.pending > 0) {
    return result(
        AviMood.waiting,
        '${sync.pending} updates saved on this device. Final progress waits for sync',
        'Check sync',
        const AviDestination('/sync-issues', 'dashboard', AccessLevel.read));
  }
  if (s.planned != null &&
      s.completed != null &&
      s.planned! > s.completed! &&
      plan != null) {
    return result(
        AviMood.active,
        '${s.completedVisits ?? s.completed} visits completed. Your plan has more stops',
        'Today’s plan',
        plan);
  }
  if (!s.partial &&
      s.dayComplete &&
      s.planned != null &&
      s.planned! > 0 &&
      s.completed == s.planned) {
    return result(AviMood.complete,
        'Today’s planned visits and report are complete', 'Today’s plan', plan,
        event: 'day:${s.effectiveDate}:${s.eventId}');
  }
  final waiting = s.waiting.where((q) => q.destination.allowed(permissions));
  if (waiting.isNotEmpty) {
    final q = waiting.first;
    return result(
        AviMood.waiting,
        '${q.count} ${q.label}. No action needed from you',
        'Track request',
        q.destination);
  }
  if (s.fieldDay == 'not_started' && field != null) {
    return result(AviMood.ready, 'Ready for your round?', 'Check in', field);
  }
  return result(
      AviMood.ready,
      s.partial
          ? 'Some progress is unavailable. Refresh to check your day'
          : 'Your recorded day is here. Check your plan for the next step',
      plan == null ? 'Refresh progress' : 'Today’s plan',
      plan);
}
