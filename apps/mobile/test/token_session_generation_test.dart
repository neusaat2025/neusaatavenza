import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/auth/token_storage.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late TokenStorage storage;
  setUp(() {
    FlutterSecureStorage.setMockInitialValues({
      'auth.access': 'legacy-access', 'auth.refresh': 'legacy-refresh', 'auth.user': 'legacy-user',
    });
    Future<void> tail = Future.value();
    storage = TokenStorage(mutationLock: (operation) {
      final next = tail.then((_) => operation()); tail = next.catchError((_) {}); return next;
    });
  });
  test('legacy credentials survive upgrade and rotation is atomic', () async {
    expect(await storage.readAccess(), 'legacy-access');
    final generation = await storage.generation();
    final stamp = await storage.credentialStamp();
    expect(await storage.rotate(stamp, access: 'rotated', refresh: 'rotated-refresh'), isTrue);
    expect(await storage.generation(), generation);
    expect(await storage.credentialStamp(), isNot(stamp));
    expect(await storage.clearIfCurrent(stamp), isFalse);
    expect(await storage.readAccess(), 'rotated');
  });
  test('old profile and logout cannot affect a new login, even for the same user', () async {
    await storage.startSession(access: 'a', refresh: 'r', user: 'same-user');
    final generation = await storage.generation();
    final stamp = await storage.credentialStamp();
    await storage.startSession(access: 'b', refresh: 's', user: 'same-user');
    expect(await storage.saveUserIfCurrent(generation, 'stale-profile'), isFalse);
    expect(await storage.clearIfCurrent(stamp), isFalse);
    expect(await storage.rotate(stamp, access: 'stale', refresh: 'stale'), isFalse);
    expect(await storage.readUser(), 'same-user');
    expect(await storage.readAccess(), 'b');
  });
  test('concurrent rejections clear current credentials exactly once', () async {
    final stamp = await storage.credentialStamp();
    final results = await Future.wait([storage.clearIfCurrent(stamp), storage.clearIfCurrent(stamp)]);
    expect(results.where((value) => value).length, 1);
    expect(await storage.readAccess(), isNull);
    expect(await storage.readRefresh(), isNull);
  });
  test('cold restore and 20 concurrent requests share one secure read',
      () async {
    await Future.wait(List.generate(20, (_) => storage.snapshot()));
    expect(storage.secureEnvelopeReads, 1);
    await Future.wait(List.generate(20, (_) async {
      await storage.readAccess();
      await storage.generation();
      await storage.credentialStamp();
    }));
    expect(storage.secureEnvelopeReads, 1);
  });
  test('unchanged profile avoids secure mutation; resume reloads snapshot',
      () async {
    await storage.startSession(access: 'a', refresh: 'r', user: 'u');
    final snapshot = await storage.snapshot();
    final reads = storage.secureEnvelopeReads;
    expect(await storage.saveUserIfCurrent(snapshot.generation, 'u'), isTrue);
    expect(storage.secureEnvelopeReads, reads);
    await storage.snapshot(force: true);
    expect(storage.secureEnvelopeReads, reads + 1);
  });
}
