// Local search query construction.
//
// `EntityCache` searched with `search_text LIKE '%needle%'`. A leading wildcard
// disqualifies every index, so the top-bar search read every cached row for the
// tenant — every module — on every keystroke, and the module list did the same
// within its module. The fix is an FTS5 index maintained by trigger
// (`AppDatabase.createEntityCacheFts`).
//
// **These tests no longer execute SQL.** They used to run against a real
// SQLite via `sqflite_common_ffi`, which is how they caught two genuine bugs:
// that `MATCH` cannot be used with an aliased table (`... entity_cache_fts f
// WHERE f MATCH ?` fails to prepare), and that a punctuation-only query
// returned the whole cache. Both fixes are still in `entity_cache.dart`.
//
// That dependency was removed because it pulls `sqlite3` >= 3.5, whose build
// hook downloads a prebuilt native library from GitHub *per target* — breaking
// the Android build on a machine with no network. A dev-only test convenience
// must not be able to break the shipping build.
//
// What remains is everything provable without a database: the MATCH expression
// built from what a rep types, which is where the injection and empty-query
// hazards live. To restore the SQL-level coverage, re-add
// `sqflite_common_ffi` on a networked machine — the removed cases are listed
// at the bottom of this file so they can be reinstated verbatim.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/db/entity_cache.dart';

void main() {
  group('ftsMatchQuery', () {
    test('quotes each term and makes it a prefix', () {
      // Prefix matching is why the `*` is there: a search box that only
      // answered on a whole word is useless on the third keystroke.
      expect(EntityCache.ftsMatchQuery('anita sharma'), '"anita"* AND "sharma"*');
    });

    test('ANDs terms, so each extra word narrows', () {
      expect(EntityCache.ftsMatchQuery('apollo pune'), '"apollo"* AND "pune"*');
    });

    test('drops the punctuation a rep types by accident', () {
      expect(EntityCache.ftsMatchQuery('dr. sharma-patil'), '"dr"* AND "sharma"* AND "patil"*');
    });

    test('returns null when there is nothing indexable to match on', () {
      // The caller treats null as "return no rows", not "return everything" —
      // a punctuation-only query used to surface the entire cache.
      expect(EntityCache.ftsMatchQuery('  '), isNull);
      expect(EntityCache.ftsMatchQuery('*-*'), isNull);
      expect(EntityCache.ftsMatchQuery('?!'), isNull);
    });

    test('keeps digits, which is how codes are searched', () {
      expect(EntityCache.ftsMatchQuery('FRM001'), '"FRM001"*');
    });

    test('neutralises input that is FTS5 syntax', () {
      // Unquoted, each of these is a syntax error that would throw out of a
      // keystroke handler. Quoting turns them into ordinary text.
      for (final query in ['sharma*', 'a OR b', 'NEAR(', 'x-y', 'a:b', "O'Brien"]) {
        final match = EntityCache.ftsMatchQuery(query);
        if (match == null) continue;
        // Every term is quoted, so no bare operator survives into the query.
        for (final term in match.split(' AND ')) {
          expect(term, matches(RegExp(r'^"[^"]+"\*$')), reason: 'from: $query');
        }
      }
    });

    test('a lone double quote produces no term rather than an unbalanced one', () {
      // `"` is not a letter or digit, so it never reaches the expression.
      expect(EntityCache.ftsMatchQuery('"'), isNull);
    });
  });

  group('searchTerms', () {
    test('splits on anything that is not a letter or digit', () {
      expect(EntityCache.searchTerms('dr. anita-sharma, pune'),
          ['dr', 'anita', 'sharma', 'pune']);
    });

    test('is empty for punctuation only, which is what null-checks key off', () {
      expect(EntityCache.searchTerms('!!!'), isEmpty);
      expect(EntityCache.searchTerms(''), isEmpty);
    });

    test('keeps non-ASCII letters, since names are not all ASCII', () {
      expect(EntityCache.searchTerms('Müller Ravi'), ['Müller', 'Ravi']);
    });
  });

  group('fallback availability flag', () {
    test('starts available and can be reset', () {
      // The flag latches false the first time an FTS query fails to prepare.
      // Without a way to reset it, one failing test would silently force every
      // later search in the process onto the slow LIKE path.
      EntityCache.resetFtsAvailability();
      expect(EntityCache.ftsAvailable, isTrue);
    });
  });
}

// ── Removed with `sqflite_common_ffi`, restore together ──────────────────────
//
// These ran real SQL and are the ones worth reinstating first:
//
//   * "the real query prepares, so search never quietly falls back" — asserts
//     `EntityCache.ftsAvailable` is still true after a search. This is the one
//     that caught the aliased-MATCH bug, which failed *silently*: results
//     stayed correct while every keystroke fell back to a full scan.
//   * "is actually used — no scan of entity_cache" — EXPLAIN QUERY PLAN shows
//     `VIRTUAL TABLE INDEX 0:M` and `SEARCH e USING INTEGER PRIMARY KEY`.
//   * "the triggers keep it in step with a re-sync" — replaceModule deletes and
//     re-inserts; a missing delete trigger leaves the external-content index
//     stale and the old name still findable.
//   * "a keystroke stays under 50 ms across 10k cached rows" — the performance
//     budget this whole change exists to meet.
//   * "falls back to a LIKE scan rather than failing" — drops the FTS table and
//     asserts search still returns correct results.
