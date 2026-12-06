/// Binding `speech_to_text` to the transcriber.
///
/// Kept apart from `speech_session.dart` so the restart logic stays testable
/// without a microphone. Everything platform-shaped lives here; everything
/// decided lives there.
///
/// The awkwardness this smooths over: a session's *end* is not reported to the
/// call that started it. `listen()` returns as soon as the recogniser is
/// listening, and completion arrives later through the `onStatus` callback
/// handed to `initialize()` — once, for the whole plugin, not per call. So this
/// owns the instance and routes those callbacks to whichever session is running.
library;

import 'package:speech_to_text/speech_to_text.dart' as stt;

import 'speech_session.dart';

/// One recogniser, adapted to the [SpeechListenOnce] seam.
class SttRecogniser {
  SttRecogniser(this._speech, {this.onDevice = true});

  final stt.SpeechToText _speech;

  /// Keep audio on the handset.
  ///
  /// True everywhere in this app, and deliberately: this transcribes meetings
  /// with doctors, and the alternative is streaming that to a cloud recogniser.
  /// The cost is that a language with no offline pack recognises nothing —
  /// which is now reported as [SpeechFault.languageUnavailable] rather than
  /// looking like silence.
  final bool onDevice;

  void Function(String code)? _onError;
  void Function()? _onDone;

  /// Guards against a doubled ending.
  ///
  /// Android reports `notListening` and then `done` for the same session. Both
  /// map to "this session is over", and acting on both starts two recognisers,
  /// the second of which immediately errors as busy.
  int _session = 0;
  int _endedSession = -1;

  bool get isAvailable => _speech.isAvailable;

  /// The underlying instance, for enumerating what this device can hear.
  ///
  /// `locales()` is a query about the device rather than about a session, so the
  /// picker is handed the instance directly instead of a seam it would only pass
  /// straight through.
  stt.SpeechToText get speech => _speech;

  Future<bool> initialize() => _speech.initialize(
        onError: (error) => _onError?.call(error.errorMsg),
        onStatus: (status) {
          if (status != 'done' && status != 'notListening') return;
          if (_endedSession == _session) return;
          _endedSession = _session;
          _onDone?.call();
        },
      );

  SpeechListenOnce get listenOnce => ({
        required String localeId,
        required void Function(String words, bool isFinal) onWords,
        required void Function(String errorCode) onError,
        required void Function() onDone,
      }) async {
        _session += 1;
        _onError = onError;
        _onDone = onDone;

        await _speech.listen(
          localeId: localeId,
          onResult: (result) => onWords(result.recognizedWords, result.finalResult),
          // Both windows are the platform's, not ours: Android shortens them at
          // will and ends the session regardless. They used to be set as though
          // they governed the whole recording — two hours and a six-second
          // pause — which is why the transcript ended at the first silence.
          // Sized now for one utterance, because that is all a session is.
          listenFor: const Duration(minutes: 2),
          pauseFor: const Duration(seconds: 8),
          listenOptions: stt.SpeechListenOptions(
            partialResults: true,
            // The transcriber decides what is fatal. Cancelling here would end
            // a meeting on the first stretch of silence.
            cancelOnError: false,
            onDevice: onDevice,
          ),
        );
      };

  Future<void> cancel() async {
    _onError = null;
    _onDone = null;
    await _speech.cancel();
  }

  Future<void> stop() async {
    _onError = null;
    _onDone = null;
    await _speech.stop();
  }
}
