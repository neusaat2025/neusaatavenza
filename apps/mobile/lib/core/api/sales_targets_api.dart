import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// Per-rep sales targets, and progress against secondary orders.
///
/// A proper API module rather than a client inlined in the screen, which is what
/// the older activity-target screen does — it holds its own `Dio` calls and reads
/// untyped maps, so every widget that touches it casts by hand.
///
/// Only reps carry a number. Manager and territory figures arrive already summed
/// from the server and are never editable here: a second number free to disagree
/// with the first eventually does.

enum TargetPeriodType {
  monthly('monthly', 'Monthly'),
  quarterly('quarterly', 'Quarterly'),
  yearly('yearly', 'Yearly');

  const TargetPeriodType(this.wire, this.label);
  final String wire;
  final String label;

  static TargetPeriodType fromWire(String? value) => TargetPeriodType.values
      .firstWhere((t) => t.wire == value, orElse: () => TargetPeriodType.monthly);
}

class TargetPeriod {
  const TargetPeriod({required this.type, required this.key, required this.label});
  final TargetPeriodType type;
  final String key;
  final String label;

  factory TargetPeriod.fromJson(Map<String, dynamic> j) => TargetPeriod(
        type: TargetPeriodType.fromWire(j['type']?.toString()),
        key: (j['key'] ?? '').toString(),
        label: (j['label'] ?? '').toString(),
      );
}

class TargetRep {
  const TargetRep({
    required this.repId,
    required this.repName,
    required this.target,
    required this.achieved,
    required this.orders,
  });

  final String repId;
  final String repName;
  final double target;
  final double achieved;

  /// Orders counted, so a strong month reads differently from one lucky order.
  final int orders;

  factory TargetRep.fromJson(Map<String, dynamic> j) => TargetRep(
        repId: j['repId'].toString(),
        repName: (j['repName'] ?? '—').toString(),
        target: _num(j['target']),
        achieved: _num(j['achieved']),
        orders: (j['orders'] as num?)?.toInt() ?? 0,
      );
}

class TargetManagerGroup {
  const TargetManagerGroup({
    required this.managerId,
    required this.managerName,
    required this.reps,
    required this.target,
    required this.achieved,
  });

  final String? managerId;
  final String managerName;
  final List<TargetRep> reps;
  final double target;
  final double achieved;

  factory TargetManagerGroup.fromJson(Map<String, dynamic> j) => TargetManagerGroup(
        managerId: j['managerId']?.toString(),
        managerName: (j['managerName'] ?? 'No reporting manager').toString(),
        reps: (j['reps'] as List? ?? const [])
            .whereType<Map>()
            .map((r) => TargetRep.fromJson(Map<String, dynamic>.from(r)))
            .toList(),
        target: _num(j['target']),
        achieved: _num(j['achieved']),
      );
}

class TargetTerritoryGroup {
  const TargetTerritoryGroup({
    required this.territoryId,
    required this.territoryName,
    required this.managers,
    required this.target,
    required this.achieved,
  });

  final String? territoryId;
  final String territoryName;
  final List<TargetManagerGroup> managers;
  final double target;
  final double achieved;

  int get repCount => managers.fold(0, (n, m) => n + m.reps.length);

  factory TargetTerritoryGroup.fromJson(Map<String, dynamic> j) => TargetTerritoryGroup(
        territoryId: j['territoryId']?.toString(),
        territoryName: (j['territoryName'] ?? 'Unassigned').toString(),
        managers: (j['managers'] as List? ?? const [])
            .whereType<Map>()
            .map((m) => TargetManagerGroup.fromJson(Map<String, dynamic>.from(m)))
            .toList(),
        target: _num(j['target']),
        achieved: _num(j['achieved']),
      );
}

class TargetBoard {
  const TargetBoard({
    required this.period,
    required this.elapsed,
    required this.territories,
    required this.totalTarget,
    required this.totalAchieved,
    required this.repCount,
    required this.editable,
  });

  final TargetPeriod period;

  /// How far through the period we are, 0–1.
  ///
  /// The number that makes a mid-period percentage mean anything: 40% on the
  /// third of the month is ahead, and the same 40% on the twenty-eighth is not.
  final double elapsed;

  final List<TargetTerritoryGroup> territories;
  final double totalTarget;
  final double totalAchieved;
  final int repCount;

  /// The server's answer about whether this user may write, not a guess from the
  /// role — the tenant's RBAC matrix decides it.
  final bool editable;

