import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'dart:convert';
import 'package:uuid/uuid.dart';
import 'package:sqflite/sqflite.dart';
import 'package:flutter/foundation.dart';
import '../db/app_database.dart';

class SessionSnapshot {
  const SessionSnapshot(
      {required this.generation,
      required this.revision,
      this.access,
      this.refresh,
      this.user});
  final String generation;
  final int revision;
  final String? access, refresh, user;
  String get stamp => '$generation:$revision';
  factory SessionSnapshot.fromMap(Map<String, dynamic> value) =>
      SessionSnapshot(
          generation: value['generation'] as String,
          revision: value['revision'] as int,
          access: value['access'] as String?,
          refresh: value['refresh'] as String?,
          user: value['user'] as String?);
}

/// Securely persists access + refresh tokens via OS keystore.
class TokenStorage {
  TokenStorage(
      {FlutterSecureStorage? storage,
      Future<Database> Function()? database,
      Future<void> Function(Future<void> Function())? mutationLock})
      : _databaseLoader = database,
        _mutationLock = mutationLock,
        _storage = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(encryptedSharedPreferences: true),
              iOptions:
                  IOSOptions(accessibility: KeychainAccessibility.first_unlock),
            );

  final FlutterSecureStorage _storage;
  final Future<void> Function(Future<void> Function())? _mutationLock;
  final Future<Database> Function()? _databaseLoader;
  Future<Database>? _databaseFuture;
  Future<Database> _database() async {
    try {
      final db = await (_databaseFuture ??= _databaseLoader?.call() ??
          AppDatabase.open().then((value) => value.db));
      if (db.isOpen) return db;
      _databaseFuture = null;
      return _database();
    } catch (_) {
      _databaseFuture = null;
      rethrow;
    }
  }

  SessionSnapshot? _snapshot;
  int? _version;
  Future<SessionSnapshot>? _loading;
  int secureEnvelopeReads = 0;

  /// Each engine shares the durable version, but keeps secrets in memory only.
  /// One SQLite read detects other engines' rotations without touching keystore.
  Future<SessionSnapshot> snapshot({bool force = false}) async {
    final active = _loading;
    if (active != null) {
      await active;
      if (!force) return _loadSnapshot(false);
    }
    final next = _loadSnapshot(force);
    _loading = next;
    try {
      return await next;
    } finally {
      if (identical(_loading, next)) _loading = null;
    }
  }

  Future<SessionSnapshot> _loadSnapshot(bool force) async {
    if (_mutationLock != null) {
      return _snapshot != null && !force
          ? _snapshot!
          : (_snapshot = SessionSnapshot.fromMap(await _session()));
    }
    final database = await _database();
    final rows = await database.rawQuery(
        'SELECT version, EXISTS(SELECT 1 FROM auth_session_journal) AS dirty FROM auth_session_version WHERE id = 1');
    if (!force &&
        _snapshot != null &&
        rows.first['dirty'] == 0 &&
        rows.first['version'] == _version) {
      return _snapshot!;
    }
    return database.transaction((txn) async {
      await txn.rawUpdate(
          'UPDATE auth_session_version SET version = version WHERE id = 1');
      final value = SessionSnapshot.fromMap(await _session());
      final pending = await txn.query('auth_session_journal');
      if (pending.isNotEmpty) {
        // A writer either died or is waiting for this lock. A later writer
        // still increments version on commit, even if its intent was reclaimed.
        await txn.rawUpdate(
            'UPDATE auth_session_version SET version = version + 1 WHERE id = 1');
        await txn.delete('auth_session_journal');
      }
      _version =
          (await txn.query('auth_session_version')).first['version'] as int;
      return _snapshot = value;
    });
  }

  static const _accessKey = 'auth.access';
  static const _refreshKey = 'auth.refresh';
  static const _userKey = 'auth.user';
  static const _sessionKey = 'auth.session.v1';

  // SQLite serialises short credential mutations across Flutter engines. The
  // secure envelope is a single write, so a killed writer cannot leave half a
  // rotated token pair. Never hold this transaction during a network request.
  Future<T> _locked<T>(Future<T> Function() action) async {
    if (_mutationLock != null) {
      late T result;
      await _mutationLock(() async {
        result = await action();
      });
      return result;
    }
    final database = await _database();
    final intent = const Uuid().v4();
    await database.insert('auth_session_journal', {'id': intent});
    try {
      return await database.transaction((txn) async {
        await txn.rawUpdate(
            'UPDATE auth_session_version SET version = version WHERE id = 1');
        final result = await action();
        await txn.rawUpdate(
            'UPDATE auth_session_version SET version = version + 1 WHERE id = 1');
        await txn.delete('auth_session_journal',
            where: 'id = ?', whereArgs: [intent]);
        return result;
      });
    } finally {
      // On failure the durable intent survives for the next reader to recover.
      _snapshot = null;
      _version = null;
    }
  }

  Future<Map<String, dynamic>> _session() async {
    secureEnvelopeReads++;
    if (!kReleaseMode) debugPrint('[Auth] secureEnvelopeReads=$secureEnvelopeReads');
    final raw = await _storage.read(key: _sessionKey);
    if (raw != null) return Map<String, dynamic>.from(jsonDecode(raw) as Map);
    return {
      'generation': 'legacy',
      'revision': 0,
      'access': await _storage.read(key: _accessKey),
      'refresh': await _storage.read(key: _refreshKey),
      'user': await _storage.read(key: _userKey)
    };
  }

  Future<String> generation() async => (await snapshot()).generation;
  Future<String> credentialStamp() async => (await snapshot()).stamp;

  Future<bool> _change(
          String? expected, void Function(Map<String, dynamic>) change,
          {bool credential = false}) =>
      _locked(() async {
        final value = await _session();
        final stamp = credential
            ? '${value['generation']}:${value['revision']}'
            : value['generation'];
        if (expected != null && expected != stamp) return false;
        final before = jsonEncode(value);
        change(value);
        final encoded = jsonEncode(value);
        if (encoded != before) {
          await _storage.write(key: _sessionKey, value: encoded);
        }
        _snapshot = SessionSnapshot.fromMap(value);
        return true;
      });

  Future<void> startSession(
      {required String access,
      required String refresh,
      required String user}) async {
    await _locked(() async {
      final value = <String, dynamic>{
        'generation': const Uuid().v4(),
        'revision': 0,
        'access': access,
        'refresh': refresh,
        'user': user
      };
      await _storage.write(key: _sessionKey, value: jsonEncode(value));
      _snapshot = SessionSnapshot.fromMap(value);
    });
  }

  Future<bool> rotate(String stamp,
          {required String access, required String refresh}) =>
      _change(
          stamp,
          (value) => value.addAll({
                'access': access,
                'refresh': refresh,
                'revision': (value['revision'] as int) + 1
              }),
          credential: true);

  Future<bool> saveUserIfCurrent(String generation, String user) async {
    final current = await snapshot();
    if (current.generation != generation) return false;
    if (current.user == user) return true;
    return _change(generation, (value) => value['user'] = user);
  }

  Future<bool> clearIfCurrent(String stamp) => _change(
      stamp,
      (value) => value.addAll({
            'generation': const Uuid().v4(),
            'revision': 0,
            'access': null,
            'refresh': null,
            'user': null
          }),
      credential: true);

  Future<bool> clearGeneration(String generation) => _change(
      generation,
      (value) => value.addAll({
            'generation': const Uuid().v4(),
            'revision': 0,
            'access': null,
            'refresh': null,
            'user': null
          }));

  Future<void> saveTokens(
      {required String access, required String refresh}) async {
    await startSession(
        access: access, refresh: refresh, user: await readUser() ?? '');
  }

  Future<String?> readAccess() async => (await snapshot()).access;
  Future<String?> readRefresh() async => (await snapshot()).refresh;

  Future<void> saveUser(String json) async {
    await saveUserIfCurrent(await generation(), json);
  }

  Future<String?> readUser() async => (await snapshot()).user;

  Future<void> clear() async {
    await _locked(() async {
      final value = <String, dynamic>{
        'generation': const Uuid().v4(),
        'revision': 0,
        'access': null,
        'refresh': null,
        'user': null
      };
      await _storage.write(key: _sessionKey, value: jsonEncode(value));
      _snapshot = SessionSnapshot.fromMap(value);
    });
    await Future.wait([
      _storage.delete(key: _accessKey),
      _storage.delete(key: _refreshKey),
      _storage.delete(key: _userKey),
    ]);
  }
}
