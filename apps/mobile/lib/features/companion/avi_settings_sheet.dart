import 'package:flutter/material.dart';
import 'avi_model.dart';
import 'avi_preferences.dart';
import 'avi_speech.dart';

class AviSettingsSheet extends StatefulWidget {
  const AviSettingsSheet(
      {super.key,
      required this.preferences,
      required this.onChanged,
      required this.speech});
  final AviPreferences preferences;
  final Future<void> Function(AviPreferences) onChanged;
  final AviSpeech speech;
  @override
  State<AviSettingsSheet> createState() => _AviSettingsSheetState();
}

class _AviSettingsSheetState extends State<AviSettingsSheet> {
  late AviPreferences _value = widget.preferences;
  List<Map<String, String>>? _voices;
  bool _loading = false, _saving = false;
  String? _error;
  Future<void> _save(AviPreferences value) async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.onChanged(value);
      if (mounted) setState(() => _value = value);
    } catch (_) {
      if (mounted) {
        setState(() => _error = 'Could not save settings. Please try again.');
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => SafeArea(
          child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(children: [
                Expanded(
                    child: Text('Make Avi yours',
                        style: Theme.of(context).textTheme.titleLarge)),
                IconButton(
                    tooltip: 'Close settings',
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close))
              ]),
              const Text(
                  'Choose your companion. Your work and permissions stay the same.'),
              const SizedBox(height: 16),
              Wrap(spacing: 8, children: [
                for (final look in AviAppearance.values)
                  ChoiceChip(
                    label: Text(switch (look) {
                      AviAppearance.classic => 'Classic',
                      AviAppearance.swept => 'Swept',
                      AviAppearance.curls => 'Curls'
                    }),
                    selected: _value.appearance == look,
                    onSelected: _saving
                        ? null
                        : (_) => _save(_value.copyWith(appearance: look)),
                  )
              ]),
              SwitchListTile.adaptive(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Reduced motion'),
                  subtitle: const Text(
                      'Use a still character. Device accessibility settings are also respected.'),
                  value: _value.reducedMotion,
                  onChanged: _saving
                      ? null
                      : (v) => _save(_value.copyWith(reducedMotion: v))),
              SwitchListTile.adaptive(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('Hide companion'),
                  subtitle: const Text(
                      'Keep a compact greeting. Restore Avi from its settings button.'),
                  value: _value.hidden,
                  onChanged: _saving
                      ? null
                      : (v) => _save(_value.copyWith(hidden: v))),
              const Divider(),
              const Text(
                  'Voice only plays when you tap the speaker. No microphone access. Offline speech depends on installed voice data.'),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                  onPressed: _loading
                      ? null
                      : () async {
                          setState(() => _loading = true);
                          final voices = await widget.speech.englishVoices();
                          if (mounted) {
                            setState(() {
                              _voices = voices;
                              _loading = false;
                            });
                          }
                        },
                  icon: const Icon(Icons.record_voice_over_outlined),
                  label: Text(
                      _loading ? 'Finding voices…' : 'Choose English voice')),
              if (_voices != null) ...[
                ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Automatic English voice'),
                    trailing: _value.voice == null
                        ? const Icon(Icons.check_circle_outline)
                        : null,
                    onTap: _saving
                        ? null
                        : () => _save(_value.copyWith(resetVoice: true))),
                if (_voices!.isEmpty)
                  const Text(
                      'No English voices found. Install an English voice in device settings; your brief always remains readable.'),
                for (final voice in _voices!)
                  ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text('${voice['name']} (${voice['locale']})'),
                      trailing: _value.voice?['name'] == voice['name'] &&
                              _value.voice?['locale'] == voice['locale']
                          ? const Icon(Icons.check_circle_outline)
                          : null,
                      onTap: _saving
                          ? null
                          : () => _save(_value.copyWith(voice: voice))),
              ],
              if (_error != null)
                Text(_error!,
                    style:
                        TextStyle(color: Theme.of(context).colorScheme.error)),
            ]),
      ));
}
