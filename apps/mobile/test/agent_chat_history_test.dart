// Reading the stored conversation back.
//
// No database here — `sqflite_common_ffi` is deliberately absent from this
// project (its build hook downloads native libraries per target and breaks the
// Android build offline), so what is exercised is the decoding, which is where
// the failures actually live: rows written by an older build, a column that did
// not exist until v11, and JSON that is not what this code expects.
//
// The rule the decoder follows is that nothing throws. A history screen that
// crashes on one malformed turn loses the entire conversation, which is far
// worse than one turn rendering without its rows.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/agent_chat_history.dart';
import 'package:pharmarep_mobile/features/agent/agent_models.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';

/// A stored row, as SQLite hands it back.
Map<String, Object?> stored({
  String id = 'r1',
  String prompt = 'how many visits today',
  String response = '3 visits recorded today.',
  String provenance = 'deterministic',
  String? rows,
  String sources = '[]',
  int createdAt = 1756300000000,
}) =>
    {
      'id': id,
      'tenant_id': 't1',
      'user_id': 'u1',
      'role': 'mr',
      'prompt': prompt,
      'response': response,
      'model_id': null,
      'provenance': provenance,
      'sources': sources,
      if (rows != null) 'rows': rows,
      'created_at': createdAt,
    };

ChatTurn decode(Map<String, Object?> row) =>
    AgentChatHistory.debugToTurn(row);

void main() {
  group('a stored turn', () {
    test('reads back the question and the answer', () {
      final turn = decode(stored());

      expect(turn.question, 'how many visits today');
      expect(turn.answer, '3 visits recorded today.');
    });

    test('comes back as cached however it was fetched', () {
      // Freshness is deliberately not persisted. A figure that was live when it
      // was fetched is a stored row by the time anyone scrolls back to it, and
      // re-labelling it 'Live from the server' the next morning would be
      // precisely the false confidence this label exists to prevent. Cached is
      // what a row on disk is, and the turn carries its own timestamp for the
      // rest.
      final turn = decode(stored(
        rows: jsonEncode([
          {'title': 'Dr Anand Rao'},
        ]),
      ));

      expect(turn.freshness, DataFreshness.cached);
    });

    test('restores the rows behind a tool answer', () {
      // The reason rows are persisted at all. "9 of 42 doctors" is a summary of
      // nine names, and a rep scrolls back for the names.
      final turn = decode(stored(
        rows: jsonEncode([
          {'title': 'Dr Anand Rao', 'subtitle': 'Chennai South', 'trailing': '12d', 'id': 'd1'},
        ]),
      ));

      expect(turn.rows.single.title, 'Dr Anand Rao');
      expect(turn.rows.single.trailing, '12d');
      expect(turn.rows.single.id, 'd1');
    });

    test('reads a turn written before the rows column existed', () {
      // Every turn stored before v11. The column is absent, not empty, and
      // treating that as a fault would blank a rep's whole history on upgrade.
      final turn = decode(stored());

      expect(turn.rows, isEmpty);
      expect(turn.answer, isNotEmpty);
    });

    test('survives rows that are not the JSON this build expects', () {
      for (final malformed in ['not json', '{}', '[1,2,3]', '', 'null']) {
        expect(decode(stored(rows: malformed)).rows, isEmpty, reason: malformed);
      }
    });

    test('survives a row missing every optional field', () {
      final turn = decode(stored(rows: jsonEncode([<String, dynamic>{}])));

      expect(turn.rows.single.title, isEmpty);
      expect(turn.rows.single.subtitle, isNull);
    });

    test('restores sources with a local timestamp', () {
      // Project rule: a parsed timestamp is converted, because every comparison
      // and every label in the app is against local time.
      final turn = decode(stored(
        sources: jsonEncode([
          {'module': 'visits', 'label': 'Visits', 'updatedAt': '2026-08-20T09:00:00.000Z'},
        ]),
      ));

      expect(turn.sources.single.module, 'visits');
      expect(turn.sources.single.updatedAt?.isUtc, isFalse);
    });

    test('keeps a source that has no timestamp', () {
      final turn = decode(stored(
        sources: jsonEncode([
          {'module': 'tools', 'label': 'coverage_gaps'},
        ]),
      ));

      expect(turn.sources.single.updatedAt, isNull);
      expect(turn.sources.single.label, 'coverage_gaps');
    });
  });

  group('provenance', () {
    test('is preserved for a generated answer', () {
      expect(decode(stored(provenance: 'localAi')).provenance, AgentProvenance.localAi);
    });

    test('defaults to deterministic for anything unrecognised', () {
      // The safer direction. Labelling a stored answer as model-generated when
      // it came from the device's own database invites a rep to distrust a
      // fact; the opposite invites them to trust a guess.
      for (final value in ['', 'unknown', 'LOCALAI']) {
        expect(decode(stored(provenance: value)).provenance,
            AgentProvenance.deterministic, reason: value);
      }
    });
  });

  group('retention', () {
    test('is a single named constant, not a number in a screen', () {
      // A data-retention decision, changed deliberately in one place. These
      // turns hold doctor names, visit counts and expense totals.
      expect(kChatRetention, const Duration(days: 30));
    });

    test('is long enough to be useful and short enough to matter', () {
      expect(kChatRetention.inDays, greaterThanOrEqualTo(7));
      expect(kChatRetention.inDays, lessThanOrEqualTo(90));
    });
  });
}
