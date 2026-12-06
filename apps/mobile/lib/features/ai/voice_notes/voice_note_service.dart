import 'dart:async';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:speech_to_text/speech_to_text.dart' as stt;
import 'package:uuid/uuid.dart';

import '../../../core/rbac/permissions.dart';
import '../ai_provider.dart';
import '../llama_client.dart';
import '../model_manager/model_manager.dart';
import '../speech/speech_session.dart';
import '../speech/stt_adapter.dart';

class VoiceNoteResult {
  const VoiceNoteResult({
    required this.transcript,
    required this.doctorFeedback,
    required this.productsDiscussed,
    required this.competitorMentions,
    required this.actionItems,
    required this.followUpDate,
    required this.summary,
  });
  final String transcript;
  final String doctorFeedback;
  final List<String> productsDiscussed;
  final List<Map<String, String>> competitorMentions;
  final List<String> actionItems;
  final String? followUpDate;
  final String summary;

  factory VoiceNoteResult.empty(String transcript) => VoiceNoteResult(
        transcript: transcript,
        doctorFeedback: transcript,
        productsDiscussed: const [],
        competitorMentions: const [],
        actionItems: const [],
        followUpDate: null,
        summary: transcript.length > 120 ? '${transcript.substring(0, 120)}…' : transcript,
      );

  factory VoiceNoteResult.fromJson(Map<String, dynamic> j, String transcript) {
    final comps = (j['competitorMentions'] as List?) ?? const [];
    return VoiceNoteResult(
      transcript: transcript,
      doctorFeedback: (j['doctorFeedback'] as String?)?.trim() ?? '',
      productsDiscussed: ((j['productsDiscussed'] as List?) ?? const [])
          .map((e) => e.toString())
          .toList(),
      competitorMentions: comps.whereType<Map>().map((m) {
        return {
          'product': (m['product'] ?? '').toString(),
          'brand': (m['brand'] ?? '').toString(),
        };
      }).toList(),
      actionItems: ((j['actionItems'] as List?) ?? const []).map((e) => e.toString()).toList(),
      followUpDate: j['followUpDate'] as String?,
      summary: (j['summary'] as String?)?.trim() ?? '',
    );
  }
}

class VoiceNoteService {
  VoiceNoteService(this._ref);
  final Ref _ref;

  late final _recogniser = SttRecogniser(stt.SpeechToText());
  final _recorder = AudioRecorder();
  bool _sttReady = false;

  /// Assembles the transcript across as many recogniser sessions as it takes.
  ///
  /// A voice note is short, but "short" to a person is still several sentences
  /// with pauses between them, and Android ends a session at the first of those.
  /// Reading `lastRecognizedWords` at the end returned whatever survived in the
  /// platform's buffer — usually the opening phrase.
  ContinuousTranscriber? _transcriber;

  Future<bool> _initStt() async {
    if (_sttReady) return true;
    _sttReady = await _recogniser.initialize();
    return _sttReady;
  }

