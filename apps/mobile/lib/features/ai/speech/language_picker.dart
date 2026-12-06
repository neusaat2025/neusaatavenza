/// Choosing the language before recording.
///
/// A control rather than a setting buried elsewhere: a rep switches between
/// English with one doctor and Tamil with the next, sometimes within the hour.
/// The choice is remembered, so the common case costs nothing, and it is
/// visible on the screen where it matters so the uncommon case costs one tap.
library;

import 'package:flutter/material.dart';
import 'package:speech_to_text/speech_to_text.dart' as stt;

import '../../../core/theme/tokens.dart';
import 'speech_locales.dart';

/// Loads the device's languages and shows the current choice.
///
/// Renders nothing at all when the device reports no locales — a handset with
/// no recogniser still records audio, and a disabled dropdown offering nothing
/// only raises a question the screen cannot answer.
class LanguagePicker extends StatefulWidget {
  const LanguagePicker({
    required this.speech,
    required this.selected,
    required this.onChanged,
    this.enabled = true,
    super.key,
  });

  final stt.SpeechToText speech;
  final String selected;
  final ValueChanged<SpeechLocale> onChanged;

  /// False while recording: changing language mid-sentence would restart
  /// recognition and lose what has been said so far.
  final bool enabled;

  @override
  State<LanguagePicker> createState() => _LanguagePickerState();
}

class _LanguagePickerState extends State<LanguagePicker> {
  List<SpeechLocale> _locales = const [];
  bool _loaded = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final locales = await availableSpeechLocales(widget.speech);
    if (!mounted) return;
    setState(() {
      _locales = locales;
      _loaded = true;
    });

    // Tell the parent what was actually resolved, so it stops using its
    // placeholder default. A device without en_IN would otherwise transcribe
    // against a locale it does not have.
    final preferred = await preferredSpeechLocale(locales);
    if (preferred != null && mounted && preferred.id != widget.selected) {
      widget.onChanged(preferred);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_loaded || _locales.isEmpty) return const SizedBox.shrink();

    final scheme = Theme.of(context).colorScheme;
    final current = _locales.firstWhere(
      (locale) => locale.id == widget.selected,
      orElse: () => _locales.first,
    );

    return Row(
      children: [
        Icon(Icons.translate, size: 18, color: scheme.onSurfaceVariant),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          child: DropdownButtonHideUnderline(
            child: DropdownButton<String>(
              value: current.id,
              isDense: true,
              isExpanded: true,
              onChanged: widget.enabled
                  ? (id) async {
                      if (id == null) return;
                      final chosen = _locales.firstWhere((locale) => locale.id == id);
                      await rememberSpeechLocale(chosen.id);
                      widget.onChanged(chosen);
                    }
                  : null,
              items: [
                for (final locale in _locales)
                  DropdownMenuItem(
                    value: locale.id,
                    child: Text(locale.label, style: AppTextStyles.bodySm),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// The line shown under a transcript that was not spoken in English.
///
/// Extraction reads English. A Tamil transcript is kept exactly as spoken and
/// labelled, rather than quietly handed to a model that will read it as noise —
/// the rep still has their own words, which is the part that matters.
class NonEnglishNotice extends StatelessWidget {
  const NonEnglishNotice({required this.localeLabel, super.key});

  final String localeLabel;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.sm),
      child: Text(
        'Recorded in $localeLabel. Your words are kept exactly as spoken; '
        'automatic field extraction currently reads English only.',
        style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
      ),
    );
  }
}
