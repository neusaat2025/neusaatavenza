import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'package:speech_to_text/speech_to_text.dart' as stt;

import '../../../core/theme/tokens.dart';
import '../../../shared/widgets/pr_app_bar.dart';
import '../ai_unavailable.dart';
import '../speech/language_picker.dart';
import '../../../shared/widgets/app_snack.dart';
import '../model_manager/model_manager.dart';
import 'voice_note_service.dart';

enum _Phase { idle, recording, processing, result }

class VoiceNoteScreen extends ConsumerStatefulWidget {
  const VoiceNoteScreen({super.key});
  @override
  ConsumerState<VoiceNoteScreen> createState() => _VoiceNoteScreenState();
}

class _VoiceNoteScreenState extends ConsumerState<VoiceNoteScreen> with TickerProviderStateMixin {
  /// Its own recogniser instance, used only to enumerate what this device can
  /// hear. The service owns the one that actually listens.
  final _speech = stt.SpeechToText();

  /// en_IN until the picker resolves the device's real preference.
  String _localeId = 'en_IN';
  String _localeLabel = 'English (India)';
  bool _localeIsEnglish = true;
  _Phase _phase = _Phase.idle;
  String _audioPath = '';
  String _liveTranscript = '';
  String _finalTranscript = '';
  VoiceNoteResult? _result;
  String? _processingPhase;
  StreamSubscription<String>? _partialsSub;
  StreamSubscription<double>? _ampsSub;
  Timer? _ticker;
  Timer? _autoStop;
  int _seconds = 0;
  double _amp = 0;
  final _maxSeconds = 5 * 60;

  @override
  void dispose() {
    _partialsSub?.cancel();
    _ampsSub?.cancel();
    _ticker?.cancel();
    _autoStop?.cancel();
    super.dispose();
  }

  Future<void> _start() async {
    final hasModel = ref.read(modelManagerProvider).valueOrNull?.hasAnyModel ?? false;
    if (!hasModel) {
      _showNoModel();
      return;
    }
    try {
      final session = await ref.read(voiceNoteServiceProvider).startRecording(localeId: _localeId);
      _audioPath = session.audioPath;
      _partialsSub = session.partials.listen((t) => setState(() => _liveTranscript = t));
      _ampsSub = session.amps.listen((a) => setState(() => _amp = a));
      setState(() {
        _phase = _Phase.recording;
        _seconds = 0;
      });
      _ticker = Timer.periodic(const Duration(seconds: 1), (_) {
        setState(() => _seconds += 1);
        if (_seconds == _maxSeconds - 30 && mounted) {
          showAppSnack(context, '30 seconds left');
        }
        if (_seconds >= _maxSeconds) _stop();
      });
    } catch (e) {
      if (mounted) showAppSnack(context, e.toString(), error: true);
    }
  }

  Future<void> _stop() async {
    _ticker?.cancel();
    _ampsSub?.cancel();
    _partialsSub?.cancel();
    setState(() {
      _phase = _Phase.processing;
      _processingPhase = 'Transcribing…';
    });
    final svc = ref.read(voiceNoteServiceProvider);
    final transcript = await svc.stopRecording(audioPath: _audioPath);
    _finalTranscript = transcript.isEmpty ? _liveTranscript : transcript;
    setState(() => _processingPhase = 'Structuring your note…');
    final result = await svc.structure(_finalTranscript);
    if (!mounted) return;
    setState(() {
      _result = result;
      _phase = _Phase.result;
    });
  }

  Future<void> _discard() async {
    await ref.read(voiceNoteServiceProvider).cancelRecording();
    if (mounted) context.pop();
  }

