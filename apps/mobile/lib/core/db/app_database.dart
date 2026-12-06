import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:sqflite/sqflite.dart';

/// SQLite schema container.  Tables:
///   - offline_queue (FIFO mutation queue)
///   - cached_doctors (server-synced doctors)
///   - cached_products (server-synced product catalog)
///   - cached_visits (recent visits, last 30 days)
class AppDatabase {
  AppDatabase._(this.db);

  final Database db;

  static const int _version = 16;

  static Future<AppDatabase> open() async {
    final dir = await getApplicationDocumentsDirectory();
    final path = p.join(dir.path, 'pharmarep.db');
    final db = await openDatabase(
      path,
      version: _version,
      onCreate: _onCreate,
      onUpgrade: _onUpgrade,
    );
    return AppDatabase._(db);
  }

  static Future<void> _onCreate(Database db, int version) async {
    await _createBaseSchema(db);
    await _createAiSchema(db);
    await _createGamificationSchema(db);
    await _createLocationTrailSchema(db);
    await _createSyncSchema(db);
    await _createAgentSchema(db);
    await _createFieldDaySchema(db);
    await _createQueueDrainIndex(db);
    await createEntityCacheFts(db);
    await _createClientReceipts(db);
    await _upgradeOwnedQueue(db);
    await _createSessionCoordinator(db);
  }

  static Future<void> _onUpgrade(Database db, int from, int to) async {
    if (from < 12) await _createClientReceipts(db);
    if (from < 3) {
      await _createAiSchema(db);
    }
    if (from < 4) {
      await _createGamificationSchema(db);
    }
    if (from < 5) {
      await _createLocationTrailSchema(db);
    }
    if (from < 6) {
      await _createSyncSchema(db);
    }
    if (from < 7) {
      await _createAgentSchema(db);
    }
    if (from < 8) {
      await _createFieldDaySchema(db);
    }
    if (from < 9) {
      await _createQueueDrainIndex(db);
    }
    if (from < 10) {
      await createEntityCacheFts(db);
    }
    if (from < 11) {
      await _addAgentRunRows(db);
    }
    if (from < 13) {
      await db
          .execute('ALTER TABLE field_day_points ADD COLUMN upload_error TEXT');
    }
    if (from < 14) await _upgradeFieldEvidenceOutbox(db);
    if (from < 15) await _upgradeOwnedQueue(db);
    if (from < 16) await _createSessionCoordinator(db);
  }

  static Future<void> _createSessionCoordinator(Database db) async {
    await db.execute(
        'CREATE TABLE IF NOT EXISTS auth_session_version (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)');
    await db
        .execute('INSERT OR IGNORE INTO auth_session_version VALUES (1, 0)');
    // Contains mutation identifiers only, never credentials or profiles.
    await db.execute(
        'CREATE TABLE IF NOT EXISTS auth_session_journal (id TEXT PRIMARY KEY)');
  }

  static Future<void> _upgradeOwnedQueue(Database db) async {
    await _addColumn(db, 'offline_queue', 'owner_key TEXT');
    await _addColumn(db, 'offline_queue', 'depends_on TEXT');
    await _addColumn(db, 'offline_queue', 'lease_until INTEGER NOT NULL DEFAULT 0');
    await db.execute('CREATE TABLE IF NOT EXISTS auth_refresh_lease (id INTEGER PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL)');
    await db.execute('CREATE INDEX IF NOT EXISTS queue_owner ON offline_queue(owner_key, status, next_attempt_at)');
  }

  static Future<void> _upgradeFieldEvidenceOutbox(Database db) async {
    await _addColumn(db, 'field_day_points', 'tenant_id TEXT');
    await _addColumn(db, 'field_day_points', 'user_id TEXT');
    await _addColumn(db, 'field_day_points', 'device_id TEXT');
    await _addColumn(db, 'field_day_points', 'segment_id TEXT');
    await _addColumn(db, 'field_day_points', 'service_run_id TEXT');
    await _addColumn(db, 'field_day_points', 'attempt_count INTEGER NOT NULL DEFAULT 0');
    await _addColumn(db, 'field_day_points', 'last_attempt_at INTEGER');
    await db.execute(
      'CREATE INDEX IF NOT EXISTS idx_field_day_points_owner_pending '
      'ON field_day_points(tenant_id, user_id, uploaded, upload_error, captured_at)',
    );
  }

  static Future<void> _createClientReceipts(Database db) async {
    await db.execute('CREATE TABLE IF NOT EXISTS client_submission_receipts (id TEXT PRIMARY KEY, payload TEXT NOT NULL, created_at INTEGER NOT NULL)');
  }

