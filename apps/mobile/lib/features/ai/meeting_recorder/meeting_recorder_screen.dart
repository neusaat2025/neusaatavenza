import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:record/record.dart' show Amplitude;
import 'package:speech_to_text/speech_to_text.dart' as stt;

import '../../../core/theme/tokens.dart';
import '../speech/language_picker.dart';
import '../speech/speech_session.dart';
import '../speech/stt_adapter.dart';
import '../../../shared/widgets/pr_app_bar.dart';
import '../../../shared/widgets/app_snack.dart';
import '../model_manager/model_manager.dart';
import 'meeting_summarizer_service.dart';

class MeetingRecorderScreen extends ConsumerStatefulWidget {
  const MeetingRecorderScreen({super.key});
  @override
  ConsumerState<MeetingRecorderScreen> createState() => _MeetingRecorderScreenState();
}

class _MeetingRecorderScreenState extends ConsumerState<MeetingRecorderScreen> {
  bool _running = false;
  bool _paused = false;
  String _audioPath = '';
  Duration _elapsed = Duration.zero;
  Timer? _ticker;
  StreamSubscription<Amplitude>? _ampSub;
  double _amp = 0;
  late final _recogniser = SttRecogniser(stt.SpeechToText());
  ContinuousTranscriber? _transcriber;
  StreamSubscription<String>? _textSub;
  StreamSubscription<SpeechFault>? _faultSub;

  /// Falls back to en_IN only until the picker resolves what this device can
  /// actually hear; the picker corrects it on load.
  String _localeId = 'en_IN';
  String _localeLabel = 'English';
  bool _sttReady = false;
  String _liveTranscript = '';

  /// Shown in place of the live transcript when recognition has given up.
  ///
  /// The recording keeps going: audio is the durable artefact and the summary
  /// is derived from it. Saying so is the difference between a rep carrying on
  /// and a rep stopping to fix a phone in front of a doctor.
  String? _sttFault;
  final List<MeetingMomentMark> _moments = [];
  String _meetingType = 'Team Standup';
  final _attendeesCtrl = TextEditingController();

  static const _types = ['Team Standup', 'Doctor Lunch', 'Training', 'Review', 'Other'];

