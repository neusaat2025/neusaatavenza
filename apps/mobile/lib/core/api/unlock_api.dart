import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'compliance_api.dart' show humaniseComplianceFlag;
import 'dio_client.dart';

/// The lifecycle of an access-review case.
///
/// PENDING — a manager can review it.
/// ESCALATED — a manager passed it up; an admin makes the final call.
/// REVIEWED / CLOSED — read-only.
enum UnlockStatus {
  pending('PENDING', 'Pending'),
  escalated('ESCALATED', 'Needs admin'),
  finalBlocked('FINAL_BLOCKED', 'Blocked'),
  reviewed('REVIEWED', 'Reviewed'),
  closed('CLOSED', 'Closed');

  const UnlockStatus(this.wire, this.label);
  final String wire;
  final String label;

  /// Only these two states accept a decision; the rest are read-only.
  bool get isActionable => this == UnlockStatus.pending || this == UnlockStatus.escalated;

  static UnlockStatus fromWire(String? value) =>
      UnlockStatus.values.firstWhere((s) => s.wire == value, orElse: () => UnlockStatus.pending);
}

enum UnlockResolution {
  clear('CLEAR', 'Clear restriction'),
  block('BLOCK', 'Block access');

  const UnlockResolution(this.wire, this.label);
  final String wire;
  final String label;

  static UnlockResolution? fromWire(String? value) {
    if (value == null) return null;
    if (value == 'UNLOCKED' || value == 'WARNED') return UnlockResolution.clear;
    if (value == 'TERMINATED') return UnlockResolution.block;
    for (final r in UnlockResolution.values) {
      if (r.wire == value) return r;
    }
    return null;
  }
}

/// Which decisions each reviewer may record.
///
/// A manager can restore, warn, or escalate — but **not** terminate. An admin
/// is the endpoint of the workflow, so they get the final options and no
/// escalation. Mobile previously offered all four to everyone, which let a
/// manager terminate an account that web would only ever let them escalate.
List<UnlockResolution> unlockResolutionsFor({required bool isAdmin}) =>
    const [UnlockResolution.clear, UnlockResolution.block];

class UnlockReviewStep {
  const UnlockReviewStep({required this.level, required this.label, required this.status});
  final int level;
  final String label;
  final String status;

  factory UnlockReviewStep.fromJson(Map<String, dynamic> json) => UnlockReviewStep(
        level: (json['level'] as num?)?.toInt() ?? 0,
        label: (json['label'] ?? 'Review').toString(),
        status: (json['status'] ?? 'PENDING').toString(),
      );
}

/// Human-readable strike reasons, matching web's `STRIKE_LABELS`.
const strikeLabels = <String, String>{
  'HIGH_INTEGRITY_SCORE': 'High integrity score',
  'REPEATED_MEDIUM_SCORES': 'Repeated medium scores',
  'MOCK_LOCATION_SUSPECTED': 'Mock location suspected',
  'LOCATION_VARIANCE_HIGH': 'High location variance',
  'WEEKLY_PATTERN_FLAGGED': 'Weekly pattern flagged',
  'MANUAL_ADMIN': 'Manual review',
};

String humaniseStrike(String reason) =>
    strikeLabels[reason] ?? reason.replaceAll('_', ' ').toLowerCase();

/// Re-exported so the access-review screen shows the same flag names the
/// compliance screen does.
String humaniseFlag(String flag) => humaniseComplianceFlag(flag);

/// Severity band shared by strike scores and flagged-visit scores on this
/// screen: ≥81 danger, ≥61 warning, else neutral.
enum UnlockScoreTone { danger, warning, neutral }

UnlockScoreTone unlockScoreTone(int score) {
  if (score >= 81) return UnlockScoreTone.danger;
  if (score >= 61) return UnlockScoreTone.warning;
  return UnlockScoreTone.neutral;
}

class UnlockAppeal {
  const UnlockAppeal({required this.message, this.submittedAt});
  final String message;
  final DateTime? submittedAt;
}

class UnlockPerson {
  const UnlockPerson({required this.id, required this.name, required this.email});
  final String id;
  final String name;
  final String email;
}

class UnlockCaseSummary {
  const UnlockCaseSummary({
    required this.caseId,
    required this.repId,
    required this.repName,
    required this.status,
    required this.createdAt,
    required this.lockReason,
    required this.strikeIds,
    required this.version,
    required this.currentStage,
    required this.reviewSteps,
    this.availableActions,
    this.repEmail,
    this.resolution,
    this.unlockReason,
    this.reviewedAt,
    this.reviewer,
    this.appeal,
  });

