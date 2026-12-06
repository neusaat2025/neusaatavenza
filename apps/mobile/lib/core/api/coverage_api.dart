import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// `YYYY-MM` for a month.
String coverageMonthKey(DateTime d) =>
    '${d.year}-${d.month.toString().padLeft(2, '0')}';

/// The non-doctor universes coverage is also tracked against.
enum CoverageEntity { doctors, chemists, farms }

extension CoverageEntityX on CoverageEntity {
  String get label => switch (this) {
        CoverageEntity.doctors => 'Doctors',
        CoverageEntity.chemists => 'Chemists',
        CoverageEntity.farms => 'Farms',
      };

  /// Path segment for `/coverage/me/<x>` and `/coverage/team/<x>`.
  String get path => name;
}

class CoveragePlan {
  const CoveragePlan({
    required this.tierAFreq,
    required this.tierBFreq,
    required this.tierCFreq,
    required this.coverageTargetPct,
    this.repId,
  });

  final int tierAFreq;
  final int tierBFreq;
  final int tierCFreq;
  final int coverageTargetPct;

  /// Whose plan this is — needed to save targets for a team member.
  final String? repId;

  /// The API's fallback when a rep has no saved plan.
  static const fallback = CoveragePlan(
    tierAFreq: 2,
    tierBFreq: 1,
    tierCFreq: 1,
    coverageTargetPct: 80,
  );

  /// Monthly visit target for a tier.
  int freqFor(String tier) => switch (tier) {
        'A' => tierAFreq,
        'C' => tierCFreq,
        _ => tierBFreq,
      };

  CoveragePlan copyWith({
    int? tierAFreq,
    int? tierBFreq,
    int? tierCFreq,
    int? coverageTargetPct,
  }) =>
      CoveragePlan(
        repId: repId,
        tierAFreq: tierAFreq ?? this.tierAFreq,
        tierBFreq: tierBFreq ?? this.tierBFreq,
        tierCFreq: tierCFreq ?? this.tierCFreq,
        coverageTargetPct: coverageTargetPct ?? this.coverageTargetPct,
      );

  factory CoveragePlan.fromJson(Map<String, dynamic> j) => CoveragePlan(
        repId: j['repId'] as String?,
        tierAFreq: (j['tierAFreq'] as num?)?.toInt() ?? 2,
        tierBFreq: (j['tierBFreq'] as num?)?.toInt() ?? 1,
        tierCFreq: (j['tierCFreq'] as num?)?.toInt() ?? 1,
        coverageTargetPct: (j['coverageTargetPct'] as num?)?.toInt() ?? 80,
      );
}

class CoverageTier {
  const CoverageTier({
    required this.universe,
    required this.visited,
    required this.totalCalls,
  });

  final int universe;
  final int visited;

  /// Completed calls on this tier's doctors this month. This was missing from
  /// the model, so frequency compliance — the whole point of the per-tier
  /// targets — could not be computed on mobile at all.
  final int totalCalls;

  int get pct => universe == 0 ? 0 : ((visited / universe) * 100).round();

  /// Average completed calls per doctor actually met, to 1dp.
  double get avgCalls =>
      visited == 0 ? 0 : (totalCalls / visited * 10).round() / 10;

  /// Whether the average call rate clears the plan's target for this tier.
  bool meetsFrequency(int target) => avgCalls >= target;

  factory CoverageTier.fromJson(Map<String, dynamic>? j) => CoverageTier(
        universe: (j?['universe'] as num?)?.toInt() ?? 0,
        visited: (j?['visited'] as num?)?.toInt() ?? 0,
        totalCalls: (j?['totalCalls'] as num?)?.toInt() ?? 0,
      );
}

class CoverageMetrics {
  const CoverageMetrics({
    required this.month,
    required this.coveragePct,
    required this.callAverage,
    required this.universe,
    required this.visited,
    required this.totalCalls,
    required this.missedCount,
    required this.overdueCount,
    required this.byTier,
  });

