/// Turning module payloads into the compact facts a prompt can carry.
///
/// One rule runs through all of these: **pass values the backend produced,
/// never values computed here.** Totals, rates and achievements are business
/// KPIs and belong to the API — recomputing them on the phone would create a
/// second source of truth that can silently disagree with the screen the user
/// is looking at. What these builders do is *select* and *format* rows that
/// already exist, so the model can compare figures that are all authoritative.
library;

String? _join(Iterable<String?> parts) {
  final kept = parts.whereType<String>().where((p) => p.trim().isNotEmpty).toList();
  return kept.isEmpty ? null : kept.join('; ');
}

// There is deliberately no builder for `GET /predictions/visits`.
//
// `visit-prediction.worker` derives each score from a conversion rate over the
// last ten visits and the days since the most recent one, then persists none of
// them — `VisitPrediction` stores only `score`, `reason` and `bestTime`. So the
// only facts a client could offer are a number and a canned recommendation, and
// asking a small model to restate a recommendation is precisely where it starts
// extending the advice into things nobody computed.
//
// Persisting the drivers was considered and **declined on 2026-08-13**: it costs
// a schema change and a migration to improve one screen. Should that ever be
// revisited, the four values already exist in the worker and only need columns.

/// Facts for `GET /leaderboard`.
///
/// Rows arrive under `rankings` as `{id, name, territory, score, rank, badges}`.
/// Ranks and scores are the server's — they are read, never recomputed, and the
/// list is already sorted, so the order is passed through as given.
///
/// The prompt confines the model to the spread and the largest adjacent gap,
/// because nothing in this payload explains *why* anyone placed where they did.
/// `badges` is dropped: it is a nested list whose `type` values are opaque
/// codes, and a model shown an opaque code will invent a meaning for it.
Map<String, Object?> leaderboardFacts(List<Map<String, dynamic>> entries, {int top = 8}) {
  final rows = entries.take(top).toList();
  return {
    'standings': _join(
      rows.map((e) {
        final name = e['name']?.toString().trim();
        if (name == null || name.isEmpty) return null;
        final rank = e['rank'];
        final score = e['score'];
        return [
          if (rank != null) '#$rank',
          name,
          if (score != null) '$score',
        ].join(' ');
      }),
    ),
    'territories': _join(
      rows.map((e) {
        final territory = e['territory']?.toString().trim();
        final name = e['name']?.toString().trim();
        if (territory == null || territory.isEmpty || name == null || name.isEmpty) {
          return null;
        }
        return '$name — $territory';
      }),
    ),
  };
}

/// Adapts [leaderboardFacts] to the loaded-rows shape a module spec uses.
Map<String, Object?> leaderboardFactsFromRows(List<Map<String, dynamic>> rows) =>
    rows.isEmpty ? const {} : leaderboardFacts(rows);

