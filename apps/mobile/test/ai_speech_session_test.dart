// Transcribing something longer than one sentence.
//
// The bug this exists for: both recorders called the platform recogniser once
// and read `lastRecognizedWords` at the end. Android ends a session at the first
// sustained silence, so a two-hour meeting produced whatever was said before the
// first six-second pause. The summariser was then reported as broken, having
// been handed two sentences of a two-hour conversation.
//
// No microphone here — the seam is one function, which is the point. What is
// under test is the restarting and the accounting, which is where it was wrong.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/ai/speech/speech_session.dart';

/// A scripted recogniser.
///
/// Each entry is one session: the words it produces, then how it ends. Real
/// recognition is a series of these, which is exactly what was not modelled.
class _FakeRecogniser {
  _FakeRecogniser(this.sessions);

  final List<void Function(Session s)> sessions;
  int started = 0;
  final localesAsked = <String>[];

  SpeechListenOnce get listen => ({
        required String localeId,
        required void Function(String words, bool isFinal) onWords,
        required void Function(String errorCode) onError,
        required void Function() onDone,
      }) async {
        localesAsked.add(localeId);
        final index = started++;
        if (index >= sessions.length) {
          // Nothing scripted: stay quiet rather than ending, so a test that
          // over-restarts hangs on an assertion instead of looping forever.
          return;
        }
        sessions[index](Session(onWords, onError, onDone));
      };
}

class Session {
  Session(this.words, this.error, this.done);
  final void Function(String, bool) words;
  final void Function(String) error;
  final void Function() done;
}

/// One session that speaks and then falls silent, the ordinary case.
void Function(Session) says(String text) => (s) {
      s.words(text, false);
      s.words(text, true);
      s.done();
    };

/// One session that ends with an error, then stops.
void Function(Session) fails(String code) => (s) {
      s.error(code);
      s.done();
    };

