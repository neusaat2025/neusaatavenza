import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart' show ConflictAlgorithm;
import 'package:uuid/uuid.dart';

import '../../../core/db/app_database.dart';
import '../../../core/rbac/permissions.dart';
import '../ai_provider.dart';
import '../llama_client.dart';
import '../model_manager/model_manager.dart';

class VisitPrep {
  const VisitPrep({
    required this.greeting,
    required this.focusProducts,
    required this.talkingPoints,
    required this.competitorAngle,
    required this.sampleSuggestion,
    required this.warningFlags,
    required this.previousCommitments,
    required this.generatedAt,
  });
  final String greeting;
  final List<String> focusProducts;
  final List<String> talkingPoints;
  final String? competitorAngle;
  final String? sampleSuggestion;
  final List<String> warningFlags;
  final List<String> previousCommitments;
  final DateTime generatedAt;

  bool get isStale => DateTime.now().difference(generatedAt) > const Duration(hours: 24);

  Map<String, dynamic> toJson() => {
        'greeting': greeting,
        'focusProducts': focusProducts,
        'talkingPoints': talkingPoints,
        'competitorAngle': competitorAngle,
        'sampleSuggestion': sampleSuggestion,
        'warningFlags': warningFlags,
        'previousCommitments': previousCommitments,
        'generatedAt': generatedAt.toIso8601String(),
      };

  factory VisitPrep.fromJson(Map<String, dynamic> j) => VisitPrep(
        greeting: (j['greeting'] ?? '').toString(),
        focusProducts: ((j['focusProducts'] as List?) ?? const []).map((e) => e.toString()).toList(),
        talkingPoints: ((j['talkingPoints'] as List?) ?? const []).map((e) => e.toString()).toList(),
        competitorAngle: j['competitorAngle'] as String?,
        sampleSuggestion: j['sampleSuggestion'] as String?,
        warningFlags: ((j['warningFlags'] as List?) ?? const []).map((e) => e.toString()).toList(),
        previousCommitments: ((j['previousCommitments'] as List?) ?? const []).map((e) => e.toString()).toList(),
        generatedAt: DateTime.tryParse((j['generatedAt'] ?? '') as String) ?? DateTime.now(),
      );
}

class VisitPrepInput {
  const VisitPrepInput({
    required this.doctorName,
    required this.specialty,
    required this.tier,
    required this.recentNotes,
    required this.competitorSummary,
    required this.pendingCommitments,
  });
  final String doctorName;
  final String specialty;
  final String tier;
  final List<String> recentNotes;
  final String competitorSummary;
  final List<String> pendingCommitments;

  Map<String, dynamic> toJson() => {
        'doctor': doctorName,
        'specialty': specialty,
        'tier': tier,
        'recentNotes': recentNotes,
        'competitorSummary': competitorSummary,
        'pendingCommitments': pendingCommitments,
      };
}

class VisitPrepService {
  VisitPrepService(this._ref);
  final Ref _ref;

  Future<VisitPrep?> getCached(String doctorId) async {
    if (_ref.read(permissionsProvider).valueOrNull?.canAi() != true) return null;
    final db = await _ref.read(appDatabaseProvider.future);
    final rows = await db.db.query('visit_preps', where: 'doctorId = ?', whereArgs: [doctorId], limit: 1);
    if (rows.isEmpty) return null;
    try {
      final j = jsonDecode((rows.first['prepJson'] as String?) ?? '{}') as Map<String, dynamic>;
      final prep = VisitPrep.fromJson(j);
      return prep.isStale ? null : prep;
    } catch (_) {
      return null;
    }
  }

  Future<VisitPrep?> generate({required String doctorId, required VisitPrepInput input, bool force = false}) async {
    if (_ref.read(permissionsProvider).valueOrNull?.canAi() != true) return null;
    if (!force) {
      final cached = await getCached(doctorId);
      if (cached != null) return cached;
    }
    final llama = await _ref.read(modelManagerProvider.notifier).ensureModelLoaded();
    if (llama == null) return null;
    _ref.read(aiBusyProvider.notifier).update((n) => n + 1);
    try {
      final json = await requestJson(
        llama,
        system:
            'You are a pharma sales coach for Indian MRs. Generate a pre-visit brief. Return ONLY valid JSON. Schema: {"greeting":string,"focusProducts":string[],"talkingPoints":string[],"competitorAngle":string|null,"sampleSuggestion":string|null,"warningFlags":string[],"previousCommitments":string[]}',
        user: 'Doctor: ${input.doctorName} (${input.specialty}, Category ${input.tier})\nRecent visit notes:\n${input.recentNotes.join("\n---\n")}\nCompetitor data: ${input.competitorSummary}\nPending commitments: ${input.pendingCommitments.join("; ")}',
        maxTokens: 768,
      );
      if (json == null) return null;
      final prep = VisitPrep.fromJson({...json, 'generatedAt': DateTime.now().toIso8601String()});
      final db = await _ref.read(appDatabaseProvider.future);
      await db.db.insert(
        'visit_preps',
        {
          'id': const Uuid().v4(),
          'doctorId': doctorId,
          'prepJson': jsonEncode(prep.toJson()),
          'modelId': llama.loadedModelId,
          'generatedAt': prep.generatedAt.toIso8601String(),
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
      return prep;
    } catch (_) {
      return null;
    } finally {
      _ref.read(aiBusyProvider.notifier).update((n) => (n - 1).clamp(0, 1 << 30));
    }
  }
}

final visitPrepServiceProvider = Provider<VisitPrepService>((ref) => VisitPrepService(ref));

final visitPrepProvider = FutureProvider.family<VisitPrep?, String>((ref, doctorId) async {
  return ref.watch(visitPrepServiceProvider).getCached(doctorId);
});
