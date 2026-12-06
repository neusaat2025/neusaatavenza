import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';
import 'avi_model.dart';

class AviPreferences {
  const AviPreferences(
      {this.appearance = AviAppearance.classic,
      this.hidden = false,
      this.reducedMotion = false,
      this.voice});
  final AviAppearance appearance;
  final bool hidden;
  final bool reducedMotion;
  final Map<String, String>? voice;

  AviPreferences copyWith(
          {AviAppearance? appearance,
          bool? hidden,
          bool? reducedMotion,
          Map<String, String>? voice,
          bool resetVoice = false}) =>
      AviPreferences(
          appearance: appearance ?? this.appearance,
          hidden: hidden ?? this.hidden,
          reducedMotion: reducedMotion ?? this.reducedMotion,
          voice: resetVoice ? null : voice ?? this.voice);
}

/// One key per tenant/user; the standalone preview uses its own isolated scope.
class AviPreferencesStore {
  AviPreferencesStore({required String tenantId, required String userId})
      : key =
            'avi.preferences.v1.${Uri.encodeComponent(tenantId)}.${Uri.encodeComponent(userId)}';
  final String key;

  /// Persist before playing; bounded, scoped IDs contain no client details.
  Future<bool> claimEvent(String eventId) async {
    final prefs = await SharedPreferences.getInstance();
    final events = prefs.getStringList('$key.seen') ?? <String>[];
    if (events.contains(eventId)) return false;
    events.add(eventId);
    final saved = await prefs.setStringList('$key.seen',
        events.length > 100 ? events.sublist(events.length - 100) : events);
    return saved; // A failed write must not cause celebrations on every refresh.
  }

  Future<AviPreferences> load() async {
    try {
      final raw = (await SharedPreferences.getInstance()).getString(key);
      if (raw == null) return const AviPreferences();
      final data = jsonDecode(raw) as Map<String, dynamic>;
      final voice = data['voice'];
      return AviPreferences(
        appearance: AviAppearance.values
                .where((v) => v.name == data['appearance'])
                .firstOrNull ??
            AviAppearance.classic,
        hidden: data['hidden'] == true,
        reducedMotion: data['reducedMotion'] == true,
        voice:
            voice is Map && voice['name'] is String && voice['locale'] is String
                ? {
                    'name': voice['name'] as String,
                    'locale': voice['locale'] as String
                  }
                : null,
      );
    } catch (_) {
      return const AviPreferences();
    }
  }

  Future<void> save(AviPreferences value) async {
    final saved = await (await SharedPreferences.getInstance()).setString(
        key,
        jsonEncode({
          'appearance': value.appearance.name,
          'hidden': value.hidden,
          'reducedMotion': value.reducedMotion,
          'voice': value.voice,
        }));
    if (!saved) throw StateError('Companion preferences could not be saved');
  }
}