  /// Structured rows, stored alongside the answer they belong to.
  ///
  /// Added when the agent became a chat. A tool answer is a summary sentence
  /// plus the rows behind it, and until now only the sentence was persisted —
  /// so scrolling back to yesterday's coverage question showed "9 of 42" and
  /// lost the nine doctors, which is the part a rep acts on.
  ///
  /// Defaulted rather than backfilled: rows for past answers cannot be
  /// reconstructed, and an empty list renders as a summary-only turn, which is
  /// exactly what those turns were.
  static Future<void> _addAgentRunRows(Database db) async {
    final columns = await db.rawQuery('PRAGMA table_info(agent_runs)');
    final hasRows = columns.any((c) => c['name'] == 'rows');
    // Guarded because a fresh install at v11 already has the column from
    // `_createAgentSchema`, and ALTER TABLE on an existing column throws.
    if (!hasRows) {
      await db.execute("ALTER TABLE agent_runs ADD COLUMN rows TEXT NOT NULL DEFAULT '[]'");
    }
    // Separate check: a build between these two changes may have added one
    // column and not the other, and ALTER on an existing column throws.
    if (!columns.any((c) => c['name'] == 'stopped_early')) {
      await db.execute('ALTER TABLE agent_runs ADD COLUMN stopped_early INTEGER NOT NULL DEFAULT 0');
    }
  }

  /// Full-text index over the entity cache.
  ///
  /// Search ran `search_text LIKE '%needle%'`. A leading wildcard cannot use an
  /// index, so the top-bar search scanned every cached row for the tenant —
  /// every module, on every keystroke — and the module list did the same within
  /// its module. FTS5 indexes by token, so lookup stays flat as the cache grows.
  ///
  /// External-content: the index stores no copy of the text, only postings
  /// pointing back at `entity_cache.rowid`, and the triggers keep it in step
  /// with the writes `replaceModule` already does. `rebuild` backfills whatever
  /// is on disk at upgrade time.
  ///
  /// Best-effort by design. A device whose SQLite lacks FTS5 must still open
  /// its database and run — [EntityCache] falls back to the old LIKE scan when
  /// the table is missing, which is slow but correct.
  static Future<void> createEntityCacheFts(Database db) async {
    try {
      await db.execute('''
        CREATE VIRTUAL TABLE IF NOT EXISTS entity_cache_fts USING fts5(
          search_text,
          content='entity_cache',
          content_rowid='rowid',
          tokenize='unicode61 remove_diacritics 2'
        )
      ''');
      await db.execute('''
        CREATE TRIGGER IF NOT EXISTS entity_cache_fts_insert AFTER INSERT ON entity_cache BEGIN
          INSERT INTO entity_cache_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
        END
      ''');
      await db.execute('''
        CREATE TRIGGER IF NOT EXISTS entity_cache_fts_delete AFTER DELETE ON entity_cache BEGIN
          INSERT INTO entity_cache_fts(entity_cache_fts, rowid, search_text)
            VALUES ('delete', old.rowid, old.search_text);
        END
      ''');
      await db.execute('''
        CREATE TRIGGER IF NOT EXISTS entity_cache_fts_update AFTER UPDATE ON entity_cache BEGIN
          INSERT INTO entity_cache_fts(entity_cache_fts, rowid, search_text)
            VALUES ('delete', old.rowid, old.search_text);
          INSERT INTO entity_cache_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
        END
      ''');
      await db.execute("INSERT INTO entity_cache_fts(entity_cache_fts) VALUES('rebuild')");
    } catch (_) {
      // No FTS5 on this device's SQLite. Search still works, just slowly.
    }
  }

  /// The drain query filters on `status` and `next_attempt_at` and orders by
  /// `created_at`, but only `created_at` was indexed — so every pass scanned
  /// the whole queue to find the handful of rows that were actually due.
  static Future<void> _createQueueDrainIndex(Database db) async {
    await db.execute(
      'CREATE INDEX IF NOT EXISTS idx_queue_due '
      'ON offline_queue(status, next_attempt_at, created_at)',
    );
  }

  static Future<void> _createBaseSchema(Database db) async {
    await db.execute('''
      CREATE TABLE offline_queue (
        id TEXT PRIMARY KEY,
        op TEXT NOT NULL,         -- e.g. visit.create, expense.create
        endpoint TEXT NOT NULL,
        method TEXT NOT NULL,     -- POST/PUT/DELETE
        payload TEXT NOT NULL,    -- JSON-encoded
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL DEFAULT 0
      )
    ''');
    await db.execute('CREATE INDEX idx_queue_created ON offline_queue(created_at)');

    await db.execute('''
      CREATE TABLE cached_doctors (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    ''');

    await db.execute('''
      CREATE TABLE cached_products (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    ''');

    await db.execute('''
      CREATE TABLE cached_visits (
        id TEXT PRIMARY KEY,
        date INTEGER NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    ''');
    await db.execute('CREATE INDEX idx_visits_date ON cached_visits(date DESC)');
  }