  static const empty = TargetBoard(
    period: TargetPeriod(type: TargetPeriodType.monthly, key: '', label: '—'),
    elapsed: 0,
    territories: [],
    totalTarget: 0,
    totalAchieved: 0,
    repCount: 0,
    editable: false,
  );

  /// Every rep on the board, flat — for the dirty check and the save payload.
  Iterable<TargetRep> get allReps =>
      territories.expand((t) => t.managers).expand((m) => m.reps);

  factory TargetBoard.fromJson(Map<String, dynamic> j) {
    final total = j['total'] is Map ? Map<String, dynamic>.from(j['total'] as Map) : const {};
    return TargetBoard(
      period: TargetPeriod.fromJson(
        j['period'] is Map ? Map<String, dynamic>.from(j['period'] as Map) : const {},
      ),
      elapsed: _num(j['elapsed']),
      territories: (j['territories'] as List? ?? const [])
          .whereType<Map>()
          .map((t) => TargetTerritoryGroup.fromJson(Map<String, dynamic>.from(t)))
          .toList(),
      totalTarget: _num(total['target']),
      totalAchieved: _num(total['achieved']),
      repCount: (total['reps'] as num?)?.toInt() ?? 0,
      editable: j['editable'] == true,
    );
  }
}

double _num(dynamic value) =>
    value is num ? value.toDouble() : double.tryParse(value?.toString() ?? '') ?? 0;

class SalesTargetsApi {
  SalesTargetsApi(this._dio);
  final Dio _dio;

  Future<TargetBoard> board({TargetPeriodType? periodType, String? periodKey}) async {
    final r = await _dio.get<dynamic>('/sales-targets/board', queryParameters: {
      if (periodType != null) 'periodType': periodType.wire,
      if (periodKey != null) 'periodKey': periodKey,
    });
    if (r.data is! Map) return TargetBoard.empty;
    return TargetBoard.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// The periods that can be picked, and the tenant's cadence.
  ///
  /// Asked of the server rather than computed here, because the fiscal year
  /// starts in April: a client working out its own quarters would put January in
  /// the wrong one, and the two apps would disagree about what Q4 means.
  Future<({TargetPeriodType type, List<TargetPeriod> periods})> periods({
    TargetPeriodType? periodType,
  }) async {
    final r = await _dio.get<dynamic>('/sales-targets/periods', queryParameters: {
      if (periodType != null) 'periodType': periodType.wire,
    });
    final data = r.data is Map ? Map<String, dynamic>.from(r.data as Map) : const {};
    final type = TargetPeriodType.fromWire(data['periodType']?.toString());
    return (
      type: type,
      periods: (data['periods'] as List? ?? const [])
          .whereType<Map>()
          .map((p) => TargetPeriod.fromJson({...Map<String, dynamic>.from(p), 'type': type.wire}))
          .toList(),
    );
  }

  /// Save the whole screenful at once — a planning session is one act, and half
  /// of it committed is worse than none.
  Future<({int saved, int skipped})> save({
    required TargetPeriodType periodType,
    required String periodKey,
    required Map<String, double> amounts,
  }) async {
    final r = await _dio.put<dynamic>('/sales-targets', data: {
      'periodType': periodType.wire,
      'periodKey': periodKey,
      'entries': [
        for (final entry in amounts.entries) {'repId': entry.key, 'amount': entry.value},
      ],
    });
    final data = r.data is Map ? Map<String, dynamic>.from(r.data as Map) : const {};
    return (
      saved: (data['saved'] as num?)?.toInt() ?? 0,
      skipped: (data['skipped'] as num?)?.toInt() ?? 0,
    );
  }
}

final salesTargetsApiProvider =
    Provider<SalesTargetsApi>((ref) => SalesTargetsApi(ref.watch(apiClientProvider)));

/// The board for a chosen period. `null` means "whatever the tenant's cadence is".
final salesTargetBoardProvider = FutureProvider.family<TargetBoard, String?>(
  (ref, periodKey) => ref.watch(salesTargetsApiProvider).board(
        periodKey: periodKey == null || periodKey.isEmpty ? null : periodKey,
      ),
);

final salesTargetPeriodsProvider =
    FutureProvider<({TargetPeriodType type, List<TargetPeriod> periods})>(
  (ref) => ref.watch(salesTargetsApiProvider).periods(),
);
