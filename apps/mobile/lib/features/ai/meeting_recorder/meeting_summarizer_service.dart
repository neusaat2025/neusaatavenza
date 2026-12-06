import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:sqflite/sqflite.dart';
import 'package:uuid/uuid.dart';

import '../../../core/db/app_database.dart';
import '../../../core/rbac/permissions.dart';
import '../ai_provider.dart';
import '../llama_client.dart';
import '../model_manager/model_manager.dart';

class MeetingMomentMark {
  const MeetingMomentMark({required this.seconds, required this.label});
  final int seconds;
  final String label;
  Map<String, dynamic> toJson() => {'seconds': seconds, 'label': label};
}

class MeetingActionItem {
  const MeetingActionItem({required this.task, this.owner, this.deadline, this.done = false});
  final String task;
  final String? owner;
  final String? deadline;
  final bool done;
  Map<String, dynamic> toJson() => {'task': task, 'owner': owner, 'deadline': deadline, 'done': done};
  factory MeetingActionItem.fromJson(Map<String, dynamic> j) => MeetingActionItem(
        task: (j['task'] ?? '').toString(),
        owner: j['owner'] as String?,
        deadline: j['deadline'] as String?,
        done: (j['done'] as bool?) ?? false,
      );
}

class MeetingSummary {
  const MeetingSummary({
    required this.title,
    required this.duration,
    required this.keyPoints,
    required this.actionItems,
    required this.decisions,
    required this.followUps,
    required this.attendeeSummary,
    required this.oneLiner,
  });
  final String title;
  final String duration;
  final List<String> keyPoints;
  final List<MeetingActionItem> actionItems;
  final List<String> decisions;
  final List<String> followUps;
  final String? attendeeSummary;
  final String oneLiner;

  Map<String, dynamic> toJson() => {
        'title': title,
        'duration': duration,
        'keyPoints': keyPoints,
        'actionItems': actionItems.map((a) => a.toJson()).toList(),
        'decisions': decisions,
        'followUps': followUps,
        'attendeeSummary': attendeeSummary,
        'oneLiner': oneLiner,
      };

  /// Whether anything was actually summarised.
  ///
  /// `MeetingSummary.empty()` is the placeholder written when the model was
  /// unavailable or returned nothing usable. Screens used to render it exactly
  /// like a real summary — brand banner, "Key takeaway", and a footer telling
  /// the rep it was AI-generated and to review it before sharing.
  bool get isSummarised =>
      keyPoints.isNotEmpty ||
      actionItems.isNotEmpty ||
      decisions.isNotEmpty ||
      followUps.isNotEmpty ||
      (oneLiner.isNotEmpty && oneLiner != _unavailable);

  static const String _unavailable = 'Summary unavailable.';

  factory MeetingSummary.empty() => const MeetingSummary(
        title: 'Meeting',
        duration: '',
        keyPoints: [],
        actionItems: [],
        decisions: [],
        followUps: [],
        attendeeSummary: null,
        oneLiner: _unavailable,
      );

  factory MeetingSummary.fromJson(Map<String, dynamic> j) => MeetingSummary(
        title: (j['title'] ?? 'Meeting').toString(),
        duration: (j['duration'] ?? '').toString(),
        keyPoints: ((j['keyPoints'] as List?) ?? const []).map((e) => e.toString()).toList(),
        actionItems: ((j['actionItems'] as List?) ?? const [])
            .whereType<Map>()
            .map((m) => MeetingActionItem.fromJson(m.cast<String, dynamic>()))
            .toList(),
        decisions: ((j['decisions'] as List?) ?? const []).map((e) => e.toString()).toList(),
        followUps: ((j['followUps'] as List?) ?? const []).map((e) => e.toString()).toList(),
        attendeeSummary: j['attendeeSummary'] as String?,
        oneLiner: (j['oneLiner'] ?? '').toString(),
      );
}

class MeetingRecord {
  const MeetingRecord({
    required this.id,
    required this.meetingType,
    required this.attendees,
    required this.audioPath,
    required this.transcript,
    required this.summary,
    required this.durationSeconds,
    required this.modelId,
    required this.createdAt,
  });
  final String id;
  final String meetingType;
  final String attendees;
  final String audioPath;
  final String transcript;
  final MeetingSummary summary;
  final int durationSeconds;
  final String? modelId;
  final DateTime createdAt;