  final String caseId;
  final String repId;
  final String repName;
  final String? repEmail;
  final UnlockStatus status;
  final DateTime createdAt;
  final Map<String, dynamic> lockReason;
  final List<String> strikeIds;
  final int version;
  final int currentStage;
  final List<UnlockReviewStep> reviewSteps;
  final List<String>? availableActions;
  bool get canRecordDecision => availableActions == null || availableActions!.isNotEmpty;
  bool get canMakeFinalDecision => availableActions?.contains('CLEAR') ?? isFinalStage;
  final UnlockResolution? resolution;
  final String? unlockReason;
  final DateTime? reviewedAt;
  final UnlockPerson? reviewer;
  final UnlockAppeal? appeal;

  bool get isFinalStage => reviewSteps.isNotEmpty &&
      currentStage == reviewSteps.map((step) => step.level).reduce((a, b) => a > b ? a : b);
  String get currentStageLabel => reviewSteps
      .where((step) => step.level == currentStage)
      .map((step) => step.label)
      .firstOrNull ?? 'Review level $currentStage';
  String get nextStageLabel => reviewSteps
      .where((step) => step.level == currentStage + 1)
      .map((step) => step.label)
      .firstOrNull ?? 'the next review level';

  /// One-line reason, matching web's `reasonSummary`: a named reason if the
  /// lock payload has one, else the active-flag count, else a generic label.
  String get reasonSummary {
    final reason = lockReason['reason'];
    if (reason is String) return humaniseStrike(reason);
    final count = lockReason['activeCount'];
    if (count is num) return '${count.toInt()} active flags';
    return 'Multiple flags';
  }

  factory UnlockCaseSummary.fromJson(Map<String, dynamic> j) {
    final rep = (j['rep'] as Map?)?.cast<String, dynamic>();
    final reviewer = (j['reviewer'] as Map?)?.cast<String, dynamic>();
    final appeal = (j['appeal'] as Map?)?.cast<String, dynamic>();
    return UnlockCaseSummary(
      caseId: j['caseId'].toString(),
      repId: (rep?['id'] ?? j['repId'] ?? '').toString(),
      repName: (rep?['name'] ?? '(unknown)').toString(),
      repEmail: rep?['email']?.toString(),
      status: UnlockStatus.fromWire(j['status']?.toString()),
      createdAt: DateTime.tryParse(j['createdAt']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
      lockReason: (j['lockReason'] as Map?)?.cast<String, dynamic>() ?? const {},
      strikeIds: ((j['strikeIds'] as List?) ?? const []).map((e) => e.toString()).toList(),
      version: (j['version'] as num?)?.toInt() ?? 1,
      availableActions: (j['availableActions'] as List?)?.map((action) => action.toString()).toList(),
      currentStage: (j['currentStage'] as num?)?.toInt() ?? 1,
      reviewSteps: ((j['reviewSteps'] as List?) ?? const [])
          .whereType<Map>()
          .map((step) => UnlockReviewStep.fromJson(step.cast<String, dynamic>()))
          .toList(),
      resolution: UnlockResolution.fromWire(j['resolution']?.toString()),
      unlockReason: j['unlockReason']?.toString(),
      reviewedAt: j['reviewedAt'] == null ? null : DateTime.tryParse(j['reviewedAt'].toString())?.toLocal(),
      reviewer: reviewer == null
          ? null
          : UnlockPerson(
              id: reviewer['id'].toString(),
              name: (reviewer['name'] ?? '').toString(),
              email: (reviewer['email'] ?? '').toString(),
            ),
      appeal: appeal == null || appeal['message'] == null
          ? null
          : UnlockAppeal(
              message: appeal['message'].toString(),
              submittedAt: appeal['submittedAt'] == null
                  ? null
                  : DateTime.tryParse(appeal['submittedAt'].toString())?.toLocal(),
            ),
    );
  }
}

class StrikeRecord {
  const StrikeRecord({
    required this.id,
    required this.reason,
    required this.issuedAt,
    required this.isExpired,
    this.fraudScore,
    this.visitId,
  });

  final String id;
  final String reason;
  final int? fraudScore;
  final String? visitId;
  final DateTime issuedAt;
  final bool isExpired;

  String get label => humaniseStrike(reason);

