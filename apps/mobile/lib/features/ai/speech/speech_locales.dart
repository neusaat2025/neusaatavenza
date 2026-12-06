/// Which language the rep is about to speak.
///
/// Both recorders pinned `localeId: 'en_IN'`. A rep speaking Tamil got an
/// English recogniser guessing at Tamil phonemes, and the structured fields
/// came back empty — which read as the AI failing when the AI had never been
/// given anything to work with.
///
/// The constraint that shapes everything here is `onDevice: true`, which both
/// recorders set deliberately: audio never leaves the handset, and a meeting
/// with a doctor is exactly the content that must not be streamed to a cloud
/// recogniser. The cost is that recognition only works for languages the
/// device has an **offline pack** for. Offering a language the device cannot
/// hear produces silence and no explanation, which is worse than not offering
/// it — so this lists what the platform actually reports and says plainly that
/// a missing pack is a device setting, not an app fault.
library;

import 'package:shared_preferences/shared_preferences.dart';
import 'package:speech_to_text/speech_to_text.dart' as stt;

/// Why there is no translation step here.
///
/// Measured on a Galaxy Tab A9+ with Qwen3-0.6B, using ordinary field
/// sentences rather than textbook ones. Both probes mean *the doctor asked for
/// a sample and said come next week* — a sample request and a follow-up date,
/// which is exactly what the extractor needs:
///
/// ```
/// ta  மருத்துவர் மாதிரி கேட்டார். அடுத்த வாரம் வர சொன்னார்.
///     -> "The doctor asked. He replied."
///
/// hi  डॉक्टर ने सैंपल मांगा। अगले हफ्ते आने को कहा।
///     -> "Doctor asked for a simple request. The next day was mentioned."
/// ```
///
/// Both lose the sample request. The Hindi one turns *sample* into *simple
/// request* and — worse — turns **next week into next day**. A follow-up date
/// silently moved by six days is not a degraded feature, it is a rep visiting
/// on the wrong day because the app told them to.
///
/// So the transcript is kept in the language it was spoken and labelled, and
/// extraction stays English-only. Revisit when a larger or translation-tuned
/// model is on the device — and re-run this measurement rather than assuming
/// the newer model is better, because the failure mode here is confident and
/// silent.
const String kTranslationMeasuredAt = 'qwen3-0.6b-q4 / SM-X216B / 2026-09';

/// Where the remembered choice lives.
const String _kSpeechLocalePref = 'ai.speech_locale';

/// The languages a pharma field force in India actually works in.
///
/// Used for ordering only — never for filtering. Whatever the device reports is
/// offered; these simply come first, because a rep in Coimbatore should not
/// scroll past forty locales to find Tamil.
const List<String> kPreferredLocaleOrder = [
  'en_IN', 'ta_IN', 'hi_IN', 'te_IN', 'kn_IN', 'ml_IN', 'mr_IN', 'bn_IN', 'gu_IN', 'en_US',
];

/// A language the device can transcribe.
class SpeechLocale {
  const SpeechLocale({required this.id, required this.label});

  final String id;
  final String label;

  /// English is the only language the extraction step reads directly. Anything
  /// else needs translating before the structured fields can be filled, which
  /// is a separate decision the caller makes.
  bool get isEnglish => id.toLowerCase().startsWith('en');
}

/// What this device can actually hear, best-known first.
///
/// Returns empty when speech recognition is unavailable at all — a device with
/// no recogniser, or permission refused. Callers treat that as "record audio
/// only", not as an error.
Future<List<SpeechLocale>> availableSpeechLocales(stt.SpeechToText speech) async {
  final List<stt.LocaleName> reported;
  try {
    reported = await speech.locales();
  } catch (_) {
    return const [];
  }

  final locales = reported
      .map((locale) => SpeechLocale(id: locale.localeId, label: locale.name))
      .toList();

  locales.sort((a, b) {
    final rankA = _rank(a.id);
    final rankB = _rank(b.id);
    if (rankA != rankB) return rankA.compareTo(rankB);
    return a.label.compareTo(b.label);
  });
  return locales;
}

/// Preferred locales first, everything else alphabetically after.
int _rank(String id) {
  final index = kPreferredLocaleOrder.indexWhere(
    (preferred) => preferred.toLowerCase() == id.toLowerCase(),
  );
  return index < 0 ? kPreferredLocaleOrder.length : index;
}

/// The language to start with.
///
/// The last choice, if the device still reports it — a rep who works in Tamil
/// works in Tamil tomorrow too, and asking every time is a tax on the commonest
/// path. Falls back to the first available locale rather than a hardcoded
/// `en_IN`, so a device without English still gets something that works.
Future<SpeechLocale?> preferredSpeechLocale(List<SpeechLocale> available) async {
  if (available.isEmpty) return null;

  try {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_kSpeechLocalePref);
    if (saved != null) {
      for (final locale in available) {
        if (locale.id == saved) return locale;
      }
    }
  } catch (_) {
    // A preferences read that fails is not a reason to refuse to record.
  }
  return available.first;
}

/// Remember what was chosen.
Future<void> rememberSpeechLocale(String localeId) async {
  try {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kSpeechLocalePref, localeId);
  } catch (_) {
    // Best effort. Losing the preference costs one extra tap next time.
  }
}