  factory MeetingRecord.fromRow(Map<String, Object?> r) => MeetingRecord(
        id: r['id'] as String,
        meetingType: (r['meetingType'] as String?) ?? '',
        attendees: (r['attendees'] as String?) ?? '',
        audioPath: (r['audioPath'] as String?) ?? '',
        transcript: (r['transcript'] as String?) ?? '',
        summary: () {
          try {
            final j = jsonDecode((r['summaryJson'] as String?) ?? '{}');
            if (j is Map<String, dynamic>) return MeetingSummary.fromJson(j);
          } catch (_) {}
          return MeetingSummary.empty();
        }(),
        durationSeconds: (r['durationSeconds'] as int?) ?? 0,
        modelId: r['modelId'] as String?,
        createdAt: DateTime.tryParse((r['createdAt'] as String?) ?? '') ?? DateTime.now(),
      );
}

class MeetingRecorderService {
  MeetingRecorderService(this._ref);
  final Ref _ref;
  final _recorder = AudioRecorder();

  Future<String> startRecording() async {
    if (!await _recorder.hasPermission()) {
      throw StateError('Microphone permission denied.');
    }
    final dir = await getApplicationDocumentsDirectory();
    final mdir = Directory(p.join(dir.path, 'meetings'));
    if (!await mdir.exists()) await mdir.create(recursive: true);
    final path = p.join(mdir.path, '${const Uuid().v4()}.m4a');
    await _recorder.start(const RecordConfig(encoder: AudioEncoder.aacLc), path: path);
    return path;
  }

  Future<void> pause() => _recorder.pause();
  Future<void> resume() => _recorder.resume();
  Stream<Amplitude> amplitudes() =>
      _recorder.onAmplitudeChanged(const Duration(milliseconds: 200));

  Future<String> stopRecording() async => (await _recorder.stop()) ?? '';

