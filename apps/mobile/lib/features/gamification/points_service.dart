import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/db/app_database.dart';

enum PointsAction {
  visitTierA,
  visitTierB,
  visitTierC,
  sameDayDcr,
  expenseWithReceipt,
  voiceNote,
  earlyBird, // before 10 AM
}

extension PointsActionValue on PointsAction {
  int get value => switch (this) {
        PointsAction.visitTierA => 50,
        PointsAction.visitTierB => 30,
        PointsAction.visitTierC => 15,
        PointsAction.sameDayDcr => 20,
        PointsAction.expenseWithReceipt => 10,
        PointsAction.voiceNote => 5,
        PointsAction.earlyBird => 10,
      };

  String get serverKey => switch (this) {
        PointsAction.visitTierA => 'visit.tier_a',
        PointsAction.visitTierB => 'visit.tier_b',
        PointsAction.visitTierC => 'visit.tier_c',
        PointsAction.sameDayDcr => 'dcr.same_day',
        PointsAction.expenseWithReceipt => 'expense.receipt',
        PointsAction.voiceNote => 'visit.voice_note',
        PointsAction.earlyBird => 'visit.early_bird',
      };
}

class PointsService {
  PointsService(this._ref);
  final Ref _ref;

  final _controller = StreamController<int>.broadcast();
  Stream<int> get pointsAdded => _controller.stream;

  /// Records points locally, then fires-and-forgets a sync to the server.
  Future<void> award({
    required String userId,
    required PointsAction action,
    String? entityId,
  }) async {
    final dbWrap = await _ref.read(appDatabaseProvider.future);
    final id = '${DateTime.now().microsecondsSinceEpoch}';
    await dbWrap.db.insert('points_ledger', {
      'id': id,
      'userId': userId,
      'action': action.serverKey,
      'points': action.value,
      'entityId': entityId,
      'createdAt': DateTime.now().toIso8601String(),
      'synced': 0,
    });
    _controller.add(action.value);
    _syncToServer(action, entityId);
  }

  void _syncToServer(PointsAction action, String? entityId) {
    () async {
      try {
        final dio = _ref.read(apiClientProvider);
        await dio.post<dynamic>('/gamification/points', data: {
          'action': action.serverKey,
          if (entityId != null) 'entityId': entityId,
        });
      } catch (_) {
        // Will be re-synced on next reconciliation pass.
      }
    }();
  }

  Future<int> totalPoints(String userId) async {
    final dbWrap = await _ref.read(appDatabaseProvider.future);
    final r = await dbWrap.db.rawQuery(
      'SELECT COALESCE(SUM(points),0) AS total FROM points_ledger WHERE userId=?',
      [userId],
    );
    return (r.first['total'] as int?) ?? 0;
  }

  void dispose() => _controller.close();
}

final pointsServiceProvider = Provider<PointsService>((ref) {
  final svc = PointsService(ref);
  ref.onDispose(svc.dispose);
  return svc;
});
