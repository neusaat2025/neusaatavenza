import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/auth/token_storage.dart';
import 'package:sqflite/sqflite.dart';

// Transactional test double: commit failure rolls SQL back while the external
// secure write survives, reproducing the crash boundary the journal protects.
class CoordinatorDb implements Database, Transaction {
  int version = 0;
  final intents = <String>{};
  bool failCommit = false;
  @override
  bool get isOpen => true;
  @override
  Future<T> transaction<T>(Future<T> Function(Transaction) action, {bool? exclusive}) async {
    final oldVersion = version;
    final oldIntents = {...intents};
    try {
      final result = await action(this);
      if (failCommit) { failCommit = false; throw StateError('interrupted commit'); }
      return result;
    } catch (_) {
      version = oldVersion;
      intents..clear()..addAll(oldIntents);
      rethrow;
    }
  }
  @override
  Future<List<Map<String, Object?>>> rawQuery(String sql, [List<Object?>? arguments]) async => [
    {'version': version, 'dirty': intents.isEmpty ? 0 : 1}
  ];
  @override
  Future<int> rawUpdate(String sql, [List<Object?>? arguments]) async {
    if (sql.contains('version + 1')) version++;
    return 1;
  }
  @override
  Future<List<Map<String, Object?>>> query(String table, {bool? distinct, List<String>? columns,
    String? where, List<Object?>? whereArgs, String? groupBy, String? having, String? orderBy, int? limit, int? offset}) async =>
    table == 'auth_session_version' ? [{'version': version}] : [for (final id in intents) {'id': id}];
  @override
  Future<int> insert(String table, Map<String, Object?> values, {String? nullColumnHack, ConflictAlgorithm? conflictAlgorithm}) async {
    intents.add(values['id'] as String); return 1;
  }
  @override
  Future<int> delete(String table, {String? where, List<Object?>? whereArgs}) async {
    if (whereArgs == null) { intents.clear(); } else { intents.remove(whereArgs.first); }
    return 1;
  }
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late CoordinatorDb db;
  late TokenStorage foreground, background;
  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    db = CoordinatorDb();
    foreground = TokenStorage(database: () async => db);
    background = TokenStorage(database: () async => db);
  });
  test('second engine rotation invalidates cached credentials without per-request secure reads', () async {
    await foreground.startSession(access: 'a', refresh: 'r', user: 'u');
    final first = await foreground.snapshot();
    await background.rotate(first.stamp, access: 'b', refresh: 's');
    expect((await foreground.snapshot()).access, 'b');
    final reads = foreground.secureEnvelopeReads;
    await Future.wait(List.generate(20, (_) => foreground.snapshot()));
    expect(foreground.secureEnvelopeReads, reads);
    await background.startSession(access: 'c', refresh: 't', user: 'u');
    expect(await foreground.clearIfCurrent(first.stamp), false);
    expect((await foreground.snapshot()).access, 'c');
  });
  test('interrupted secure write recovers through durable intent', () async {
    await foreground.startSession(access: 'a', refresh: 'r', user: 'u');
    await foreground.snapshot();
    final previousVersion = db.version;
    db.failCommit = true;
    await expectLater(background.startSession(access: 'b', refresh: 's', user: 'v'), throwsStateError);
    expect(db.version, previousVersion);
    expect(db.intents, isNotEmpty);
    expect((await foreground.snapshot()).access, 'b');
    expect(db.intents, isEmpty);
    expect(db.version, greaterThan(previousVersion));
  });
}
