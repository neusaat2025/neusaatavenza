import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart';

import 'app_database.dart';

class CachedEntityPage {
  const CachedEntityPage({required this.items, this.lastUpdated});
  final List<Map<String, dynamic>> items;
  final DateTime? lastUpdated;
}

/// A single cross-module search result, tagged with the module it came from so
/// results can be grouped and routed.
class CachedEntityHit {
  const CachedEntityHit({
    required this.module,
    required this.entityType,
    required this.payload,
  });

  final String module;
  final String entityType;
  final Map<String, dynamic> payload;

  /// Best available human label for the row.
  String get label =>
      (payload['name'] ?? payload['title'] ?? payload['code'] ?? payload['id'] ?? '')
          .toString();

  /// Secondary line — whatever context the record happens to carry.
  String get detail => [
        payload['specialty'],
        payload['city'],
        payload['status'],
      ].where((v) => v != null && v.toString().isNotEmpty).join(' · ');

  String? get id => payload['id']?.toString();
}

class EntityCache {
  const EntityCache(this.database);
  final AppDatabase database;

  Future<void> replaceModule({
    required String tenantId,
    required String module,
    required String entityType,
    required List<Map<String, dynamic>> items,
  }) async {
    final now = DateTime.now().millisecondsSinceEpoch;
    await database.db.transaction((txn) async {
      await txn.delete('entity_cache', where: 'tenant_id = ? AND module = ? AND entity_type = ?', whereArgs: [tenantId, module, entityType]);
      final batch = txn.batch();
      for (var index = 0; index < items.length; index++) {
        final item = items[index];
        final id = item['id']?.toString() ?? 'row-$index';
        batch.insert('entity_cache', {
          'tenant_id': tenantId,
          'module': module,
          'entity_type': entityType,
          'entity_id': id,
          'search_text': _searchText(item),
          'payload': jsonEncode(item),
          'server_version': item['updatedAt']?.toString(),
          'deleted': 0,
          'updated_at': now,
        });
      }
      await batch.commit(noResult: true);
      await txn.insert(
        'sync_state',
        {'tenant_id': tenantId, 'module': module, 'last_synced_at': now},
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    });
  }

  /// Everything cached for one module, optionally narrowed by [query].
  ///
  /// [limit] is unbounded by default because both callers paint the full
  /// offline list before the server responds, and silently truncating that
  /// would lose rows a rep can see today.
  Future<CachedEntityPage> readModule({
    required String tenantId,
    required String module,
    String query = '',
    int? limit,
  }) async {
    final rows = await _search(
      tenantId: tenantId,
      module: module,
      query: query,
      limit: limit,
    );
    final state = await database.db.query('sync_state', where: 'tenant_id = ? AND module = ?', whereArgs: [tenantId, module], limit: 1);
    return CachedEntityPage(
      items: rows.map((row) => Map<String, dynamic>.from(jsonDecode(row['payload'] as String) as Map)).toList(),
      lastUpdated: state.isEmpty || state.first['last_synced_at'] == null
          ? null
          : DateTime.fromMillisecondsSinceEpoch(state.first['last_synced_at'] as int),
    );
  }

  /// Cross-module search over everything cached for a tenant.
  ///
  /// Same shape as [readModule] minus the module filter, so the top-bar search
  /// can find a doctor or chemist by name rather than only matching navigation
  /// labels. Runs against the local cache, so it works offline — which is the
  /// point on a field-sales device.
  Future<List<CachedEntityHit>> searchAll({
    required String tenantId,
    required String query,
    int limit = 40,
  }) async {
    if (query.trim().isEmpty) return const [];
    final rows = await _search(tenantId: tenantId, query: query, limit: limit);
    return rows
        .map((row) => CachedEntityHit(
              module: row['module'] as String,
              entityType: row['entity_type'] as String,
              payload: Map<String, dynamic>.from(jsonDecode(row['payload'] as String) as Map),
            ))
        .toList();
  }

  /// One query path for both readers.
  ///
  /// Uses the FTS5 index when there is a search term, and the plain covering
  /// index when there is not. Falls back to the original `LIKE` scan if the
  /// index is not present — see [AppDatabase.createEntityCacheFts].
  Future<List<Map<String, Object?>>> _search({
    required String tenantId,
    String? module,
    String query = '',
    int? limit,
  }) async {
    final needle = query.trim().toLowerCase();
    final terms = searchTerms(needle);
    // Typed something, but nothing indexable came out of it — "?!", an emoji.
    // Returning everything here would put the whole cache behind a stray
    // keystroke; the rep asked for a filter, so an empty result is the honest
    // answer. An empty query is different, and still means "no filter".
    if (needle.isNotEmpty && terms.isEmpty) return const [];
    final match = terms.isEmpty ? null : ftsMatchQuery(needle);

    if (match != null && _ftsAvailable) {
      try {
        // The FTS table is not aliased: `MATCH` only accepts the table's own
        // name on its left, so `... entity_cache_fts f WHERE f MATCH ?` fails
        // to prepare with "no such column: f".
        return await database.db.rawQuery(
          'SELECT e.module, e.entity_type, e.payload FROM entity_cache_fts '
          'JOIN entity_cache e ON e.rowid = entity_cache_fts.rowid '
          'WHERE entity_cache_fts MATCH ? AND e.tenant_id = ? AND e.deleted = 0 '
          '${module == null ? '' : 'AND e.module = ? '}'
          'ORDER BY e.updated_at DESC'
          '${limit == null ? '' : ' LIMIT $limit'}',
          [match, tenantId, if (module != null) module],
        );
      } on DatabaseException {
        // No FTS5 in this device's SQLite. Only worth deciding once — a
        // per-keystroke retry would cost more than the scan it avoids.
        _ftsAvailable = false;
      }
    }

    final where = StringBuffer('tenant_id = ? AND deleted = 0');
    final args = <Object?>[tenantId];
    if (module != null) {
      where.write(' AND module = ?');
      args.add(module);
    }
    // One LIKE per term, ANDed, so the fallback answers multi-word queries the
    // same way the index does. A single `LIKE '%anita sharma%'` would only
    // match if those words happened to be adjacent in that order in the
    // concatenated search text.
    for (final term in terms) {
      where.write(' AND search_text LIKE ?');
      args.add('%$term%');
    }
    return database.db.query(
      'entity_cache',
      columns: const ['module', 'entity_type', 'payload'],
      where: where.toString(),
      whereArgs: args,
      orderBy: 'updated_at DESC',
      limit: limit,
    );
  }

  /// Decided once per process, the first time FTS is found to be unusable.
  static bool _ftsAvailable = true;

  @visibleForTesting
  static void resetFtsAvailability() => _ftsAvailable = true;

  /// False once a query has fallen back. The fallback is correct but slow, so
  /// it is the kind of regression that hides: without this, SQL that fails to
  /// prepare would silently cost every rep a full scan per keystroke and no
  /// test would notice.
  @visibleForTesting
  static bool get ftsAvailable => _ftsAvailable;

  /// Turn what a rep typed into an FTS5 MATCH expression.
  ///
  /// Terms are quoted, so `-`, `*`, `:`, `"` and the boolean keywords are read
  /// as text rather than as query syntax — an unquoted apostrophe or a name
  /// containing `AND` would otherwise throw. Every term gets a `*` so results
  /// appear while the rep is still typing, and terms are ANDed so each extra
  /// word narrows.
  ///
  /// Returns null when nothing indexable was typed (punctuation only), which
  /// tells the caller to skip the index rather than match everything.
  static String? ftsMatchQuery(String needle) {
    final terms = searchTerms(needle);
    if (terms.isEmpty) return null;
    return terms.map((t) => '"$t"*').join(' AND ');
  }

  /// The indexable words in what a rep typed, punctuation discarded.
  static List<String> searchTerms(String needle) => RegExp(r'[\p{L}\p{N}]+', unicode: true)
      .allMatches(needle)
      .map((m) => m.group(0)!)
      .toList();

  static String _searchText(Map<String, dynamic> item) {
    const keys = ['name', 'title', 'code', 'status', 'city', 'email', 'phone', 'specialty', 'description'];
    return keys.map((key) => item[key]?.toString() ?? '').join(' ').toLowerCase();
  }
}

final entityCacheProvider = FutureProvider<EntityCache>((ref) async {
  return EntityCache(await ref.watch(appDatabaseProvider.future));
});
