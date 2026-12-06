import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../../core/db/app_database.dart';
import '../../../core/rbac/permissions.dart';
import '../ai_provider.dart';
import '../llama_client.dart';
import '../model_manager/model_manager.dart';

class BriefHighlight {
  const BriefHighlight({required this.type, required this.text});
  final String type; // 'win' | 'warning' | 'task'
  final String text;
  Map<String, dynamic> toJson() => {'type': type, 'text': text};
  factory BriefHighlight.fromJson(Map<String, dynamic> j) => BriefHighlight(
        type: (j['type'] ?? 'task').toString(),
        text: (j['text'] ?? '').toString(),
      );
}

class DailyBrief {
  const DailyBrief({
    required this.greeting,
    required this.todaySummary,
    required this.highlights,
    required this.motivationalNote,
    required this.urgentItem,
    required this.generatedAt,
    required this.isOnDevice,
    required this.modelId,
  });
  final String greeting;
  final String todaySummary;
  final List<BriefHighlight> highlights;
  final String motivationalNote;
  final String? urgentItem;
  final DateTime generatedAt;
  final bool isOnDevice;
  final String? modelId;

  Duration get age => DateTime.now().difference(generatedAt);
  bool get isFresh => age < const Duration(hours: 12);

  Map<String, dynamic> toJson() => {
        'greeting': greeting,
        'todaySummary': todaySummary,
        'highlights': highlights.map((h) => h.toJson()).toList(),
        'motivationalNote': motivationalNote,
        'urgentItem': urgentItem,
      };

  factory DailyBrief.fromJson(Map<String, dynamic> j, {required DateTime generatedAt, required bool isOnDevice, String? modelId}) =>
      DailyBrief(
        greeting: (j['greeting'] ?? 'Hello').toString(),
        todaySummary: (j['todaySummary'] ?? '').toString(),
        highlights: ((j['highlights'] as List?) ?? const [])
            .whereType<Map>()
            .map((m) => BriefHighlight.fromJson(m.cast<String, dynamic>()))
            .toList(),
        motivationalNote: (j['motivationalNote'] ?? '').toString(),
        urgentItem: j['urgentItem'] as String?,
        generatedAt: generatedAt,
        isOnDevice: isOnDevice,
        modelId: modelId,
      );
}

class DailyBriefInput {
  const DailyBriefInput({
    required this.yesterdayVisits,
    required this.pendingDcrs,
    required this.pendingExpenses,
    required this.monthlyTargetPct,
    required this.upcomingVisitsToday,
    required this.unacknowledgedAlerts,
  });
  final int yesterdayVisits;
  final int pendingDcrs;
  final int pendingExpenses;
  final double monthlyTargetPct;
  final List<String> upcomingVisitsToday;
  final List<String> unacknowledgedAlerts;

  Map<String, dynamic> toJson() => {
        'yesterdayVisits': yesterdayVisits,
        'pendingDcrs': pendingDcrs,
        'pendingExpenses': pendingExpenses,
        'monthlyTargetPct': monthlyTargetPct,
        'upcomingVisitsToday': upcomingVisitsToday,
        'unacknowledgedAlerts': unacknowledgedAlerts,
      };
}

class DailyBriefService {
  DailyBriefService(this._ref);
  final Ref _ref;

  Future<DailyBrief?> latest() async {
    if (_ref.read(permissionsProvider).valueOrNull?.canAi() != true) return null;
    final db = await _ref.read(appDatabaseProvider.future);
    final rows = await db.db.query('daily_briefs', orderBy: 'generatedAt DESC', limit: 1);
    if (rows.isEmpty) return null;
    try {
      final j = jsonDecode((rows.first['briefJson'] as String?) ?? '{}') as Map<String, dynamic>;
      return DailyBrief.fromJson(
        j,
        generatedAt: DateTime.tryParse((rows.first['generatedAt'] ?? '') as String) ?? DateTime.now(),
        isOnDevice: ((rows.first['isOnDevice'] as int?) ?? 1) == 1,
        modelId: rows.first['modelId'] as String?,
      );
    } catch (_) {
      return null;
    }
  }

  Future<DailyBrief?> generate(DailyBriefInput input, {bool force = false}) async {
    if (_ref.read(permissionsProvider).valueOrNull?.canAi() != true) return null;
    if (!force) {
      final last = await latest();
      if (last != null && last.isFresh) return last;
    }
    // Loads the model if this is its first use this session — nothing loads it
    // at startup any more.
    final llama = await _ref.read(modelManagerProvider.notifier).ensureModelLoaded();
    if (llama == null) return null;

    _ref.read(aiBusyProvider.notifier).update((n) => n + 1);
    try {
      final json = await requestJson(
        llama,
        system:
            'You are a daily briefing assistant for an Indian pharma MR. Be encouraging but honest. Max 120 words total output. Return ONLY valid JSON. Schema: {"greeting":string,"todaySummary":string,"highlights":[{"type":"win|warning|task","text":string}],"motivationalNote":string,"urgentItem":string|null}',
        user: jsonEncode(input.toJson()),
        maxTokens: 256,
      );
      if (json == null) return null;
      final brief = DailyBrief.fromJson(json,
          generatedAt: DateTime.now(), isOnDevice: true, modelId: llama.loadedModelId);
      final db = await _ref.read(appDatabaseProvider.future);
      await db.db.insert('daily_briefs', {
        'id': const Uuid().v4(),
        'briefJson': jsonEncode(brief.toJson()),
        'modelId': llama.loadedModelId,
        'isOnDevice': 1,
        'generatedAt': brief.generatedAt.toIso8601String(),
      });
      return brief;
    } catch (_) {
      return null;
    } finally {
      _ref.read(aiBusyProvider.notifier).update((n) => (n - 1).clamp(0, 1 << 30));
    }
  }
}

final dailyBriefServiceProvider = Provider<DailyBriefService>((ref) => DailyBriefService(ref));
final dailyBriefLatestProvider = FutureProvider<DailyBrief?>((ref) async {
  return ref.watch(dailyBriefServiceProvider).latest();
});
