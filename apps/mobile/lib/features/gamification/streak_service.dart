import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart';

import '../../core/db/app_database.dart';

class StreakState {
  const StreakState({
    required this.current,
    required this.longest,
    this.lastActiveDate,
    this.milestoneJustHit,
  });
  final int current;
  final int longest;
  final DateTime? lastActiveDate;
  final int? milestoneJustHit; // 3 | 7 | 30 if just crossed
}

class StreakService {
  StreakService(this._ref);
  final Ref _ref;

  static const _milestones = [3, 7, 30];
  final _controller = StreamController<StreakState>.broadcast();
  Stream<StreakState> get changes => _controller.stream;

  Future<StreakState> recordActivity(String userId) async {
    final dbWrap = await _ref.read(appDatabaseProvider.future);
    final db = dbWrap.db;

    final today = _dayKey(DateTime.now());
    final rows = await db.query('streaks', where: 'userId=?', whereArgs: [userId]);

    int current = 0;
    int longest = 0;
    String? last;
    if (rows.isNotEmpty) {
      current = rows.first['currentStreak'] as int? ?? 0;
      longest = rows.first['longestStreak'] as int? ?? 0;
      last = rows.first['lastActiveDate'] as String?;
    }

    int? milestoneJustHit;
    if (last == today) {
      // already counted today
    } else {
      if (last != null && _isYesterday(last, today)) {
        current += 1;
      } else {
        current = 1;
      }
      if (current > longest) longest = current;
      if (_milestones.contains(current)) milestoneJustHit = current;

      await db.insert(
        'streaks',
        {
          'userId': userId,
          'currentStreak': current,
          'longestStreak': longest,
          'lastActiveDate': today,
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    }

    final state = StreakState(
      current: current,
      longest: longest,
      lastActiveDate: DateTime.tryParse(today),
      milestoneJustHit: milestoneJustHit,
    );
    _controller.add(state);
    return state;
  }

  Future<StreakState> read(String userId) async {
    final dbWrap = await _ref.read(appDatabaseProvider.future);
    final rows = await dbWrap.db.query('streaks', where: 'userId=?', whereArgs: [userId]);
    if (rows.isEmpty) return const StreakState(current: 0, longest: 0);
    return StreakState(
      current: rows.first['currentStreak'] as int? ?? 0,
      longest: rows.first['longestStreak'] as int? ?? 0,
      lastActiveDate: DateTime.tryParse(rows.first['lastActiveDate'] as String? ?? ''),
    );
  }

  String _dayKey(DateTime d) =>
      '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  bool _isYesterday(String last, String today) {
    final l = DateTime.tryParse(last);
    final t = DateTime.tryParse(today);
    if (l == null || t == null) return false;
    return t.difference(l).inDays == 1;
  }

  void dispose() => _controller.close();
}

final streakServiceProvider = Provider<StreakService>((ref) {
  final svc = StreakService(ref);
  ref.onDispose(svc.dispose);
  return svc;
});