  void _showNoModel() {
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Avenza AI needed'),
        content: const Text('Voice notes need Avenza AI on your phone. Get it now?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Not now')),
          FilledButton(
              onPressed: () {
                Navigator.pop(ctx);
                context.push('/ai/setup');
              },
              child: const Text('Set up')),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: PrAppBar(
        title: 'Voice note',
        subtitle: 'Recorded and transcribed on this device',
        leading: IconButton(icon: const Icon(Icons.close), onPressed: () => context.pop()),
      ),
      body: AnimatedSwitcher(
        duration: const Duration(milliseconds: 240),
        child: switch (_phase) {
          _Phase.idle => _Idle(
              onStart: _start,
              picker: LanguagePicker(
                speech: _speech,
                selected: _localeId,
                onChanged: (locale) => setState(() {
                  _localeId = locale.id;
                  _localeLabel = locale.label;
                  _localeIsEnglish = locale.isEnglish;
                }),
              ),
            ),
          _Phase.recording => _Recording(
              seconds: _seconds,
              maxSeconds: _maxSeconds,
              amp: _amp,
              live: _liveTranscript,
              onStop: _stop,
              onCancel: _discard,
            ),
          _Phase.processing => _Processing(phase: _processingPhase ?? ''),
          _Phase.result => _Result(
              result: _result!,
              // Empty for English. When a rep spoke Tamil, the results
              // view says so rather than letting six blank fields imply
              // the note was worthless.
              spokenLanguage: _localeIsEnglish ? null : _localeLabel,
              onUse: () {
                Navigator.pop(context, _result!.doctorFeedback.isEmpty
                    ? _result!.transcript
                    : _result!.doctorFeedback);
              },
              onReprocess: () async {
                setState(() {
                  _phase = _Phase.processing;
                  _processingPhase = 'Structuring your note…';
                });
                final r = await ref.read(voiceNoteServiceProvider).structure(_finalTranscript);
                if (mounted) setState(() { _result = r; _phase = _Phase.result; });
              },
              onDiscard: _discard,
            ),
        },
      ),
    );
  }
}

class _Idle extends StatelessWidget {
  const _Idle({required this.onStart, required this.picker});
  final VoidCallback onStart;

  /// Offered before recording starts, because the language has to be chosen
  /// while there is still nothing to lose by changing it.
  final Widget picker;
  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          GestureDetector(
            onTap: onStart,
            child: Container(
              width: 160,
              height: 160,
              decoration: BoxDecoration(
                gradient: AppGradients.brand,
                shape: BoxShape.circle,
                boxShadow: [BoxShadow(color: AppColors.brand500.withValues(alpha: 0.4), blurRadius: 32)],
              ),
              child: const Icon(Icons.mic, color: Colors.white, size: 64),
            ),
          ).animate(onPlay: (c) => c.repeat()).scale(
                begin: const Offset(0.97, 0.97),
                end: const Offset(1.03, 1.03),
                duration: 1400.ms,
                curve: Curves.easeInOut,
              ),
          const SizedBox(height: AppSpacing.xl),
          const Text('Tap to start recording', style: AppTextStyles.titleLg),
          const SizedBox(height: 4),
          Text('Speak naturally in the language you choose.',
              style: AppTextStyles.bodyMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: AppSpacing.lg),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
            child: picker,
          ),
        ],
      ),
    );
  }
}

class _Recording extends StatelessWidget {
  const _Recording({
    required this.seconds,
    required this.maxSeconds,
    required this.amp,
    required this.live,
    required this.onStop,
    required this.onCancel,
  });
  final int seconds;
  final int maxSeconds;
  final double amp;
  final String live;
  final VoidCallback onStop;
  final VoidCallback onCancel;
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(AppSpacing.lg),
      child: Column(
        children: [
          Text(
            '${seconds ~/ 60}:${(seconds % 60).toString().padLeft(2, '0')}',
            style: const TextStyle(fontSize: 40, fontWeight: FontWeight.w800),
          ),
          LinearProgressIndicator(value: seconds / maxSeconds, minHeight: 4),
          const SizedBox(height: AppSpacing.lg),
          SizedBox(
            height: 80,
            child: CustomPaint(
              size: const Size(double.infinity, 80),
              painter: _WavePainter(amp: amp),
            ),
          ),
          const SizedBox(height: AppSpacing.lg),
          Expanded(
            child: SingleChildScrollView(
              child: Text(
                live.isEmpty ? 'Listening…' : live,
                style: AppTextStyles.bodyLg.copyWith(color: Theme.of(context).colorScheme.onSurface),
              ),
            ),
          ),
          Row(children: [
            Expanded(
              child: OutlinedButton(
                onPressed: onCancel,
                child: const Text('Cancel'),
              ),
            ),
            const SizedBox(width: AppSpacing.md),
            Expanded(
              child: FilledButton.icon(
                onPressed: onStop,
                style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
                icon: const Icon(Icons.stop),
                label: const Text('Tap to stop'),
              ),
            ),
          ]),
        ],
      ),
    );
  }
}

class _WavePainter extends CustomPainter {
  _WavePainter({required this.amp});
  final double amp;
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = AppColors.brand500
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round;
    final centerY = size.height / 2;
    const bars = 36;
    final barWidth = size.width / (bars * 2);
    final rand = math.Random(amp.hashCode);
    for (var i = 0; i < bars; i++) {
      final h = (0.2 + rand.nextDouble() * amp) * (size.height * 0.9);
      final x = i * barWidth * 2 + barWidth;
      canvas.drawLine(Offset(x, centerY - h / 2), Offset(x, centerY + h / 2), paint);
    }
  }

  @override
  bool shouldRepaint(covariant _WavePainter old) => old.amp != amp;
}

