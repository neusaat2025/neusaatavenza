// Which language the rep is about to speak.
//
// Both recorders pinned `localeId: 'en_IN'`. A rep speaking Tamil got an
// English recogniser guessing at Tamil phonemes, and the structured fields came
// back empty — which read as the AI failing when it had never been handed
// anything to work with.
//
// The constraint that shapes this is `onDevice: true`, set deliberately on both
// call sites so audio never leaves the handset. The cost is that recognition
// only works for languages the device has an offline pack for.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/ai/speech/speech_locales.dart';

String read(String path) => File(path).readAsStringSync();

void main() {
  group('a locale', () {
    test('knows whether extraction can read it', () {
      // Extraction reads English. Everything else needs translating first,
      // which is a separate decision the caller makes explicitly.
      expect(const SpeechLocale(id: 'en_IN', label: 'English (India)').isEnglish, isTrue);
      expect(const SpeechLocale(id: 'en_US', label: 'English (US)').isEnglish, isTrue);
      expect(const SpeechLocale(id: 'ta_IN', label: 'Tamil (India)').isEnglish, isFalse);
      expect(const SpeechLocale(id: 'hi_IN', label: 'Hindi (India)').isEnglish, isFalse);
    });
  });

  group('the languages this field force works in', () {
    test('come first, but nothing is filtered out', () {
      // Ordering only. A rep in Coimbatore should not scroll past forty locales
      // to find Tamil — but a device that reports something unusual must still
      // offer it, because we cannot know every market.
      expect(kPreferredLocaleOrder, contains('ta_IN'));
      expect(kPreferredLocaleOrder, contains('hi_IN'));
      expect(kPreferredLocaleOrder.first, 'en_IN');
    });

    test('cover the major Indian languages a rep is likely to use', () {
      for (final locale in const ['ta_IN', 'hi_IN', 'te_IN', 'kn_IN', 'ml_IN', 'mr_IN']) {
        expect(kPreferredLocaleOrder, contains(locale), reason: locale);
      }
    });
  });

  group('the recorders no longer assume English', () {
    test('neither call site pins a locale', () {
      // The defect, in its exact shape.
      for (final path in const [
        'lib/features/ai/voice_notes/voice_note_service.dart',
        'lib/features/ai/meeting_recorder/meeting_recorder_screen.dart',
      ]) {
        expect(read(path), isNot(contains("localeId: 'en_IN'")), reason: path);
      }
    });

    test('both take the choice from the rep', () {
      // Both now hand the locale to `ContinuousTranscriber.start`, which passes
      // it to every restarted session — a restart that quietly reverted to the
      // default would transcribe Tamil with an English recogniser.
      expect(
        read('lib/features/ai/voice_notes/voice_note_service.dart'),
        contains('transcriber.start(localeId)'),
      );
      expect(
        read('lib/features/ai/meeting_recorder/meeting_recorder_screen.dart'),
        contains('transcriber.start(_localeId)'),
      );
    });

    test('recognition still never leaves the device', () {
      // The picker exists *because* of this setting, and would be pointless
      // without it — a cloud recogniser handles any language and also ships a
      // doctor meeting off the handset.
      //
      // Both call sites used to set this themselves, and one of them was missed
      // for a while. There is now a single place that talks to the plugin, and
      // it defaults to on-device; `speech_on_device_test.dart` holds it to that
      // and to remaining the only such place.
      expect(
        read('lib/features/ai/speech/stt_adapter.dart'),
        contains('this.onDevice = true'),
      );
    });
  });

  group('a non-English note', () {
    test('is not presented as a failure', () {
      // Six blank fields under "AI-generated" was the old behaviour. A Tamil
      // note is not a failed note; it is a note the extractor cannot read yet.
      final screen = read('lib/features/ai/voice_notes/voice_note_screen.dart');

      expect(screen, contains('NonEnglishNotice'));
      expect(screen, contains('spokenLanguage'));
    });

    test('keeps the rep\'s own words', () {
      final picker = read('lib/features/ai/speech/language_picker.dart');

      expect(picker, contains('kept exactly as spoken'));
    });
  });

  group('the picker', () {
    final picker = read('lib/features/ai/speech/language_picker.dart');

    test('shows nothing when the device reports no languages', () {
      // A disabled dropdown offering nothing raises a question the screen
      // cannot answer. The handset still records audio.
      expect(picker, contains('if (!_loaded || _locales.isEmpty) return const SizedBox.shrink();'));
    });

    test('locks while recording', () {
      // Switching mid-sentence restarts recognition and loses what was said.
      expect(picker, contains('final bool enabled;'));
    });

    test('corrects the caller when the device cannot do its default', () {
      // A handset without en_IN would otherwise transcribe against a locale it
      // does not have, and hear nothing.
      expect(picker, contains('preferred.id != widget.selected'));
    });
  });

  group('translation is not attempted', () {
    test('nothing in the speech path asks a model to translate', () {
      // Measured and rejected. On a Galaxy Tab A9+, Qwen3-0.6B turned a Hindi
      // note meaning "come next week" into "the next day was mentioned" — a
      // follow-up date silently moved by six days. That is not a degraded
      // feature; it is a rep visiting on the wrong day because the app said so.
      for (final path in const [
        'lib/features/ai/speech/speech_locales.dart',
        'lib/features/ai/speech/language_picker.dart',
        'lib/features/ai/voice_notes/voice_note_service.dart',
      ]) {
        expect(read(path).toLowerCase(), isNot(contains('translate to english')), reason: path);
      }
    });

    test('the measurement that decided it is recorded', () {
      // With the model and device it was taken on, so the next person
      // re-measures rather than trusting a note of unknown age.
      final source = read('lib/features/ai/speech/speech_locales.dart');

      expect(source, contains(r'kTranslationMeasuredAt'));
      expect(source, contains('next week into next day'));
    });
  });
}
