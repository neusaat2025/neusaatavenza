import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_tts/flutter_tts.dart';

/// Tap-only speech. No microphone, automatic playback or AI model is involved.
/// Constructed lazily so simply viewing Avi never initializes audio.
class AviSpeech extends ChangeNotifier {
  static const _audio = MethodChannel('com.neusaat.avenza/avi_audio');
  static AviSpeech? _focusOwner;
  // flutter_tts has one platform channel. Share its dispatcher so a second
  // dashboard cannot steal completion callbacks from the first one.
  static FlutterTts? _sharedEngine;
  static AviSpeech? _speaker;
  bool _ownsFocus = false;
  FlutterTts? _engine;
  bool _disposed = false;
  int _generation = 0;
  bool speaking = false;
  bool busy = false;
  String? error;

  FlutterTts get _tts {
    if (_engine case final engine?) return engine;
    if (_sharedEngine case final engine?) return _engine = engine;
    final engine = FlutterTts();
    engine.setCompletionHandler(() => _speaker?._finished());
    engine.setCancelHandler(() => _speaker?._finished());
    engine.setErrorHandler((_) {
      final speaker = _speaker;
      if (speaker == null || speaker._disposed) return;
      speaker.error =
          'This voice could not play. Your brief is available as text.';
      speaker._finished();
    });
    return _engine = _sharedEngine = engine;
  }

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  void _finished() {
    if (_disposed) return;
    if (_speaker == this) _speaker = null;
    unawaited(_releaseFocus());
    speaking = false;
    busy = false;
    _changed();
  }

  Future<List<Map<String, String>>> englishVoices() async {
    try {
      final result = await _tts.getVoices.timeout(const Duration(seconds: 8));
      if (result is! List) return [];
      final seen = <String>{};
      return result
          .whereType<Map>()
          .where((v) {
            final locale =
                v['locale']?.toString().toLowerCase().replaceAll('_', '-') ??
                    '';
            return (locale == 'en' || locale.startsWith('en-')) &&
                v['name'] != null &&
                seen.add('${v['name']}/${v['locale']}');
          })
          .map((v) => <String, String>{
                'name': v['name'].toString(),
                'locale': v['locale'].toString()
              })
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> toggle(String text, {Map<String, String>? voice}) async {
    if (_disposed) return;
    if (speaking || busy) {
      await stop();
      return;
    }
    if (_speaker != null && _speaker != this) await _speaker!.stop();
    if (_disposed) return;
    _speaker = this;
    final generation = ++_generation;
    busy = true;
    error = null;
    _changed();
    bool cancelled() => _disposed || generation != _generation;
    try {
      final engine = _tts;
      final voices = await englishVoices();
      if (cancelled()) return;
      if (voices.isEmpty) {
        error =
            'No English voice is available. Read your brief below, or install an English voice in device settings.';
        _finished();
        return;
      }
      final chosen = voices
              .where((v) =>
                  v['name'] == voice?['name'] &&
                  v['locale'] == voice?['locale'])
              .firstOrNull ??
          voices
              .where((v) =>
                  v['locale']!.replaceAll('_', '-').toLowerCase() == 'en-in')
              .firstOrNull ??
          voices.first;
      await engine
          .setLanguage(chosen['locale']!)
          .timeout(const Duration(seconds: 5));
      if (cancelled()) return;
      await engine.setVoice(chosen).timeout(const Duration(seconds: 5));
      if (cancelled()) return;
      await engine.setSpeechRate(0.45).timeout(const Duration(seconds: 5));
      if (cancelled()) return;
      if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
        if (_focusOwner != null && _focusOwner != this) {
          await _focusOwner!.stop();
        }
        _focusOwner = this;
        _audio.setMethodCallHandler((call) async {
          if (call.method == 'interrupted') await stop();
        });
        _ownsFocus = await _audio
                .invokeMethod<bool>('request')
                .timeout(const Duration(seconds: 3)) ==
            true;
        if (cancelled()) {
          await _releaseFocus();
          return;
        }
        if (!_ownsFocus) throw StateError('Audio is being used by another app');
      }
      busy = false;
      speaking = true;
      _changed();
      final result =
          await engine.speak(text).timeout(const Duration(seconds: 8));
      if (cancelled()) return;
      if (result != 1) {
        error =
            'Speech is unavailable right now. Your brief is available as text.';
        _finished();
      }
    } catch (_) {
      if (!cancelled()) {
        error =
            'Speech is unavailable right now. Your brief is available as text.';
        await stop(clearError: false);
      }
    }
  }

  Future<void> stop({bool clearError = true}) async {
    ++_generation;
    if (clearError) error = null;
    final ownsSpeech = _speaker == this;
    _finished();
    try {
      if (ownsSpeech) await _engine?.stop().timeout(const Duration(seconds: 3));
    } catch (_) {/* Text remains usable. */}
  }

  Future<void> _releaseFocus() async {
    if (_focusOwner != this) return;
    _focusOwner = null;
    _audio.setMethodCallHandler(null);
    _ownsFocus = false;
    try {
      await _audio.invokeMethod<void>('release');
    } catch (_) {/* Already detached. */}
  }

  @override
  void dispose() {
    final ownsSpeech = _speaker == this;
    if (ownsSpeech) _speaker = null;
    _disposed = true;
    unawaited(_releaseFocus());
    ++_generation;
    if (ownsSpeech && _engine != null) {
      unawaited(_engine!.stop().catchError((_) => null));
    }
    super.dispose();
  }
}