  /// Map-reduce summarization for long transcripts. Returns a [MeetingSummary]
  /// (best-effort; falls back to a transcript-only summary on failure).
  Future<MeetingSummary> summarize({
    required String transcript,
    required List<MeetingMomentMark> moments,
    required String meetingType,
    required String attendees,
    required Duration duration,
  }) async {
    if (transcript.trim().isEmpty || _ref.read(permissionsProvider).valueOrNull?.canAi() != true) return MeetingSummary.empty();
    final llama = await _ref.read(modelManagerProvider.notifier).ensureModelLoaded();
    if (llama == null) return MeetingSummary.empty();
    final marked = _injectMoments(transcript, moments);

    _ref.read(aiBusyProvider.notifier).update((n) => n + 1);
    try {
      // Crude length heuristic — split into thirds when long.
      if (marked.length > 6000) {
        final third = marked.length ~/ 3;
        final partA = marked.substring(0, third);
        final partB = marked.substring(third, third * 2);
        final partC = marked.substring(third * 2);
        final sumA = await _summarizeChunk(llama, partA, meetingType, attendees, duration, isPartial: true);
        final sumB = await _summarizeChunk(llama, partB, meetingType, attendees, duration, isPartial: true);
        final sumC = await _summarizeChunk(llama, partC, meetingType, attendees, duration, isPartial: true);
        final merged = '${sumA?.oneLiner ?? ''}\n\n${sumB?.oneLiner ?? ''}\n\n${sumC?.oneLiner ?? ''}\n\nKey points:\n${[
          ...?sumA?.keyPoints,
          ...?sumB?.keyPoints,
          ...?sumC?.keyPoints,
        ].map((k) => '- $k').join('\n')}';
        return await _summarizeChunk(llama, merged, meetingType, attendees, duration) ?? MeetingSummary.empty();
      }
      return await _summarizeChunk(llama, marked, meetingType, attendees, duration) ?? MeetingSummary.empty();
    } finally {
      _ref.read(aiBusyProvider.notifier).update((n) => (n - 1).clamp(0, 1 << 30));
    }
  }

  Future<MeetingSummary?> _summarizeChunk(
    LlamaClient llama,
    String transcript,
    String meetingType,
    String attendees,
    Duration duration, {
    bool isPartial = false,
  }) async {
    final json = await requestJson(
      llama,
      system:
          'You are a meeting summarizer for Indian pharma field teams. Return ONLY valid JSON. Schema: {"title":string,"duration":string,"keyPoints":string[],"actionItems":[{"task":string,"owner":string|null,"deadline":string|null}],"decisions":string[],"followUps":string[],"attendeeSummary":string|null,"oneLiner":string}',
      user:
          'Meeting type: $meetingType\nAttendees: $attendees\nDuration: ${duration.inMinutes} min${isPartial ? "\n(partial transcript chunk)" : ""}\nTranscript:\n$transcript',
      maxTokens: 1024,
    );
    if (json == null) return null;
    return MeetingSummary.fromJson(json);
  }

  String _injectMoments(String transcript, List<MeetingMomentMark> moments) {
    if (moments.isEmpty) return transcript;
    final parts = StringBuffer();
    parts.writeln('[Moment markers]');
    for (final m in moments) {
      final mm = (m.seconds ~/ 60).toString().padLeft(2, '0');
      final ss = (m.seconds % 60).toString().padLeft(2, '0');
      parts.writeln('[$mm:$ss — ${m.label}]');
    }
    parts.writeln();
    parts.writeln(transcript);
    return parts.toString();
  }

  Future<MeetingRecord> persist({
    required String audioPath,
    required String transcript,
    required MeetingSummary summary,
    required String meetingType,
    required String attendees,
    required Duration duration,
  }) async {
    final db = await _ref.read(appDatabaseProvider.future);
    final id = const Uuid().v4();
    await db.db.insert('meetings', {
      'id': id,
      'meetingType': meetingType,
      'attendees': attendees,
      'audioPath': audioPath,
      'transcript': transcript,
      'summaryJson': jsonEncode(summary.toJson()),
      'durationSeconds': duration.inSeconds,
      'modelId': _ref.read(llamaClientProvider).loadedModelId,
      'createdAt': DateTime.now().toIso8601String(),
    });
    return MeetingRecord(
      id: id,
      meetingType: meetingType,
      attendees: attendees,
      audioPath: audioPath,
      transcript: transcript,
      summary: summary,
      durationSeconds: duration.inSeconds,
      modelId: _ref.read(llamaClientProvider).loadedModelId,
      createdAt: DateTime.now(),
    );
  }

  Future<List<MeetingRecord>> listAll() async {
    final db = await _ref.read(appDatabaseProvider.future);
    final rows = await db.db.query('meetings', orderBy: 'createdAt DESC');
    return rows.map(MeetingRecord.fromRow).toList();
  }

  Future<MeetingRecord?> byId(String id) async {
    final db = await _ref.read(appDatabaseProvider.future);
    final rows = await db.db.query('meetings', where: 'id = ?', whereArgs: [id], limit: 1);
    if (rows.isEmpty) return null;
    return MeetingRecord.fromRow(rows.first);
  }

  Future<void> delete(String id) async {
    final db = await _ref.read(appDatabaseProvider.future);
    final rows = await db.db.query('meetings', where: 'id = ?', whereArgs: [id], limit: 1);
    if (rows.isNotEmpty) {
      final path = rows.first['audioPath'] as String?;
      if (path != null && path.isNotEmpty) {
        try {
          final f = File(path);
          if (await f.exists()) await f.delete();
        } catch (_) {}
      }
    }
    await db.db.delete('meetings', where: 'id = ?', whereArgs: [id]);
  }

  Future<void> updateActionItems(String id, List<MeetingActionItem> items) async {
    final db = await _ref.read(appDatabaseProvider.future);
    final rows = await db.db.query('meetings', where: 'id = ?', whereArgs: [id], limit: 1);
    if (rows.isEmpty) return;
    try {
      final j = jsonDecode((rows.first['summaryJson'] as String?) ?? '{}') as Map<String, dynamic>;
      j['actionItems'] = items.map((a) => a.toJson()).toList();
      await db.db.update('meetings', {'summaryJson': jsonEncode(j)},
          where: 'id = ?', whereArgs: [id], conflictAlgorithm: ConflictAlgorithm.replace);
    } catch (_) {}
  }

  void dispose() => _recorder.dispose();
}

final meetingRecorderProvider = Provider<MeetingRecorderService>((ref) {
  final svc = MeetingRecorderService(ref);
  ref.onDispose(svc.dispose);
  return svc;
});

final meetingListProvider = FutureProvider<List<MeetingRecord>>((ref) async {
  return ref.watch(meetingRecorderProvider).listAll();
});

final meetingByIdProvider = FutureProvider.family<MeetingRecord?, String>((ref, id) async {
  return ref.watch(meetingRecorderProvider).byId(id);
});
