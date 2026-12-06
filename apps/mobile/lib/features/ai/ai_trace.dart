import 'package:flutter/foundation.dart';

/// Phase timings for one inference, so the bottleneck is measured rather than
/// guessed at.
///
/// Every number the performance report asks for comes from here: prompt build,
/// tokenize+prefill, time to first token, decode rate, total. It emits **one**
/// summary line per request rather than a line per token — per-token logging
/// over a JNI→Dart bridge is itself a cost, and hundreds of lines make the
/// interesting numbers unreadable.
class AiTrace {
  AiTrace(this.label) : _started = DateTime.now();

  final String label;
  final DateTime _started;

  DateTime? _promptBuilt;
  DateTime? _generationRequested;
  DateTime? _firstToken;
  DateTime? _finished;

  int _tokenEvents = 0;
  int _characters = 0;
  String? _outcome;

  /// Context assembled and ready to send.
  void promptBuilt() => _promptBuilt ??= DateTime.now();

  /// Handed to the native runtime. The gap to [firstToken] is tokenize +
  /// prefill + the first decode — the part that grows with prompt length.
  void generationRequested() => _generationRequested ??= DateTime.now();

  void tokenReceived(String token) {
    _firstToken ??= DateTime.now();
    _tokenEvents++;
    _characters += token.length;
  }

  void finished({String outcome = 'ok'}) {
    _finished ??= DateTime.now();
    _outcome = outcome;
  }

  int? _msTo(DateTime? point) => point?.difference(_started).inMilliseconds;

  /// Milliseconds from the request arriving to the first visible token — the
  /// number the user actually feels.
  int? get timeToFirstTokenMs => _msTo(_firstToken);

  int? get totalMs => _msTo(_finished);

  /// Decode rate over the streaming window only, excluding prefill, so it is
  /// comparable between a short and a long prompt.
  ///
  /// Approximate: the bridge emits text fragments, not tokens, so this counts
  /// emission events. Good enough to tell 3/s from 30/s, which is the decision
  /// this measurement exists to inform.
  double? get tokensPerSecond {
    final first = _firstToken;
    final last = _finished;
    if (first == null || last == null || _tokenEvents < 2) return null;
    final seconds = last.difference(first).inMilliseconds / 1000;
    if (seconds <= 0) return null;
    return (_tokenEvents - 1) / seconds;
  }

  /// One line, always — this is diagnostics a field build should still produce
  /// when a rep reports "the agent is slow", not something only visible in a
  /// debug session.
  void log() {
    final parts = <String>[
      'ai/$label',
      if (_msTo(_promptBuilt) case final promptMs?) 'prompt=${promptMs}ms',
      if (_generationRequested != null && _firstToken != null)
        'prefill+ttft=${_firstToken!.difference(_generationRequested!).inMilliseconds}ms',
      if (timeToFirstTokenMs case final ttft?) 'ttft=${ttft}ms',
      'chunks=$_tokenEvents',
      'chars=$_characters',
      if (tokensPerSecond case final rate?) 'rate=${rate.toStringAsFixed(1)}/s',
      if (totalMs case final total?) 'total=${total}ms',
      'outcome=${_outcome ?? 'incomplete'}',
    ];
    // debugPrint rather than print: it rate-limits, so a burst cannot itself
    // become the bottleneck being measured.
    debugPrint(parts.join(' '));
  }
}