class _Processing extends StatelessWidget {
  const _Processing({required this.phase});
  final String phase;
  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          const CircularProgressIndicator(),
          const SizedBox(height: AppSpacing.lg),
          Text(phase, style: AppTextStyles.headingMd),
        ],
      ),
    );
  }
}

class _Result extends StatelessWidget {
  const _Result({
    required this.result,
    required this.onUse,
    required this.onReprocess,
    required this.onDiscard,
    this.spokenLanguage,
  });

  /// Set when the note was not spoken in English.
  ///
  /// Extraction reads English only. Saying so is the difference between a rep
  /// concluding the feature is broken and a rep knowing their words are safe
  /// in the Raw tab.
  final String? spokenLanguage;
  final VoiceNoteResult result;
  final VoidCallback onUse;
  final VoidCallback onReprocess;
  final VoidCallback onDiscard;

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      child: Column(
        children: [
          const TabBar(tabs: [Tab(text: 'Structured'), Tab(text: 'Raw')]),
          Expanded(
            child: TabBarView(children: [
              _structured(context),
              _raw(context),
            ]),
          ),
          // The action row sits at the physical bottom of the screen, so it
          // needs the system inset. A Scaffold insets its FAB and bottom bar
          // but not a Column in `body` — which put 'Use this note' underneath
          // the Android navigation bar, unreachable on a gesture-nav device.
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.all(AppSpacing.md),
              child: Row(children: [
                IconButton(onPressed: onDiscard, icon: const Icon(Icons.delete_outline), tooltip: 'Discard'),
                IconButton(onPressed: onReprocess, icon: const Icon(Icons.refresh), tooltip: 'Re-process'),
                const Spacer(),
                FilledButton.icon(onPressed: onUse, icon: const Icon(Icons.check), label: const Text('Use this note')),
              ]),
            ),
          ),
        ],
      ),
    );
  }

  Widget _structured(BuildContext context) {
    final sections = <(IconData, String, String)>[
      (Icons.feedback_outlined, 'Doctor feedback', result.doctorFeedback),
      (Icons.medication_outlined, 'Products discussed', result.productsDiscussed.join(' · ')),
      (Icons.compare_arrows, 'Competitor mentions', result.competitorMentions.map((c) => '${c['product']} (${c['brand']})').join(' · ')),
      (Icons.checklist, 'Action items', result.actionItems.join('\n• ')),
      (Icons.event, 'Follow-up date', result.followUpDate ?? '—'),
      (Icons.summarize, 'Summary', result.summary),
    ];
    // Nothing was extracted at all. Six em dashes under the footer
    // "AI-generated · review before saving" is the app claiming to have
    // analysed a note it never read — the rep is invited to review content
    // that does not exist, and told the AI produced it.
    final extractedAnything = sections.any((s) => s.$3.trim().isNotEmpty && s.$3.trim() != '—');
    if (!extractedAnything) {
      return ListView(
        padding: const EdgeInsets.all(AppSpacing.lg),
        children: [
          if (spokenLanguage != null)
            NonEnglishNotice(localeLabel: spokenLanguage!)
          else
            const AiUnavailable(),
          const SizedBox(height: AppSpacing.md),
          Text(
            'Your recording is safe — open Raw to read or keep the transcript.',
            style: AppTextStyles.bodySm.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
        ],
      );
    }

    return ListView(
      padding: const EdgeInsets.all(AppSpacing.lg),
      children: [
        for (final s in sections) ...[
          Row(children: [Icon(s.$1, size: 18, color: AppColors.brand500), const SizedBox(width: 8), Text(s.$2, style: AppTextStyles.headingSm)]),
          const SizedBox(height: 6),
          Text(s.$3.isEmpty ? '—' : s.$3, style: AppTextStyles.bodyMd),
          const SizedBox(height: AppSpacing.md),
        ],
        Text('AI-generated · review before saving', style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      ],
    );
  }

  Widget _raw(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.all(AppSpacing.lg),
      child: SingleChildScrollView(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${result.transcript.split(RegExp(r'\s+')).length} words',
              style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 6),
          SelectableText(result.transcript, style: AppTextStyles.bodyMd),
        ]),
      ),
    );
  }
}
