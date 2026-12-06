/// The agent's conversation, kept on the device.
///
/// Every answer was already being written to `agent_runs` and nothing ever read
/// it back — the screen showed one question at a time and forgot it the moment
/// the next one was asked. The store was there; the conversation was not.
///
/// Three things this has to get right, and only the first is obvious:
///
///  * **Show it.** A rep asks a follow-up in the same breath as the question.
///  * **Forget it.** These turns contain doctor names, visit counts and expense
///    totals — the same data the rest of the app protects. Keeping them forever
///    on a phone that gets lost is a liability, so they expire.
///  * **Let it be deleted now.** A rep who has just asked something they would
///    rather not leave lying around should not have to wait out the retention
///    window.
library;

import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/db/app_database.dart';
import 'agent_models.dart';
import 'tools/agent_tool.dart';

/// How long a conversation stays on the device.
///
/// Thirty days is long enough that "what did the agent tell me last month about
/// Dr Rao" still works, and short enough that a lost handset is not a standing
/// export of a rep's territory. It is deliberately a single named constant: this
/// is a data-retention decision, not a UI preference, and it should be changed
/// in one place after a conversation about it rather than tuned per screen.
const Duration kChatRetention = Duration(days: 30);

/// One exchange: what was asked, and what came back.
class ChatTurn {
  const ChatTurn({
    required this.id,
    required this.question,
    required this.answer,
    required this.provenance,
    required this.askedAt,
    this.rows = const [],
    this.sources = const [],
    this.stoppedEarly = false,
    this.freshness = DataFreshness.cached,
  });

  final String id;
  final String question;
  final String answer;
  final AgentProvenance provenance;
  final DateTime askedAt;

  /// Rows the tool returned, restored from storage.
  ///
  /// These are the answer, not decoration: "9 of 42 doctors" is a summary of
  /// the nine names below it, and a rep scrolls back for the names.
  final List<ToolRow> rows;
  final List<AgentSource> sources;

  /// The answer stopped at the time ceiling rather than finishing.
  ///
  /// Persisted, not just shown live: a rep scrolling back to a truncated
  /// answer would otherwise read the last clause as the conclusion, and a
  /// stored answer gives no other clue that it was cut off.
  final bool stoppedEarly;

  /// Not persisted: a stored turn is a record of what was said, and re-reading
  /// it tomorrow does not make yesterday's live figure live again. Defaults to
  /// cached, which is what a row on disk is.
  final DataFreshness freshness;
}

/// Reads and prunes the stored conversation.
class AgentChatHistory {
  const AgentChatHistory(this._database);

  final AppDatabase _database;

  /// The conversation, oldest first, so a list view reads top to bottom.
  ///
  /// [limit] applies to the *newest* turns and the result is then reversed —
  /// asking SQLite for the oldest 50 of a long history would show a rep the
  /// start of last month rather than this morning.
  Future<List<ChatTurn>> load({
    required String tenantId,
    required String userId,
    int limit = 100,
  }) async {
    final rows = await _database.db.query(
      'agent_runs',
      where: 'tenant_id = ? AND user_id = ?',
      whereArgs: [tenantId, userId],
      orderBy: 'created_at DESC',
      limit: limit,
    );
    return rows.reversed.map(_toTurn).toList();
  }

  /// Drop anything past the retention window.
  ///
  /// Returns how many turns went, so a caller can say so rather than having
  /// history quietly shrink between one visit and the next.
  Future<int> purgeExpired({DateTime? now}) async {
    final cutoff = (now ?? DateTime.now()).subtract(kChatRetention);
    return _database.db.delete(
      'agent_runs',
      where: 'created_at < ?',
      whereArgs: [cutoff.millisecondsSinceEpoch],
    );
  }

  /// Forget one exchange.
  Future<void> deleteTurn(String id) =>
      _database.db.delete('agent_runs', where: 'id = ?', whereArgs: [id]);

  /// Forget this rep's whole conversation.
  ///
  /// Scoped to the tenant and user rather than truncating the table: a shared
  /// handset is normal in the field, and one rep clearing their history must
  /// not clear the other's.
  Future<int> clear({required String tenantId, required String userId}) =>
      _database.db.delete(
        'agent_runs',
        where: 'tenant_id = ? AND user_id = ?',
        whereArgs: [tenantId, userId],
      );

  /// How many turns are stored, for a screen that wants to say so.
  Future<int> count({required String tenantId, required String userId}) async {
    final rows = await _database.db.rawQuery(
      'SELECT COUNT(*) AS n FROM agent_runs WHERE tenant_id = ? AND user_id = ?',
      [tenantId, userId],
    );
    return (rows.first['n'] as int?) ?? 0;
  }

  /// [_toTurn], exposed for test.
  ///
  /// `sqflite_common_ffi` is deliberately absent from this project, so there is
  /// no database to drive the decoding through — and the decoding is where the
  /// faults live anyway: a column that did not exist before v11, and JSON
  /// written by a build that is not this one.
  @visibleForTesting
  static ChatTurn debugToTurn(Map<String, Object?> row) => _toTurn(row);

  /// Read a stored row, tolerating anything an older build wrote.
  ///
  /// Nothing here throws. A history screen that crashes on one malformed row
  /// loses the whole conversation, which is a far worse outcome than one turn
  /// rendering without its rows.
  static ChatTurn _toTurn(Map<String, Object?> row) {
    return ChatTurn(
      id: row['id']?.toString() ?? '',
      question: row['prompt']?.toString() ?? '',
      answer: row['response']?.toString() ?? '',
      provenance: _provenanceOf(row['provenance']?.toString()),
      askedAt: DateTime.fromMillisecondsSinceEpoch(
        (row['created_at'] as int?) ?? 0,
      ),
      rows: _decodeList(row['rows'], ToolRow.fromJson),
      sources: _decodeList(row['sources'], _sourceFromJson),
      stoppedEarly: (row['stopped_early'] as int?) == 1,
    );
  }

  /// `deterministic` unless the row says otherwise.
  ///
  /// The safer default: labelling a stored answer as model-generated when it
  /// was not invites a rep to distrust a fact that came from their own
  /// database, and the opposite mistake invites them to trust a guess.
  static AgentProvenance _provenanceOf(String? name) =>
      name == AgentProvenance.localAi.name
          ? AgentProvenance.localAi
          : AgentProvenance.deterministic;

  static List<T> _decodeList<T>(Object? raw, T Function(Map<String, dynamic>) parse) {
    if (raw is! String || raw.isEmpty) return const [];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      return decoded
          .whereType<Map>()
          .map((item) => parse(Map<String, dynamic>.from(item)))
          .toList();
    } catch (_) {
      return const [];
    }
  }

  static AgentSource _sourceFromJson(Map<String, dynamic> json) => AgentSource(
        module: json['module']?.toString() ?? 'unknown',
        label: json['label']?.toString() ?? '',
        updatedAt: DateTime.tryParse(json['updatedAt']?.toString() ?? '')?.toLocal(),
      );
}

final agentChatHistoryProvider = FutureProvider<AgentChatHistory>((ref) async {
  final database = await ref.watch(appDatabaseProvider.future);
  return AgentChatHistory(database);
});