  final String month;
  final int coveragePct;
  final double callAverage;
  final int universe;
  final int visited;
  final int totalCalls;
  final int missedCount;

  /// In the universe but not met this month.
  final int overdueCount;
  final Map<String, CoverageTier> byTier;

  CoverageTier tier(String t) => byTier[t] ?? const CoverageTier(universe: 0, visited: 0, totalCalls: 0);

  factory CoverageMetrics.fromJson(Map<String, dynamic> j) {
    final bt = (j['byTier'] as Map?)?.cast<String, dynamic>() ?? const {};
    return CoverageMetrics(
      month: (j['month'] as String?) ?? '',
      coveragePct: (j['coveragePct'] as num?)?.toInt() ?? 0,
      callAverage: (j['callAverage'] as num?)?.toDouble() ?? 0,
      universe: (j['universe'] as num?)?.toInt() ?? 0,
      visited: (j['visited'] as num?)?.toInt() ?? 0,
      totalCalls: (j['totalCalls'] as num?)?.toInt() ?? 0,
      missedCount: (j['missedCount'] as num?)?.toInt() ?? 0,
      overdueCount: (j['overdueCount'] as num?)?.toInt() ?? 0,
      byTier: {
        'A': CoverageTier.fromJson(bt['A'] as Map<String, dynamic>?),
        'B': CoverageTier.fromJson(bt['B'] as Map<String, dynamic>?),
        'C': CoverageTier.fromJson(bt['C'] as Map<String, dynamic>?),
      },
    );
  }
}

/// Chemist / farm coverage — no tier breakdown, no missed count.
class EntityCoverageMetrics {
  const EntityCoverageMetrics({
    required this.month,
    required this.entity,
    required this.universe,
    required this.visited,
    required this.coveragePct,
    required this.callAverage,
    required this.totalCalls,
    required this.overdueCount,
  });

  final String month;
  final String entity;
  final int universe;
  final int visited;
  final int coveragePct;
  final double callAverage;
  final int totalCalls;
  final int overdueCount;

  factory EntityCoverageMetrics.fromJson(Map<String, dynamic> j) => EntityCoverageMetrics(
        month: (j['month'] as String?) ?? '',
        entity: (j['entity'] as String?) ?? 'chemist',
        universe: (j['universe'] as num?)?.toInt() ?? 0,
        visited: (j['visited'] as num?)?.toInt() ?? 0,
        coveragePct: (j['coveragePct'] as num?)?.toInt() ?? 0,
        callAverage: (j['callAverage'] as num?)?.toDouble() ?? 0,
        totalCalls: (j['totalCalls'] as num?)?.toInt() ?? 0,
        overdueCount: (j['overdueCount'] as num?)?.toInt() ?? 0,
      );
}

class CoverageData {
  const CoverageData({required this.plan, required this.metrics});
  final CoveragePlan plan;
  final CoverageMetrics metrics;
}

/// A rep's scorecard, as a manager sees it.
class RepCoverageDetail {
  const RepCoverageDetail({
    required this.repId,
    required this.repName,
    required this.plan,
    required this.metrics,
    this.repEmail,
  });

  final String repId;
  final String repName;
  final String? repEmail;
  final CoveragePlan plan;
  final CoverageMetrics metrics;

  factory RepCoverageDetail.fromJson(Map<String, dynamic> j) {
    final rep = (j['rep'] as Map?)?.cast<String, dynamic>() ?? const {};
    return RepCoverageDetail(
      repId: (rep['id'] ?? '').toString(),
      repName: (rep['name'] as String?) ?? 'Rep',
      repEmail: rep['email'] as String?,
      plan: CoveragePlan.fromJson((j['plan'] as Map?)?.cast<String, dynamic>() ?? const {}),
      metrics: CoverageMetrics.fromJson((j['metrics'] as Map?)?.cast<String, dynamic>() ?? const {}),
    );
  }
}