  factory StrikeRecord.fromJson(Map<String, dynamic> j) => StrikeRecord(
        id: j['id'].toString(),
        reason: (j['reason'] ?? '').toString(),
        fraudScore: (j['fraudScore'] as num?)?.toInt(),
        visitId: j['visitId']?.toString(),
        issuedAt: DateTime.tryParse(j['issuedAt']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
        isExpired: j['isExpired'] as bool? ?? false,
      );
}

class UnlockCaseVisit {
  const UnlockCaseVisit({
    required this.id,
    required this.fraudScore,
    required this.flags,
    required this.createdAt,
    this.latitude,
    this.longitude,
    this.scheduledAt,
  });

  final String id;
  final int fraudScore;

  /// A list of flag keys — *not* a map. Mobile previously stringified this as
  /// a `Map`, which always produced an empty subtitle.
  final List<String> flags;
  final DateTime createdAt;
  final double? latitude;
  final double? longitude;
  final DateTime? scheduledAt;

  bool get hasLocation => latitude != null && longitude != null;

  factory UnlockCaseVisit.fromJson(Map<String, dynamic> j) {
    final visit = (j['visit'] as Map?)?.cast<String, dynamic>();
    return UnlockCaseVisit(
      id: j['id'].toString(),
      fraudScore: (j['fraudScore'] as num?)?.toInt() ?? 0,
      flags: ((j['flags'] as List?) ?? const []).map((f) => f.toString()).toList(),
      createdAt: DateTime.tryParse(j['createdAt']?.toString() ?? '')?.toLocal() ?? DateTime.now(),
      latitude: (visit?['latitude'] as num?)?.toDouble(),
      longitude: (visit?['longitude'] as num?)?.toDouble(),
      scheduledAt: visit?['scheduledAt'] == null
          ? null
          : DateTime.tryParse(visit!['scheduledAt'].toString())?.toLocal(),
    );
  }
}

class UnlockCaseDetail {
  const UnlockCaseDetail({required this.caseData, required this.strikes, required this.recentVisits});
  final UnlockCaseSummary caseData;
  final List<StrikeRecord> strikes;
  final List<UnlockCaseVisit> recentVisits;

  factory UnlockCaseDetail.fromJson(Map<String, dynamic> j) => UnlockCaseDetail(
        caseData: UnlockCaseSummary.fromJson((j['case'] as Map).cast<String, dynamic>()),
        strikes: ((j['strikes'] as List?) ?? const [])
            .whereType<Map>()
            .map((e) => StrikeRecord.fromJson(e.cast<String, dynamic>()))
            .toList(),
        recentVisits: ((j['recentVisits'] as List?) ?? const [])
            .whereType<Map>()
            .map((e) => UnlockCaseVisit.fromJson(e.cast<String, dynamic>()))
            .toList(),
      );
}

class UnlockApi {
  UnlockApi(this._dio);
  final Dio _dio;

  /// Lists cases in one lifecycle state. The status filter was missing
  /// entirely before, so only PENDING cases were ever reachable and a
  /// reviewed or escalated case could not be looked up at all.
  Future<List<UnlockCaseSummary>> list(UnlockStatus status) async {
    final r = await _dio.get<dynamic>(
      '/account-integrity/unlock-requests',
      queryParameters: {'status': status.wire},
    );
    final raw = r.data;
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((e) => UnlockCaseSummary.fromJson(e.cast<String, dynamic>()))
        .toList();
  }

  Future<UnlockCaseDetail> get(String caseId) async {
    final r = await _dio.get<Map<String, dynamic>>('/account-integrity/unlock-requests/$caseId');
    return UnlockCaseDetail.fromJson(r.data ?? const {});
  }

  Future<void> review({
    required String caseId,
    required String action,
    required String reason,
    required int version,
    UnlockResolution? recommendation,
  }) async {
    await _dio.post(
      '/account-integrity/unlock-requests/$caseId/review',
      data: {
        'action': action,
        'unlockReason': reason,
        'version': version,
        'confirmed': true,
        if (recommendation != null) 'recommendation': recommendation.wire,
      },
    );
  }
}

final unlockApiProvider = Provider<UnlockApi>((ref) => UnlockApi(ref.watch(apiClientProvider)));

final unlockCasesProvider = FutureProvider.family<List<UnlockCaseSummary>, UnlockStatus>(
  (ref, status) => ref.watch(unlockApiProvider).list(status),
);

final unlockCaseDetailProvider =
    FutureProvider.family<UnlockCaseDetail, String>((ref, caseId) => ref.watch(unlockApiProvider).get(caseId));