  @override
  void dispose() {
    _ticker?.cancel();
    _ampSub?.cancel();
    _textSub?.cancel();
    _faultSub?.cancel();
    _transcriber?.dispose();
    _recogniser.cancel();
    _attendeesCtrl.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    final hasModel = ref.read(modelManagerProvider).valueOrNull?.hasAnyModel ?? false;
    if (!hasModel) {
      showAppSnack(context, 'Get Avenza AI first — Profile › AI', error: true);
      context.push('/ai/setup');
      return;
    }
    try {
      _audioPath = await ref.read(meetingRecorderProvider).startRecording();
    } catch (e) {
      if (mounted) showAppSnack(context, e.toString(), error: true);
      return;
    }
    setState(() {
      _liveTranscript = '';
      _sttFault = null;
    });
    _sttReady = await _recogniser.initialize();
    if (_sttReady) {
      // One transcriber across many recogniser sessions. Android ends a session
      // at the first sustained silence and does not resume; a meeting is mostly
      // silence from its point of view, so a single `listen()` call captured
      // whatever was said in the first few seconds and nothing after it.
      final transcriber = ContinuousTranscriber(listenOnce: _recogniser.listenOnce);
      _transcriber = transcriber;
      _textSub = transcriber.updates.listen(
        (text) => setState(() => _liveTranscript = text),
      );
      _faultSub = transcriber.faults.listen((fault) {
        if (!mounted) return;
        final message = speechFaultMessage(fault, languageLabel: _localeLabel);
        setState(() => _sttFault = message);
        showAppSnack(context, message, error: true);
      });
      unawaited(transcriber.start(_localeId));
    } else {
      setState(() => _sttFault =
          'Voice recognition is unavailable on this device. The meeting is '
          'still being recorded.');
    }
    _ampSub = ref.read(meetingRecorderProvider).amplitudes().listen(
      (a) {
        final n = (a.current.clamp(-60, 0) + 60) / 60.0;
        setState(() => _amp = n);
      },
    );
    _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!_paused) setState(() => _elapsed += const Duration(seconds: 1));
    });
    setState(() => _running = true);
  }

  Future<void> _togglePause() async {
    final svc = ref.read(meetingRecorderProvider);
    if (_paused) {
      await svc.resume();
    } else {
      await svc.pause();
    }
    setState(() => _paused = !_paused);
  }

  void _markMoment(String label) {
    _moments.add(MeetingMomentMark(seconds: _elapsed.inSeconds, label: label));
    if (mounted) showAppSnack(context, 'Marked: $label at ${_fmt(_elapsed)}');
  }

  Future<void> _stopAndSummarize() async {
    _ticker?.cancel();
    await _ampSub?.cancel();
    // Everything heard across every session, not whatever the last call to the
    // platform recogniser happened to be holding.
    final transcript = _transcriber?.stop() ?? '';
    await _textSub?.cancel();
    await _faultSub?.cancel();
    await _recogniser.stop();
    final svc = ref.read(meetingRecorderProvider);
    await svc.stopRecording();
    setState(() => _running = false);

    if (!mounted) return;
    showDialog<void>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const Center(child: CircularProgressIndicator()),
    );
    final summary = await svc.summarize(
      transcript: transcript.isEmpty ? _liveTranscript : transcript,
      moments: _moments,
      meetingType: _meetingType,
      attendees: _attendeesCtrl.text,
      duration: _elapsed,
    );
    final record = await svc.persist(
      audioPath: _audioPath,
      transcript: transcript.isEmpty ? _liveTranscript : transcript,
      summary: summary,
      meetingType: _meetingType,
      attendees: _attendeesCtrl.text,
      duration: _elapsed,
    );
    ref.invalidate(meetingListProvider);
    if (!mounted) return;
    Navigator.of(context).pop();
    context.go('/ai/meetings/${record.id}');
  }

  String _fmt(Duration d) {
    final h = d.inHours;
    final m = (d.inMinutes % 60).toString().padLeft(2, '0');
    final s = (d.inSeconds % 60).toString().padLeft(2, '0');
    return h > 0 ? '$h:$m:$s' : '$m:$s';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: const PrAppBar(
        title: 'Record meeting',
        subtitle: 'Audio and summary stay on this device',
      ),
      body: SafeArea(
        top: false,
        child: Padding(
        padding: const EdgeInsets.all(AppSpacing.lg),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          LanguagePicker(
            speech: _recogniser.speech,
            selected: _localeId,
            // Locked while recording: switching mid-sentence restarts
            // recognition and loses what has been said.
            enabled: !_running,
            onChanged: (locale) => setState(() {
              _localeId = locale.id;
              // Kept so a missing-pack message can name the language the rep
              // chose rather than the code for it.
              _localeLabel = locale.label;
            }),
          ),
          const SizedBox(height: AppSpacing.md),
          DropdownButtonFormField<String>(
            initialValue: _meetingType,
            decoration: const InputDecoration(labelText: 'Meeting type'),
            items: _types.map((t) => DropdownMenuItem(value: t, child: Text(t))).toList(),
            onChanged: (v) => setState(() => _meetingType = v ?? _meetingType),
          ),
          const SizedBox(height: AppSpacing.md),
          TextField(
            controller: _attendeesCtrl,
            decoration: const InputDecoration(labelText: 'Attendees', hintText: 'Dr Sharma, ASM Rajesh…'),
          ),
          const SizedBox(height: AppSpacing.lg),
          Container(
            padding: const EdgeInsets.all(AppSpacing.lg),
            decoration: BoxDecoration(
              color: (_running ? AppColors.danger : Theme.of(context).colorScheme.onSurfaceVariant).withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(AppRadius.lg),
            ),
            child: Column(children: [
              Text(_fmt(_elapsed), style: AppTextStyles.displayLg.copyWith(fontSize: 36, fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              Text(
                _running ? (_paused ? 'Paused' : 'Recording in progress') : 'Idle',
                style: AppTextStyles.headingSm.copyWith(
                  color: _running ? AppColors.danger : Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              LinearProgressIndicator(value: _running && !_paused ? _amp : 0, minHeight: 4),
            ]),
          ),
          const SizedBox(height: AppSpacing.lg),
          if (_running) ...[
            Wrap(spacing: 6, children: [
              for (final lbl in const ['Action item', 'Decision', 'Key point', 'Follow up'])
                ActionChip(label: Text(lbl), onPressed: () => _markMoment(lbl)),
            ]),
            const SizedBox(height: AppSpacing.md),
            Text('${_moments.length} moment marks',
                style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          ],
          // What was actually heard, as it is heard.
          //
          // This screen showed a timer and a level bar and nothing else, so a
          // rep had no way to tell working recognition from a silently dead
          // recogniser until the summary came back empty — by which point the
          // meeting was over.
          if (_running) ...[
            const SizedBox(height: AppSpacing.md),
            Expanded(
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(AppSpacing.md),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.surfaceContainerHighest,
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: SingleChildScrollView(
                  reverse: true,
                  child: Text(
                    _sttFault ??
                        (_liveTranscript.isEmpty
                            ? 'Listening — words appear here as they are recognised.'
                            : _liveTranscript),
                    style: AppTextStyles.bodySm.copyWith(
                      color: _sttFault != null
                          ? AppColors.danger
                          : _liveTranscript.isEmpty
                              ? Theme.of(context).colorScheme.onSurfaceVariant
                              : Theme.of(context).colorScheme.onSurface,
                    ),
                  ),
                ),
              ),
            ),
          ] else
            const Spacer(),
          const SizedBox(height: AppSpacing.md),
          if (!_running)
            FilledButton.icon(onPressed: _start, icon: const Icon(Icons.fiber_manual_record), label: const Text('Start recording'))
          else
            Row(children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _togglePause,
                  icon: Icon(_paused ? Icons.play_arrow : Icons.pause),
                  label: Text(_paused ? 'Resume' : 'Pause'),
                ),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: FilledButton.icon(
                  onPressed: _stopAndSummarize,
                  style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
                  icon: const Icon(Icons.stop),
                  label: const Text('Stop & summarize'),
                ),
              ),
            ]),
        ]),
        ),
      ),
    );
  }
}