/// One row of the team scorecard: a rep plus their doctor metrics.
class TeamCoverageRow {
  const TeamCoverageRow({required this.repId, required this.repName, required this.metrics});
  final String repId;
  final String repName;
  final CoverageMetrics metrics;

  factory TeamCoverageRow.fromJson(Map<String, dynamic> j) => TeamCoverageRow(
        repId: (j['repId'] ?? '').toString(),
        repName: (j['repName'] as String?) ?? 'Rep',
        // The row is the metrics object with two extra keys, not a nested one.
        metrics: CoverageMetrics.fromJson(j),
      );
}

/// One row of the team chemist/farm scorecard.
class TeamEntityCoverageRow {
  const TeamEntityCoverageRow({required this.repId, required this.repName, required this.metrics});
  final String repId;
  final String repName;
  final EntityCoverageMetrics metrics;

  factory TeamEntityCoverageRow.fromJson(Map<String, dynamic> j) => TeamEntityCoverageRow(
        repId: (j['repId'] ?? '').toString(),
        repName: (j['repName'] as String?) ?? 'Rep',
        metrics: EntityCoverageMetrics.fromJson(j),
      );
}

class CoverageGap {
  const CoverageGap({
    required this.doctorId,
    required this.name,
    this.specialty,
    this.city,
    this.tier,
    this.gapDays,
    this.lastVisitAt,
    this.hasOverduePlan = false,
  });

  final String doctorId;
  final String name;
  final String? specialty;
  final String? city;
  final String? tier;
  final int? gapDays;

  /// Last completed visit. Was absent from the model, so mobile could not show
  /// *when* a doctor was last seen — only how long ago in days.
  final DateTime? lastVisitAt;

  /// A visit was planned for this month but its time passed without being
  /// completed. Web offers "Reschedule" rather than "Plan visit" for these;
  /// mobile did not model the flag at all.
  final bool hasOverduePlan;

  factory CoverageGap.fromJson(Map<String, dynamic> j) => CoverageGap(
        doctorId: (j['doctorId'] ?? '').toString(),
        name: (j['name'] as String?) ?? 'Doctor',
        specialty: j['specialty'] as String?,
        city: j['city'] as String?,
        tier: j['tier'] as String?,
        gapDays: (j['gapDays'] as num?)?.toInt(),
        lastVisitAt: DateTime.tryParse((j['lastVisitAt'] ?? '').toString())?.toLocal(),
        hasOverduePlan: j['hasOverduePlan'] == true,
      );
}

class CoverageApi {
  CoverageApi(this._dio);
  final Dio _dio;

  static Map<String, dynamic> _monthQuery(String? month) =>
      {if (month != null && month.isNotEmpty) 'month': month};

  /// Calling rep's scorecard and their plan targets.
  Future<CoverageData> mine({String? month}) async {
    final r = await _dio.get<dynamic>('/coverage/me', queryParameters: _monthQuery(month));
    final m = r.data as Map<String, dynamic>;
    return CoverageData(
      plan: CoveragePlan.fromJson((m['plan'] as Map?)?.cast<String, dynamic>() ?? const {}),
      metrics: CoverageMetrics.fromJson((m['metrics'] as Map?)?.cast<String, dynamic>() ?? const {}),
    );
  }

  Future<List<CoverageGap>> gaps({String? month}) async {
    final r = await _dio.get<dynamic>('/coverage/me/gaps', queryParameters: _monthQuery(month));
    return _gapItems(r.data);
  }

  /// Chemist or farm coverage for the calling rep.
  Future<EntityCoverageMetrics> entity(CoverageEntity entity, {String? month}) async {
    final r = await _dio.get<dynamic>('/coverage/me/${entity.path}',
        queryParameters: _monthQuery(month));
    final raw = r.data is Map ? r.data['metrics'] : null;
    return EntityCoverageMetrics.fromJson(
        (raw as Map?)?.cast<String, dynamic>() ?? const {});
  }

