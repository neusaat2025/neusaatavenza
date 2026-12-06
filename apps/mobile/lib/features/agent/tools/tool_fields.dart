/// Reading a cached payload without trusting its shape.
///
/// `entity_cache` stores whatever the API returned, as JSON. Field names differ
/// between modules and have changed across API versions — visits alone have used
/// `scheduledAt`, `date`, `completedAt` and `visitDate` for the same instant.
///
/// So every read tries several spellings and falls back rather than throwing. A
/// tool that crashes on one unexpected row is worse than one that shows the row
/// with a blank subtitle: the first loses the whole answer, the second loses a
/// line of detail.
///
/// Shared by every tool so there is one implementation of "what counts as a
/// date" rather than one per file that can drift apart.
library;

import 'agent_tool.dart';

/// A string field, trying the spellings different endpoints use.
String? toolString(Map<String, dynamic> row, List<String> keys) {
  for (final key in keys) {
    final value = row[key];
    if (value is String && value.trim().isNotEmpty) return value.trim();
  }
  return null;
}

/// An integer field, accepting a number or a numeric string.
int? toolInt(Map<String, dynamic> row, List<String> keys) {
  for (final key in keys) {
    final value = row[key];
    if (value is num) return value.toInt();
    if (value is String) {
      final parsed = num.tryParse(value);
      if (parsed != null) return parsed.toInt();
    }
  }
  return null;
}

/// A date field, accepting an ISO string or epoch milliseconds.
DateTime? toolDate(Map<String, dynamic> row, List<String> keys) {
  for (final key in keys) {
    final value = row[key];
    if (value is String) {
      final parsed = DateTime.tryParse(value);
      // Local, because every comparison in the tool layer is against a local
      // "today" — a UTC instant would put a late evening call on tomorrow.
      if (parsed != null) return parsed.toLocal();
    }
    if (value is int) return DateTime.fromMillisecondsSinceEpoch(value);
  }
  return null;
}

/// Midnight local, so a comparison is against the day rather than the instant.
DateTime toolStartOfDay(DateTime d) => DateTime(d.year, d.month, d.day);

/// `dd/MM` — enough to place a row without spending a line on the year.
String toolDayLabel(DateTime d) =>
    '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}';

/// How many rows a tool returns before saying there are more.
///
/// Twelve fits a phone screen without scrolling past the point a rep reads. The
/// count in a summary is always the true total, so this shortens the list and
/// never the answer.
const int toolRowCap = 12;

/// The wording for a tool that found nothing, told honestly.
///
/// Two situations look identical in the code and are opposite to a rep standing
/// in a car park: the records really are empty, or nothing could be read. Every
/// tool routes its empty case through here so the distinction is made the same
/// way each time rather than reinvented — and so 'you have no doctors' can never
/// be said on the strength of a dropped connection.
///
/// [subject] completes the sentence, e.g. 'sample stock', 'doctors'.
ToolResult emptyFor(
  DataFreshness freshness, {
  required String subject,
  required String cachedMessage,
}) =>
    freshness == DataFreshness.unavailable
        ? ToolResult.empty(
            'I could not reach the server for $subject just now, and there is nothing cached on this device — so I cannot tell you either way.',
            freshness: freshness,
          )
        : ToolResult.empty(cachedMessage, freshness: freshness);

/// A date as the API wants it: `YYYY-MM-DD`, local, no time and no zone.
///
/// Not `toIso8601String()`. That carries a time, and a UTC one at that — a rep
/// in IST asking at 09:00 would have their day resolved as the previous one for
/// five and a half hours of every morning.
String toolIsoDay(DateTime when) => '${when.year.toString().padLeft(4, '0')}-'
    '${when.month.toString().padLeft(2, '0')}-'
    '${when.day.toString().padLeft(2, '0')}';
