/// Continuous dictation, and saying why it stopped.
///
/// Android's `SpeechRecognizer` is built for a single utterance. It ends the
/// session on the first sustained silence and does not come back; `listenFor`
/// and `pauseFor` move that moment but cannot remove it. Both recorders in this
/// app called `listen()` once and read `lastRecognizedWords` at the end, so a
/// two-hour meeting transcribed whatever was said before the first six-second
/// pause and then silently stopped — usually a sentence or two. The summariser
/// was then blamed for producing nothing, when it had been handed nothing.
///
/// So a session here is not one recogniser call. It is a sequence of them:
/// finalised text is committed as it arrives, the recogniser is restarted while
/// the rep is still recording, and the transcript is the accumulation rather
/// than whatever the last call happened to hold.
///
/// The second half is telling the truth about failure. Both call sites passed
/// `onError: (_) {}`, which is how "Tamil produces nothing" became
/// indistinguishable from "nobody spoke". Faults are classified into the ones a
/// rep can act on, and the caller is expected to show them.
library;

import 'dart:async';

/// Why recognition stopped, in terms a rep can act on.
enum SpeechFault {
  /// The device has no offline pack for this language.
  ///
  /// The commonest real failure and the least visible one. `onDevice: true`
  /// asks the platform for strictly offline recognition; a handset with no pack
  /// for Tamil answers with an error and no words. Nothing is wrong with the
  /// microphone, the app or the model.
  languageUnavailable,

  /// The microphone was refused.
  permissionDenied,

  /// Nothing was heard. Routine mid-meeting and never worth showing.
  noSpeech,

  /// The recogniser was already running, or the platform is busy.
  busy,

  /// Reached the platform recogniser and failed for another reason.
  unknown,
}

/// Whether this fault ends the session or is just a pause in it.
///
/// Silence and timeouts are the normal rhythm of a meeting — a rep listening to
/// a doctor for a minute produces both. Restarting through them is the whole
/// point of this class. A missing language pack or a refused microphone will
/// not fix itself, and retrying is a battery drain that hides the problem.
bool isFatalSpeechFault(SpeechFault fault) => switch (fault) {
      SpeechFault.languageUnavailable || SpeechFault.permissionDenied => true,
      SpeechFault.noSpeech || SpeechFault.busy || SpeechFault.unknown => false,
    };

/// Map a platform error code onto something actionable.
///
/// Codes are matched loosely on purpose. `speech_to_text` passes the platform's
/// own string through, Android and iOS do not agree on spelling, and the set
/// has changed between plugin versions — an unrecognised code must degrade to
/// [SpeechFault.unknown] rather than crash a recording in progress.
SpeechFault classifySpeechError(String code) {
  final c = code.toLowerCase();
  if (c.contains('language') || c.contains('locale')) {
    return SpeechFault.languageUnavailable;
  }
  if (c.contains('permission') || c.contains('denied') || c.contains('insufficient')) {
    return SpeechFault.permissionDenied;
  }
  if (c.contains('no_match') || c.contains('nomatch') || c.contains('speech_timeout')) {
    return SpeechFault.noSpeech;
  }
  if (c.contains('busy') || c.contains('recognizer_busy')) return SpeechFault.busy;
  return SpeechFault.unknown;
}

/// What to tell the rep, and what they can do about it.
///
/// Named for the setting they have to open. "Speech recognition unavailable"
/// tells someone standing outside a clinic nothing they can act on; naming the
/// offline pack turns it into a two-minute fix.
String speechFaultMessage(SpeechFault fault, {String? languageLabel}) {
  final language = languageLabel ?? 'this language';
  return switch (fault) {
    SpeechFault.languageUnavailable =>
      'This device has no offline voice pack for $language, so nothing can be '
          'transcribed while recording stays on the device. Install it under '
          'Settings › General management › Language and input › '
          'Voice input › Offline speech recognition.',
    SpeechFault.permissionDenied =>
      'Microphone access was refused, so nothing can be transcribed. Allow it '
          'under Settings › Apps › Neusaat Avenza › Permissions.',
    SpeechFault.busy =>
      'Another app is using the microphone. Close it and start again.',
    SpeechFault.noSpeech => 'Nothing was heard.',
    SpeechFault.unknown =>
      'Voice recognition stopped unexpectedly. The audio is still being recorded.',
  };
}

