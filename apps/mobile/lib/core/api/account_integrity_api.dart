import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

class AccountIntegrityStatus {
  const AccountIntegrityStatus({
    required this.status,
    required this.caseId,
    required this.lockedAt,
    required this.activeStrikeCount,
    required this.strikes,
    required this.openCase,
    required this.complianceStatus,
    required this.hrmsStatus,
  });

  final String status; // ACTIVE | LOCKED
  final String? caseId;
  final DateTime? lockedAt;
  final int activeStrikeCount;
  final List<Map<String, dynamic>> strikes;
  final Map<String, dynamic>? openCase;
  final String complianceStatus;
  final String? hrmsStatus;

  /// When the rep's appeal on the open case was submitted, if it has been.
  ///
  /// Stored on `UnlockRequest.appeal` and returned with the case, so the screen
  /// can show the appeal as filed instead of offering the form again. Without
  /// it the rep had no way to tell whether their appeal had gone through and
  /// could submit repeatedly, each one silently overwriting the last.
  DateTime? get appealSubmittedAt {
    final appeal = openCase?['appeal'];
    if (appeal is! Map) return null;
    return DateTime.tryParse(appeal['submittedAt']?.toString() ?? '')?.toLocal();
  }

  String? get appealMessage {
    final appeal = openCase?['appeal'];
    return appeal is Map ? appeal['message']?.toString() : null;
  }

  bool get hasAppealed => appealSubmittedAt != null;

  bool get isLocked => status == 'LOCKED';
  bool get isRestricted => isLocked || complianceStatus != 'CLEAR';
  String get caseStatus => openCase?['status']?.toString() ?? complianceStatus;
  String? get finalDecision => openCase?['finalDecision']?.toString();
  String? get hrmsDeliveryStatus => openCase?['hrmsDeliveryStatus']?.toString();
  int get currentStage => (openCase?['currentStage'] as num?)?.toInt() ?? 1;
  List<Map<String, dynamic>> get timeline => ((openCase?['events'] as List?) ?? const [])
      .whereType<Map>().map((e) => e.cast<String, dynamic>()).toList();
  Map<String, dynamic>? get restoration {
    final rows = openCase?['restorationRequests'];
    return rows is List && rows.isNotEmpty && rows.first is Map
        ? (rows.first as Map).cast<String, dynamic>() : null;
  }
  bool get canRequestRestoration => finalDecision == 'BLOCK' && restoration == null;

  factory AccountIntegrityStatus.fromJson(Map<String, dynamic> json) {
    final user = (json['user'] as Map?)?.cast<String, dynamic>() ?? const {};
    final strikes = ((json['strikes'] as List?) ?? const [])
        .whereType<Map>()
        .map((e) => e.cast<String, dynamic>())
        .toList();
    final open = (json['openRequest'] as Map?)?.cast<String, dynamic>();
    return AccountIntegrityStatus(
      status: (user['accountStatus'] as String?) ?? 'ACTIVE',
      caseId: user['currentCaseId'] as String?,
      lockedAt: user['lockedAt'] != null ? DateTime.tryParse(user['lockedAt'] as String)?.toLocal() : null,
      activeStrikeCount: strikes.length,
      strikes: strikes,
      openCase: open,
      complianceStatus: (user['complianceStatus'] as String?) ?? 'CLEAR',
      hrmsStatus: user['hrmsStatus'] as String?,
    );
  }
}

class AccountIntegrityApi {
  AccountIntegrityApi(this._dio);
  final Dio _dio;

  Future<AccountIntegrityStatus> me() async {
    final r = await _dio.get<Map<String, dynamic>>('/account-integrity/me');
    return AccountIntegrityStatus.fromJson(r.data ?? const {});
  }

  Future<void> submitAppeal(String message) async {
    await _dio.post('/account-integrity/appeal', data: {'message': message});
  }

  Future<void> requestRestoration(String message) async {
    await _dio.post('/account-integrity/restoration-request', data: {'message': message});
  }
}

final accountIntegrityApiProvider = Provider<AccountIntegrityApi>(
  (ref) => AccountIntegrityApi(ref.watch(apiClientProvider)),
);

final accountIntegrityStatusProvider = FutureProvider<AccountIntegrityStatus>((ref) async {
  return ref.watch(accountIntegrityApiProvider).me();
});