void main() {
  group('classifying what the platform said', () {
    test('recognises a missing offline language pack', () {
      // The commonest real failure, and the one that reads as "the AI is
      // broken" when it is swallowed.
      for (final code in const [
        'error_language_unavailable',
        'error_language_not_supported',
        'ERROR_LANGUAGE_UNAVAILABLE',
      ]) {
        expect(classifySpeechError(code), SpeechFault.languageUnavailable, reason: code);
      }
    });

    test('recognises a refused microphone', () {
      expect(classifySpeechError('error_permission'), SpeechFault.permissionDenied);
      expect(classifySpeechError('insufficient_permissions'), SpeechFault.permissionDenied);
    });

    test('treats silence as silence', () {
      expect(classifySpeechError('error_no_match'), SpeechFault.noSpeech);
      expect(classifySpeechError('error_speech_timeout'), SpeechFault.noSpeech);
    });

    test('an unknown code degrades rather than throwing', () {
      // The plugin passes the platform's own string through and the set has
      // changed between versions. A recording in progress must survive one.
      expect(classifySpeechError('error_something_new'), SpeechFault.unknown);
      expect(classifySpeechError(''), SpeechFault.unknown);
    });

    test('only the faults that will not fix themselves are fatal', () {
      expect(isFatalSpeechFault(SpeechFault.languageUnavailable), isTrue);
      expect(isFatalSpeechFault(SpeechFault.permissionDenied), isTrue);
      // Restarting through silence is the entire purpose of the transcriber.
      expect(isFatalSpeechFault(SpeechFault.noSpeech), isFalse);
      expect(isFatalSpeechFault(SpeechFault.busy), isFalse);
    });
  });

  group('what the rep is told', () {
    test('names the setting that fixes a missing pack', () {
      final message = speechFaultMessage(
        SpeechFault.languageUnavailable,
        languageLabel: 'Tamil',
      );

      expect(message, contains('Tamil'));
      // "Speech recognition unavailable" is not actionable outside a clinic.
      expect(message, contains('Offline speech recognition'));
    });

    test('does not blame the app for a device setting', () {
      final message = speechFaultMessage(SpeechFault.languageUnavailable).toLowerCase();

      expect(message, isNot(contains('error')));
      expect(message, isNot(contains('failed')));
    });

    test('says the audio survives when transcription does not', () {
      // The recording keeps running; a rep who thinks they lost the meeting
      // will stop and start again, and lose it for real.
      expect(speechFaultMessage(SpeechFault.unknown), contains('still being recorded'));
    });
  });

  group('a transcript across several recogniser sessions', () {
    test('keeps what earlier sessions heard', () async {
      // The whole bug in one assertion. Reading only the last session gives
      // "and come back next week" for the entire meeting.
      final fake = _FakeRecogniser([
        says('the doctor asked for samples'),
        says('and come back next week'),
      ]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      expect(t.text, 'the doctor asked for samples and come back next week');
      expect(fake.started, greaterThanOrEqualTo(2));
      await t.dispose();
    });

    test('restarts through silence rather than ending', () async {
      final fake = _FakeRecogniser([
        says('first'),
        fails('error_no_match'),
        says('second'),
      ]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      // A minute of the rep listening to a doctor is silence to the recogniser,
      // and must not end the meeting's transcript.
      expect(t.text, 'first second');
      expect(t.isRunning, isTrue);
      await t.dispose();
    });

    test('asks for the same language every time', () async {
      final fake = _FakeRecogniser([says('one'), says('two')]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('ta_IN');
      await Future<void>.delayed(Duration.zero);

      // A restart that quietly reverted to the default would transcribe Tamil
      // speech with an English recogniser and produce plausible nonsense.
      expect(fake.localesAsked, everyElement('ta_IN'));
      await t.dispose();
    });

    test('does not repeat a sentence the recogniser settles on twice', () async {
      final fake = _FakeRecogniser([
        (s) {
          s.words('hello there', true);
          s.done();
        },
        (s) {
          s.words('hello there', true);
          s.done();
        },
      ]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      expect(t.text, 'hello there');
      await t.dispose();
    });

    test('shows the sentence in progress before it is settled', () async {
      final fake = _FakeRecogniser([
        (s) => s.words('the doctor is say', false),
      ]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      // A rep watching a blank screen assumes it is not working.
      expect(t.text, 'the doctor is say');
      await t.dispose();
    });

    test('emits an update as text arrives', () async {
      final fake = _FakeRecogniser([says('one'), says('two')]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);
      final seen = <String>[];
      t.updates.listen(seen.add);

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      expect(seen, isNotEmpty);
      expect(seen.last, 'one two');
      await t.dispose();
    });
  });

  group('giving up honestly', () {
    test('stops on a missing language pack instead of retrying forever', () async {
      final fake = _FakeRecogniser([
        fails('error_language_unavailable'),
        says('should never run'),
      ]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);
      final faults = <SpeechFault>[];
      t.faults.listen(faults.add);

      await t.start('ta_IN');
      await Future<void>.delayed(Duration.zero);

      expect(faults, [SpeechFault.languageUnavailable]);
      expect(t.isRunning, isFalse);
      // No amount of restarting installs a pack; doing so is a flat battery.
      expect(fake.started, 1);
      await t.dispose();
    });

    test('stops after repeated unexplained failures', () async {
      final fake = _FakeRecogniser(
        List.generate(10, (_) => fails('error_client')),
      );
      final t = ContinuousTranscriber(
        listenOnce: fake.listen,
        maxConsecutiveFailures: 3,
      );
      final faults = <SpeechFault>[];
      t.faults.listen(faults.add);

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      expect(t.isRunning, isFalse);
      expect(faults, [SpeechFault.unknown]);
      expect(fake.started, lessThanOrEqualTo(4));
      await t.dispose();
    });

    test('a success resets the failure count', () async {
      // Two bad sessions early in a long meeting must not end it an hour later.
      final fake = _FakeRecogniser([
        fails('error_client'),
        fails('error_client'),
        says('recovered'),
        fails('error_client'),
        fails('error_client'),
        says('still going'),
      ]);
      final t = ContinuousTranscriber(
        listenOnce: fake.listen,
        maxConsecutiveFailures: 3,
      );

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      expect(t.text, 'recovered still going');
      expect(t.isRunning, isTrue);
      await t.dispose();
    });

    test('silence never counts towards giving up', () async {
      final fake = _FakeRecogniser([
        ...List.generate(6, (_) => fails('error_no_match')),
        says('finally'),
      ]);
      final t = ContinuousTranscriber(
        listenOnce: fake.listen,
        maxConsecutiveFailures: 3,
      );

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);

      // Six quiet stretches is an ordinary meeting, not a broken recogniser.
      expect(t.text, 'finally');
      await t.dispose();
    });
  });

  group('stopping', () {
    test('returns everything and banks the unfinished sentence', () async {
      final fake = _FakeRecogniser([
        (s) {
          s.words('settled sentence', true);
          s.words('half a thought', false);
        },
      ]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('en_IN');
      await Future<void>.delayed(Duration.zero);
      final transcript = t.stop();

      // A rep who stops mid-sentence should not lose it.
      expect(transcript, 'settled sentence half a thought');
      expect(t.isRunning, isFalse);
      await t.dispose();
    });

    test('does not restart after being stopped', () async {
      final fake = _FakeRecogniser([
        (s) {
          s.words('one', true);
        },
      ]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('en_IN');
      t.stop();
      await Future<void>.delayed(Duration.zero);

      expect(fake.started, 1);
      await t.dispose();
    });

    test('an empty meeting returns empty, not a stray space', () async {
      final fake = _FakeRecogniser([]);
      final t = ContinuousTranscriber(listenOnce: fake.listen);

      await t.start('en_IN');

      expect(t.stop(), isEmpty);
      await t.dispose();
    });
  });
}
