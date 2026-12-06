// Speech recognition must stay on the device.
//
// The product's AI story is that nothing leaves the phone: Qwen3 runs locally
// and the summariser never calls out. Transcription is the one place that
// promise can leak, because `speech_to_text` streams to the platform's cloud
// recogniser unless `onDevice: true` is set — and the platform gives no
// indication which one served a result.
//
// `voice_note_service` set it. `meeting_recorder_screen` did not, so up to two
// hours of a doctor meeting could reach Google's recogniser while the feature
// was described as on-device. A source-level check rather than a behavioural
// one, because the defect is an omission at a call site: the next one added
// would be just as easy to miss, and no runtime test would catch it either.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('every SpeechListenOptions opts in to on-device recognition', () {
    final offenders = <String>[];

    for (final entity in Directory('lib').listSync(recursive: true)) {
      if (entity is! File || !entity.path.endsWith('.dart')) continue;
      final source = entity.readAsStringSync();

      var index = source.indexOf('SpeechListenOptions(');
      while (index != -1) {
        // Read to the matching close paren so nested calls do not truncate the
        // window and hide an argument.
        var depth = 0;
        var end = index + 'SpeechListenOptions('.length - 1;
        for (var i = end; i < source.length; i++) {
          if (source[i] == '(') depth++;
          if (source[i] == ')') {
            depth--;
            if (depth == 0) {
              end = i;
              break;
            }
          }
        }
        final args = source.substring(index, end + 1);
        // `onDevice: onDevice` is the single adapter forwarding its own field,
        // which `ai_speech_locale_test` pins to a default of true. Anything else
        // must say `true` outright at the call site.
        final optsIn = args.contains('onDevice: true') ||
            (entity.path.replaceAll(r'\', '/').endsWith('speech/stt_adapter.dart') &&
                args.contains('onDevice: onDevice'));
        if (!optsIn) {
          offenders.add('${entity.path}: $args');
        }
        index = source.indexOf('SpeechListenOptions(', end);
      }
    }

    expect(
      offenders,
      isEmpty,
      reason: 'these listen calls may stream audio to a cloud recogniser:\n'
          '${offenders.join('\n')}',
    );
  });

  test('the check actually finds the call site it is meant to police', () {
    // Guards against the scan silently passing because it matched nothing —
    // a rename of the options class would otherwise turn this green forever.
    var found = 0;
    for (final entity in Directory('lib').listSync(recursive: true)) {
      if (entity is! File || !entity.path.endsWith('.dart')) continue;
      found += 'SpeechListenOptions('.allMatches(entity.readAsStringSync()).length;
    }
    expect(found, greaterThanOrEqualTo(1));

    // Exactly one, and deliberately so. Both recorders used to call the plugin
    // themselves and one of them was missed for a while — the omission that put
    // two hours of a doctor meeting within reach of a cloud recogniser. A second
    // call site appearing is not necessarily wrong, but it is the moment this
    // decision needs making again rather than inheriting.
    expect(found, 1,
        reason: 'speech now goes through SttRecogniser; a new direct call site '
            'has to re-argue the on-device guarantee');
  });
}