/// One call to the platform recogniser.
///
/// A seam rather than the plugin, so the restart logic — the part that was
/// wrong — is testable without a microphone. Implementations call [onWords] as
/// text arrives, once with `isFinal: true` when the platform settles on a
/// result, and [onDone] when the recogniser has stopped for any reason.
typedef SpeechListenOnce = Future<void> Function({
  required String localeId,
  required void Function(String words, bool isFinal) onWords,
  required void Function(String errorCode) onError,
  required void Function() onDone,
});

/// A transcript assembled across as many recogniser sessions as it takes.
class ContinuousTranscriber {
  ContinuousTranscriber({
    required SpeechListenOnce listenOnce,
    this.maxConsecutiveFailures = 5,
  }) : _listenOnce = listenOnce;

  final SpeechListenOnce _listenOnce;

  /// How many restarts in a row may fail before giving up.
  ///
  /// A recogniser that errors immediately every time would otherwise be
  /// restarted forever, which on a phone in a pocket is a flat battery by
  /// lunchtime. Reset by any successful recognition.
  final int maxConsecutiveFailures;

  final _committed = <String>[];
  String _partial = '';
  bool _running = false;
  int _failures = 0;

  /// Raised for faults worth showing. Silence is not one of them.
  final _faults = StreamController<SpeechFault>.broadcast();
  Stream<SpeechFault> get faults => _faults.stream;

  /// Raised whenever the visible text changes.
  final _updates = StreamController<String>.broadcast();
  Stream<String> get updates => _updates.stream;

  bool get isRunning => _running;

  /// Everything heard so far, including the sentence in progress.
  String get text {
    final parts = [..._committed, if (_partial.isNotEmpty) _partial];
    return parts.join(' ').trim();
  }

  /// Begin, and keep going until [stop].
  Future<void> start(String localeId) async {
    if (_running) return;
    _running = true;
    _failures = 0;
    await _listen(localeId);
  }

  Future<void> _listen(String localeId) async {
    if (!_running) return;

    // Anything already finalised is banked before the next session opens. The
    // platform's own buffer resets on every call, so a transcript that lives
    // only there loses everything each time the rep pauses to listen.
    _commitPartial();

    try {
      await _listenOnce(
        localeId: localeId,
        onWords: (words, isFinal) {
          _failures = 0;
          if (isFinal) {
            _partial = words;
            _commitPartial();
          } else {
            _partial = words;
          }
          _updates.add(text);
        },
        onError: (code) {
          final fault = classifySpeechError(code);
          if (isFatalSpeechFault(fault)) {
            // No amount of retrying installs a language pack.
            _running = false;
            _faults.add(fault);
            return;
          }
          // Silence is the normal rhythm of a meeting and is never surfaced;
          // anything else is counted towards giving up.
          if (fault != SpeechFault.noSpeech) _failures += 1;
        },
        onDone: () {
          if (!_running) return;
          if (_failures >= maxConsecutiveFailures) {
            _running = false;
            _faults.add(SpeechFault.unknown);
            return;
          }
          // The restart that makes this continuous. Android ends a session at
          // the first sustained silence; a meeting is mostly silence from the
          // recogniser's point of view.
          unawaited(_listen(localeId));
        },
      );
    } catch (_) {
      _failures += 1;
      if (_failures >= maxConsecutiveFailures) {
        _running = false;
        _faults.add(SpeechFault.unknown);
      } else if (_running) {
        unawaited(_listen(localeId));
      }
    }
  }

  void _commitPartial() {
    final text = _partial.trim();
    _partial = '';
    if (text.isEmpty) return;
    // Recognisers repeat a settled sentence into the next session often enough
    // that a transcript reads double without this.
    if (_committed.isNotEmpty && _committed.last == text) return;
    _committed.add(text);
  }

  /// Stop, and return everything heard.
  String stop() {
    _running = false;
    _commitPartial();
    return text;
  }

  Future<void> dispose() async {
    _running = false;
    await _faults.close();
    await _updates.close();
  }
}
