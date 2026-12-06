import 'package:flutter/foundation.dart';

/// What kind of explanation is being asked for.
///
/// One value per integration point. The kind selects the prompt and nothing
/// else — there is no routing, branching or tool selection here, because a tap
/// on "Explain this performance" already *is* the intent, with its data in hand.
enum ExplainKind { leaderboard, prediction, insights }

/// Facts handed to the model, and where they came from.
///
/// **The rule this type exists to enforce:** every value in [facts] must have
/// come from a response the server already returned to *this* user. The model
/// is never given a raw database or cache read, and authorization happens at the
/// endpoint long before an [ExplainRequest] exists. The model cannot widen
/// access because it never sees anything the user could not already see on the
/// screen it was invoked from.
@immutable
class ExplainRequest {
  const ExplainRequest({
    required this.kind,
    required this.facts,
    required this.basis,
    this.asOf,
    this.question,
  });

  final ExplainKind kind;

  /// The numbers, already computed by the backend. Ordered, because order is
  /// how the prompt reads and small models follow leading context most closely.
  final Map<String, Object?> facts;

  /// Human-readable provenance — "August 2026 territory analytics".
  ///
  /// Supplied by the caller rather than asked of the model. A model reporting
  /// its own sources is a model that can invent them; the app already knows
  /// which endpoint and period produced these numbers.
  final String basis;

  /// When the underlying data was fetched or synced.
  ///
  /// Rendered as "based on data from N minutes ago" rather than letting the
  /// wording imply the answer is live. `sync_state.last_synced_at` already
  /// records this per module.
  final DateTime? asOf;

  /// Optional free-text follow-up. Null for the plain "explain this" action.
  final String? question;

  /// The facts as compact prompt lines.
  ///
  /// Deliberately `key: value` rather than JSON: braces and quotes cost tokens
  /// and a small model reads plain lines at least as well. Null values are
  /// dropped — an absent number must never reach the model as "null", which it
  /// will happily narrate as though it meant zero.
  String factsBlock({int maxLines = 24}) {
    final lines = <String>[];
    for (final entry in facts.entries) {
      if (entry.value == null) continue;
      final value = entry.value;
      final text = value is double && value == value.roundToDouble()
          ? value.toStringAsFixed(0)
          : '$value';
      if (text.trim().isEmpty) continue;
      lines.add('${_label(entry.key)}: $text');
      if (lines.length >= maxLines) break;
    }
    return lines.join('\n');
  }

  /// `achievementPercent` → `Achievement percent`.
  static String _label(String key) {
    final spaced = key
        .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m[1]} ${m[2]}')
        .replaceAll('_', ' ')
        .trim();
    if (spaced.isEmpty) return key;
    return spaced[0].toUpperCase() + spaced.substring(1).toLowerCase();
  }
}

/// What the UI renders.
///
/// Only [answer] comes from the model. [facts], [basis] and [asOf] are the
/// application's own — echoed back so the sheet can show what the explanation
/// was computed from, without asking the model to describe its inputs.
///
/// There is deliberately no `confidence` field. A 1.7B model's self-reported
/// confidence is not calibrated, and showing one would give a number more
/// authority than it has earned.
@immutable
class ExplainResult {
  const ExplainResult({
    required this.answer,
    required this.facts,
    required this.basis,
    this.asOf,
  });

  final String answer;
  final Map<String, Object?> facts;
  final String basis;
  final DateTime? asOf;

  /// "2 minutes ago" — for the freshness line under the answer.
  String? freshnessLabel({DateTime? now}) {
    final at = asOf;
    if (at == null) return null;
    final elapsed = (now ?? DateTime.now()).difference(at);
    if (elapsed.isNegative) return 'just now';
    if (elapsed.inSeconds < 60) return 'just now';
    if (elapsed.inMinutes < 60) {
      return '${elapsed.inMinutes} minute${elapsed.inMinutes == 1 ? '' : 's'} ago';
    }
    if (elapsed.inHours < 24) {
      return '${elapsed.inHours} hour${elapsed.inHours == 1 ? '' : 's'} ago';
    }
    return '${elapsed.inDays} day${elapsed.inDays == 1 ? '' : 's'} ago';
  }
}