  /// Manager: coverage across the team, best first.
  Future<List<TeamCoverageRow>> team({String? month}) async {
    final r = await _dio.get<dynamic>('/coverage/team', queryParameters: _monthQuery(month));
    return _items(r.data, TeamCoverageRow.fromJson);
  }

  /// Manager: team chemist/farm coverage.
  Future<List<TeamEntityCoverageRow>> teamEntity(CoverageEntity entity, {String? month}) async {
    final r = await _dio.get<dynamic>('/coverage/team/${entity.path}',
        queryParameters: _monthQuery(month));
    return _items(r.data, TeamEntityCoverageRow.fromJson);
  }

  /// Manager: one rep's full scorecard.
  Future<RepCoverageDetail> rep(String repId, {String? month}) async {
    final r = await _dio.get<dynamic>('/coverage/rep/$repId', queryParameters: _monthQuery(month));
    return RepCoverageDetail.fromJson(r.data as Map<String, dynamic>);
  }

  /// Manager: one rep's overdue list.
  Future<List<CoverageGap>> repGaps(String repId, {String? month}) async {
    final r = await _dio.get<dynamic>('/coverage/rep/$repId/gaps',
        queryParameters: _monthQuery(month));
    return _gapItems(r.data);
  }

  /// Upsert frequency targets — own, or a visible rep's when [repId] is given.
  Future<CoveragePlan> savePlan(CoveragePlan plan, {String? repId}) async {
    final r = await _dio.put<dynamic>('/coverage/plan', data: {
      if (repId != null) 'repId': repId,
      'tierAFreq': plan.tierAFreq,
      'tierBFreq': plan.tierBFreq,
      'tierCFreq': plan.tierCFreq,
      'coverageTargetPct': plan.coverageTargetPct,
    });
    return CoveragePlan.fromJson(r.data as Map<String, dynamic>);
  }

  static List<CoverageGap> _gapItems(Object? data) =>
      _items(data, CoverageGap.fromJson);

  static List<T> _items<T>(Object? data, T Function(Map<String, dynamic>) build) {
    final raw = data is Map ? data['items'] : data;
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(build).toList();
  }
}

final coverageApiProvider = Provider<CoverageApi>((ref) => CoverageApi(ref.watch(apiClientProvider)));

/// Scorecard for a month (`YYYY-MM`, empty string = current month).
final myCoverageProvider = FutureProvider.family<CoverageData, String>(
  (ref, month) => ref.watch(coverageApiProvider).mine(month: month),
);

final coverageGapsProvider = FutureProvider.family<List<CoverageGap>, String>(
  (ref, month) => ref.watch(coverageApiProvider).gaps(month: month),
);

/// Gaps keyed by month, as the tour planner needs them: a doctor is flagged in
/// the day editor when they are due but unvisited that month.
final coverageGapsForMonthProvider = coverageGapsProvider;

typedef EntityQuery = ({CoverageEntity entity, String month});

final entityCoverageProvider =
    FutureProvider.family<EntityCoverageMetrics, EntityQuery>(
  (ref, q) => ref.watch(coverageApiProvider).entity(q.entity, month: q.month),
);

final teamCoverageProvider = FutureProvider.family<List<TeamCoverageRow>, String>(
  (ref, month) => ref.watch(coverageApiProvider).team(month: month),
);

final teamEntityCoverageProvider =
    FutureProvider.family<List<TeamEntityCoverageRow>, EntityQuery>(
  (ref, q) => ref.watch(coverageApiProvider).teamEntity(q.entity, month: q.month),
);

typedef RepQuery = ({String repId, String month});

final repCoverageProvider = FutureProvider.family<RepCoverageDetail, RepQuery>(
  (ref, q) => ref.watch(coverageApiProvider).rep(q.repId, month: q.month),
);

final repCoverageGapsProvider = FutureProvider.family<List<CoverageGap>, RepQuery>(
  (ref, q) => ref.watch(coverageApiProvider).repGaps(q.repId, month: q.month),
);