  /// Starts a recording session — returns the .m4a file path written to disk
  /// and a stream of live partial transcripts.
  ///
  /// Strategy: speech_to_text drives the live transcript (on-device, free).
  /// In parallel we tee the mic into a file for archival + replay.
  /// If the platform's on-device recognizer is unavailable, the audio remains
  /// local and the user can enter or edit the note manually.
  Future<({String audioPath, Stream<String> partials, Stream<double> amps})>
      startRecording({String localeId = 'en_IN'}) async {
    if (!await _recorder.hasPermission()) {
      throw StateError('Microphone permission denied.');
    }
    final dir = await getApplicationDocumentsDirectory();
    final voiceDir = Directory(p.join(dir.path, 'voice_notes'));
    if (!await voiceDir.exists()) await voiceDir.create(recursive: true);
    final path = p.join(voiceDir.path, '${const Uuid().v4()}.m4a');

    await _recorder.start(const RecordConfig(encoder: AudioEncoder.aacLc), path: path);

    final partialCtrl = StreamController<String>.broadcast();
    final ampCtrl = StreamController<double>.broadcast();
    final ampSub = _recorder
        .onAmplitudeChanged(const Duration(milliseconds: 120))
        .listen((a) => ampCtrl.add(_normalizeAmplitude(a.current)));

    final hasStt = await _initStt();
    StreamSubscription<String>? textSub;
    StreamSubscription<SpeechFault>? faultSub;
    if (hasStt) {
      // The locale is the rep's choice, not an assumption. Pinning en_IN meant
      // a rep speaking Tamil got an English recogniser guessing at Tamil
      // phonemes, and the structured fields came back empty — which read as the
      // AI failing when it had never been handed anything to work with.
      final transcriber = ContinuousTranscriber(listenOnce: _recogniser.listenOnce);
      _transcriber = transcriber;
      textSub = transcriber.updates.listen(partialCtrl.add);
      // A fault reaches the screen through the same stream as the words, so a
      // rep watching an empty box is told why it is empty instead of being left
      // to conclude the feature does not work.
      faultSub = transcriber.faults.listen(
        (fault) => partialCtrl.add(speechFaultMessage(fault)),
      );
      unawaited(transcriber.start(localeId));
    }

    partialCtrl.onCancel = () async {
      await ampSub.cancel();
      await textSub?.cancel();
      await faultSub?.cancel();
      if (!ampCtrl.isClosed) await ampCtrl.close();
    };

    return (audioPath: path, partials: partialCtrl.stream, amps: ampCtrl.stream);
  }

  Future<String> stopRecording({required String audioPath}) async {
    await _recorder.stop();
    // Everything heard across every recogniser session, not whatever the
    // platform's buffer happened to hold when the rep pressed stop.
    final transcript = _transcriber?.stop() ?? '';
    await _transcriber?.dispose();
    _transcriber = null;
    if (_sttReady) await _recogniser.stop();
    // Privacy boundary: never upload recorded audio for transcription. An empty
    // transcript stays empty and the rep types the note themselves.
    return transcript.trim();
  }

  Future<void> cancelRecording() async {
    try {
      await _recorder.cancel();
    } catch (_) {}
    try {
      _transcriber?.stop();
      await _transcriber?.dispose();
      _transcriber = null;
      await _recogniser.cancel();
    } catch (_) {}
  }

  /// Structures a raw transcript into the [VoiceNoteResult] schema via
  /// the on-device LLM.
  Future<VoiceNoteResult> structure(String transcript) async {
    if (transcript.trim().isEmpty) return VoiceNoteResult.empty('');
    if (_ref.read(permissionsProvider).valueOrNull?.canAi() != true) return VoiceNoteResult.empty(transcript);
    final llama = await _ref.read(modelManagerProvider.notifier).ensureModelLoaded();
    if (llama == null) return VoiceNoteResult.empty(transcript);

    _ref.read(aiBusyProvider.notifier).update((n) => n + 1);
    try {
      final json = await requestJson(
        llama,
        system:
            'You are a medical-rep assistant for Indian pharma. Extract structured information from field visit notes. Return ONLY valid JSON, no other text. Schema: {"doctorFeedback":string,"productsDiscussed":string[],"competitorMentions":[{"product":string,"brand":string}],"actionItems":string[],"followUpDate":string|null,"summary":string}',
        user: 'Visit notes: $transcript',
        maxTokens: 512,
      );
      if (json == null) return VoiceNoteResult.empty(transcript);
      return VoiceNoteResult.fromJson(json, transcript);
    } catch (_) {
      return VoiceNoteResult.empty(transcript);
    } finally {
      _ref.read(aiBusyProvider.notifier).update((n) => (n - 1).clamp(0, 1 << 30));
    }
  }

  double _normalizeAmplitude(double dB) {
    // record reports dB (negative). Map -60..0 → 0..1.
    final clamped = dB.clamp(-60.0, 0.0);
    return (clamped + 60) / 60.0;
  }

  void dispose() {
    _recorder.dispose();
    _transcriber?.dispose();
    _recogniser.cancel();
  }
}

final voiceNoteServiceProvider = Provider<VoiceNoteService>((ref) {
  final svc = VoiceNoteService(ref);
  ref.onDispose(svc.dispose);
  return svc;
});
