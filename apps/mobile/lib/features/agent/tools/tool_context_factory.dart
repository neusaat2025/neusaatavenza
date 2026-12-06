import 'package:dio/dio.dart';

import '../../../core/db/app_database.dart';
import '../../../core/db/entity_cache.dart';
import 'agent_tool.dart';

/// The one place the tool layer is wired to real storage.
///
/// [ToolContext] takes functions rather than a database so the tools can be
/// tested with plain lists — `sqflite_common_ffi` is deliberately not a
/// dependency of this project, because its build hook downloads a native
/// library per target and breaks the Android build offline.
///
/// Keeping the coupling here means that decision costs one small file rather
/// than spreading through every tool.
Future<ToolContext> buildToolContext({
  required AppDatabase database,
  required EntityCache cache,
  required String tenantId,
  required String userId,
  DateTime? now,
  Dio? http,
}) async {
  return ToolContext(
    tenantId: tenantId,
    userId: userId,
    now: now ?? DateTime.now(),
    // Null when no client was supplied — a test, or a caller that wants
    // cache-only behaviour. `ToolContext.rows` treats that identically to being
    // offline, so there is one path to reason about rather than two.
    fetch: http == null ? null : (path, query) => _fetchRows(http, path, query),
    readModule: (module) async {
      final page = await cache.readModule(tenantId: tenantId, module: module);
      return page.items;
    },
    search: (query, limit) async {
      final hits = await cache.searchAll(tenantId: tenantId, query: query, limit: limit);
      return hits
          .map((h) => ToolSearchHit(
                module: h.module,
                // `label` and `detail` are what the app's own search bar shows,
                // so a result here reads the same as a result there rather than
                // being extracted a second, slightly different way.
                label: h.label.isEmpty ? (h.id ?? h.entityType) : h.label,
                detail: h.detail,
                id: h.id,
              ))
          .toList();
    },
    queueCounts: () async {
      final rows = await database.db.rawQuery(
        "SELECT status, COUNT(*) AS n FROM offline_queue "
        "WHERE status IN ('pending','retrying','failed','conflict') GROUP BY status",
      );
      var waiting = 0;
      var stuck = 0;
      for (final row in rows) {
        final n = (row['n'] as int?) ?? 0;
        // Two different problems needing two different actions: waiting clears
        // itself when signal returns, stuck needs the rep to look at it.
        final status = row['status'] as String?;
        if (status == 'failed' || status == 'conflict') {
          stuck += n;
        } else {
          waiting += n;
        }
      }
      return (waiting: waiting, stuck: stuck);
    },
  );
}

/// One GET, returning the decoded body or null.
///
/// Null means *could not reach*, which callers must not confuse with *nothing
/// there*. Every failure mode collapses to null deliberately: a timeout, no
/// signal, a 500 and a 403 are all 'this device cannot answer right now', and a
/// tool has nothing useful to do differently for each.
///
/// A 401 is the one worth thinking about and it still returns null here — the
/// auth interceptor already refreshes or signs the user out, and an agent that
/// tried to handle it separately would be racing that.
///
/// **The request carries the signed-in user's token and no role parameters.**
/// Scope is the server's job: `territoryScopeWhere`, `assertRepVisible` and the
/// reports scope module already decide what this user may see, and asking the
/// device to decide as well creates a second answer that can disagree.
Future<Object?> _fetchRows(
  Dio http,
  String path,
  Map<String, Object?> query,
) async {
  try {
    final response = await http.get<dynamic>(
      path,
      queryParameters: {
        for (final entry in query.entries)
          if (entry.value != null) entry.key: entry.value,
      },
    );
    return response.data;
  } catch (_) {
    return null;
  }
}