  /// Phase 4 — On-device AI tables.
  static Future<void> _createAiSchema(Database db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS voice_notes (
        id TEXT PRIMARY KEY,
        visitId TEXT,
        audioPath TEXT,
        transcript TEXT,
        structuredJson TEXT,
        modelId TEXT,
        durationSeconds INTEGER,
        createdAt TEXT NOT NULL
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_voice_notes_visit ON voice_notes(visitId)');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        meetingType TEXT,
        attendees TEXT,
        audioPath TEXT,
        transcript TEXT,
        summaryJson TEXT,
        durationSeconds INTEGER,
        modelId TEXT,
        createdAt TEXT NOT NULL
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_meetings_created ON meetings(createdAt DESC)');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS visit_preps (
        id TEXT PRIMARY KEY,
        doctorId TEXT NOT NULL UNIQUE,
        prepJson TEXT,
        modelId TEXT,
        generatedAt TEXT NOT NULL
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS daily_briefs (
        id TEXT PRIMARY KEY,
        briefJson TEXT,
        modelId TEXT,
        isOnDevice INTEGER NOT NULL DEFAULT 1,
        generatedAt TEXT NOT NULL
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_daily_briefs_generated ON daily_briefs(generatedAt DESC)');
  }

  /// Gamification schema — append-only points + streak tracking.
  static Future<void> _createGamificationSchema(Database db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS streaks (
        userId TEXT PRIMARY KEY,
        currentStreak INTEGER NOT NULL DEFAULT 0,
        longestStreak INTEGER NOT NULL DEFAULT 0,
        lastActiveDate TEXT
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS points_ledger (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        action TEXT NOT NULL,
        points INTEGER NOT NULL,
        entityId TEXT,
        createdAt TEXT NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_points_user ON points_ledger(userId, createdAt DESC)');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS badges_earned (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        badgeId TEXT NOT NULL,
        earnedAt TEXT NOT NULL
      )
    ''');
  }

  /// Phase 6 — Location trail samples (60s cadence). Bulk-uploaded with
  /// each visit submit and pruned on success.
  static Future<void> _createLocationTrailSchema(Database db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS location_trail (
        id TEXT PRIMARY KEY,
        visitId TEXT,
        sessionId TEXT NOT NULL,
        lat REAL NOT NULL,
        lng REAL NOT NULL,
        accuracy REAL NOT NULL,
        speed REAL,
        timestamp INTEGER NOT NULL,
        uploaded INTEGER NOT NULL DEFAULT 0
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_trail_ts ON location_trail(timestamp DESC)');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_trail_visit ON location_trail(visitId)');
  }

  static Future<void> _createSyncSchema(Database db) async {
    await _addColumn(db, 'offline_queue', 'status TEXT NOT NULL DEFAULT \'pending\'');
    await _addColumn(db, 'offline_queue', 'module TEXT');
    await _addColumn(db, 'offline_queue', 'entity_type TEXT');
    await _addColumn(db, 'offline_queue', 'entity_id TEXT');
    await _addColumn(db, 'offline_queue', 'base_version TEXT');
    await _addColumn(db, 'offline_queue', 'server_payload TEXT');
    await _addColumn(db, 'offline_queue', 'last_attempt_at INTEGER');
    await db.execute('''
      CREATE TABLE IF NOT EXISTS entity_cache (
        tenant_id TEXT NOT NULL,
        module TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        search_text TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL,
        server_version TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, module, entity_type, entity_id)
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_entity_cache_lookup ON entity_cache(tenant_id, module, entity_type, deleted, updated_at DESC)');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_entity_cache_search ON entity_cache(tenant_id, module, search_text)');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS sync_state (
        tenant_id TEXT NOT NULL,
        module TEXT NOT NULL,
        cursor TEXT,
        last_synced_at INTEGER,
        PRIMARY KEY (tenant_id, module)
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS sync_conflicts (
        id TEXT PRIMARY KEY,
        queue_id TEXT NOT NULL,
        module TEXT,
        entity_type TEXT,
        entity_id TEXT,
        local_payload TEXT NOT NULL,
        server_payload TEXT,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL
      )
    ''');
  }

  static Future<void> _createAgentSchema(Database db) async {
    await _addColumn(db, 'offline_queue', 'origin TEXT NOT NULL DEFAULT \'user\'');
    await _addColumn(db, 'offline_queue', 'agent_run_id TEXT');
    await _addColumn(db, 'offline_queue', 'confirmed_at INTEGER');
    await db.execute('''
      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        prompt TEXT NOT NULL,
        response TEXT NOT NULL,
        model_id TEXT,
        provenance TEXT NOT NULL,
        sources TEXT NOT NULL DEFAULT '[]',
        rows TEXT NOT NULL DEFAULT '[]',
        stopped_early INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_agent_runs_user ON agent_runs(tenant_id, user_id, created_at DESC)');
    await db.execute('''
      CREATE TABLE IF NOT EXISTS agent_actions (
        id TEXT PRIMARY KEY,
        run_id TEXT,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        module TEXT NOT NULL,
        title TEXT NOT NULL,
        endpoint TEXT,
        method TEXT,
        payload TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'proposed',
        confirmed_at INTEGER,
        queue_id TEXT,
        created_at INTEGER NOT NULL
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_agent_actions_user ON agent_actions(tenant_id, user_id, status, created_at DESC)');
    await db.execute('''
      CREATE TABLE IF NOT EXISTS agent_tasks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        module TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        priority INTEGER NOT NULL,
        route TEXT,
        due_at INTEGER,
        dismissed INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_agent_tasks_user ON agent_tasks(tenant_id, user_id, dismissed, priority DESC)');
  }

  static Future<void> _createFieldDaySchema(Database db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS field_day_state (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        status TEXT NOT NULL,
        last_sequence INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    ''');
    await db.execute('''
      CREATE TABLE IF NOT EXISTS field_day_points (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        payload TEXT NOT NULL,
        captured_at INTEGER NOT NULL,
        uploaded INTEGER NOT NULL DEFAULT 0,
        upload_error TEXT,
        tenant_id TEXT,
        user_id TEXT,
        device_id TEXT,
        segment_id TEXT,
        service_run_id TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        last_attempt_at INTEGER,
        UNIQUE(session_id, sequence)
      )
    ''');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_field_day_points_pending ON field_day_points(session_id, uploaded, sequence)');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_field_day_points_owner_pending ON field_day_points(tenant_id, user_id, uploaded, upload_error, captured_at)');
  }

  static Future<void> _addColumn(Database db, String table, String definition) async {
    try {
      await db.execute('ALTER TABLE $table ADD COLUMN $definition');
    } catch (_) {
      // Existing installations may already have the column.
    }
  }

  Future<void> clearUserData() async {
    const tables = [
      'cached_doctors',
      'cached_products',
      'cached_visits',
      'entity_cache',
      'client_submission_receipts',
      'sync_state',
      'sync_conflicts',
      'voice_notes',
      'meetings',
      'visit_preps',
      'daily_briefs',
      'streaks',
      'points_ledger',
      'badges_earned',
      'location_trail',
      'agent_runs',
      'agent_actions',
      'agent_tasks',
      'field_day_state',
    ];
    await db.transaction((txn) async {
      for (final table in tables) {
        await txn.delete(table);
      }
      // Location evidence is an audit outbox, not a cache. Keep unacknowledged
      // rows across logout/account switching; owner columns prevent another
      // signed-in user from reading or replaying them. Acknowledged rows are
      // safe to remove with the rest of the user's cache.
      await txn.delete('field_day_points', where: 'uploaded = 1');
    });
  }

  Future<void> close() => db.close();
}

/// Whether an operation failed because a previously opened sqflite handle was
/// closed. Kept here so cache, sync and evidence readers use one recovery
/// condition instead of depending on platform-specific exception types.
bool isClosedDatabaseError(Object error) =>
    error.toString().toLowerCase().contains('database_closed');

final appDatabaseProvider = FutureProvider<AppDatabase>((ref) async {
  // `sqflite` opens a process-wide, single-instance handle for a database
  // path. Closing that handle from a ProviderScope disposal is unsafe: during
  // a debug restart (and during some app-shell rebuilds) the replacement
  // scope can obtain the same handle before the old scope's asynchronous
  // close finishes. The old scope then closes the database underneath every
  // new cache/outbox reader, producing intermittent `database_closed 2`
  // failures across otherwise unrelated screens.
  //
  // The operating system closes the handle with the process. User logout
  // clears scoped data through [clearUserData] and must not close the shared
  // database used by the durable evidence outbox.
  return AppDatabase.open();
});
