class RepStatus {
  const RepStatus({
    required this.userId,
    required this.name,
    required this.visitsToday,
    required this.plannedToday,
    required this.dcrPending,
    required this.lastSeen,
    this.lat,
    this.lng,
    this.avatarUrl,
  });

  final String userId;
  final String name;
  final int visitsToday;
  final int plannedToday;
  final int dcrPending;
  final DateTime lastSeen;
  final double? lat;
  final double? lng;
  final String? avatarUrl;

  /// green = on track, amber = behind, red = no activity today.
  String get healthColor {
    final completion = plannedToday == 0 ? 0 : visitsToday / plannedToday;
    final stale = DateTime.now().difference(lastSeen).inHours > 24;
    if (stale || visitsToday == 0) return 'red';
    if (completion >= 0.7) return 'green';
    return 'amber';
  }

  factory RepStatus.fromJson(Map<String, dynamic> j) => RepStatus(
        userId: j['userId'] as String,
        name: j['name'] as String? ?? '',
        visitsToday: (j['visitsToday'] as num?)?.toInt() ?? 0,
        plannedToday: (j['plannedToday'] as num?)?.toInt() ?? 0,
        dcrPending: (j['dcrPending'] as num?)?.toInt() ?? 0,
        lastSeen: DateTime.tryParse(j['lastSeen'] as String? ?? '') ?? DateTime.now(),
        lat: (j['lat'] as num?)?.toDouble(),
        lng: (j['lng'] as num?)?.toDouble(),
        avatarUrl: j['avatarUrl'] as String?,
      );
}

class PendingDcr {
  const PendingDcr({
    required this.id,
    required this.repName,
    required this.doctorName,
    required this.narrative,
    required this.submittedAt,
    this.feedbackScore,
  });
  final String id;
  final String repName;
  final String doctorName;
  final String narrative;
  final DateTime submittedAt;
  final int? feedbackScore;

  factory PendingDcr.fromJson(Map<String, dynamic> j) => PendingDcr(
        id: j['id'] as String,
        repName: j['repName'] as String? ?? '',
        doctorName: j['doctorName'] as String? ?? '',
        narrative: j['narrative'] as String? ?? '',
        submittedAt:
            DateTime.tryParse(j['submittedAt'] as String? ?? '') ?? DateTime.now(),
        feedbackScore: (j['feedbackScore'] as num?)?.toInt(),
      );
}

class CoverageGap {
  const CoverageGap({
    required this.doctorId,
    required this.doctorName,
    required this.tier,
    required this.reason,
    this.daysSinceLastVisit,
  });
  final String doctorId;
  final String doctorName;
  final String tier;
  final String reason;
  final int? daysSinceLastVisit;

  factory CoverageGap.fromJson(Map<String, dynamic> j) => CoverageGap(
        doctorId: j['doctorId'] as String,
        doctorName: j['doctorName'] as String? ?? '',
        tier: j['tier'] as String? ?? 'C',
        reason: j['reason'] as String? ?? '',
        daysSinceLastVisit: (j['daysSinceLastVisit'] as num?)?.toInt(),
      );
}
