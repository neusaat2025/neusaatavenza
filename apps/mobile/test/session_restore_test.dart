// A cold start could sit on the splash for ~15 seconds before showing the app.
//
// `AuthNotifier.build()` awaited `GET /users/me`, and the splash gate waits for
// auth to resolve. With the API slow or unreachable that await ran to dio's
// full 15s `connectTimeout` and *then* fell back to the cached profile it
// already had on disk — so the app was blocked for fifteen seconds on a call
// whose failure changed nothing.
//
// Restore is now cache-first: a stored profile opens the app immediately and
// the network refresh happens in the background.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/dio_client.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';

import 'support/memory_token_storage.dart';

/// An adapter that never answers — a request handed to it hangs forever.
/// Stands in for an unreachable API, which is what makes the timeout bite.
class _HangingAdapter implements HttpClientAdapter {
  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? stream,
          Future<void>? cancelFuture) =>
      Completer<ResponseBody>().future;

  @override
  void close({bool force = false}) {}
}

const _user = AppUser(
  id: 'u1',
  email: 'rep@medigrand.test',
  name: 'Field Rep',
  role: 'mr',
  tenantId: 't1',
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  ProviderContainer containerWith(Dio dio) {
    // Secure-storage keys are mocked per test below.
    final storage = memoryTokenStorage();
    final container = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(dio),
        tokenStorageProvider.overrideWithValue(storage),
      ],
    );
    addTearDown(container.dispose);
    return container;
  }

  Dio hangingDio() => Dio()..httpClientAdapter = _HangingAdapter();

  test('a cached session opens the app without waiting on the network', () async {
    FlutterSecureStorage.setMockInitialValues({
      'auth.access': 'access-token',
      'auth.refresh': 'refresh-token',
      'auth.user': jsonEncode(_user.toJson()),
    });

    final container = containerWith(hangingDio());

    // The profile request never completes. If restore awaited it, this would
    // not resolve at all — under the old code it resolved only after the 15s
    // connect timeout, which is well past this budget.
    final state = await container
        .read(authNotifierProvider.future)
        .timeout(const Duration(seconds: 2));

    expect(state.isAuthenticated, isTrue);
    expect(state.user?.id, 'u1');
  });

  test('a signed-out launch resolves without a profile request at all', () async {
    FlutterSecureStorage.setMockInitialValues({});

    final container = containerWith(hangingDio());

    final state = await container
        .read(authNotifierProvider.future)
        .timeout(const Duration(seconds: 2));

    expect(state.isAuthenticated, isFalse);
  });

  test('a token with no cached profile still awaits the profile', () async {
    // The one case that must still block: there is a session but we do not yet
    // know who it belongs to, so there is nothing to show optimistically.
    FlutterSecureStorage.setMockInitialValues({'auth.access': 'access-token'});

    final dio = Dio()
      ..httpClientAdapter = _SlowAdapter(const Duration(milliseconds: 300));

    final container = containerWith(dio);

    final started = DateTime.now();
    final state = await container
        .read(authNotifierProvider.future)
        .timeout(const Duration(seconds: 5));
    final elapsed = DateTime.now().difference(started);

    // It waited for the answer rather than opening on nothing...
    expect(elapsed, greaterThanOrEqualTo(const Duration(milliseconds: 250)));
    // ...and the answer was a failure, so there is no session.
    expect(state.isAuthenticated, isFalse);
  });

  test('a background refresh that returns a live profile updates state', () async {
    FlutterSecureStorage.setMockInitialValues({
      'auth.access': 'access-token',
      'auth.user': jsonEncode(_user.toJson()),
    });

    final dio = Dio();
    dio.httpClientAdapter = _StubAdapter({
      'id': 'u1',
      'email': 'rep@medigrand.test',
      'name': 'Renamed Rep',
      'role': 'manager',
      'tenantId': 't1',
    });

    final container = containerWith(dio);

    final first = await container.read(authNotifierProvider.future);
    expect(first.user?.name, 'Field Rep', reason: 'opens from cache');

    // Let the background revalidation land.
    await Future<void>.delayed(const Duration(milliseconds: 100));

    final refreshed = container.read(authNotifierProvider).value;
    expect(refreshed?.user?.name, 'Renamed Rep');
    expect(refreshed?.user?.role, 'manager');
  });
}

/// Answers after [delay] with a server error — a slow, failing API.
class _SlowAdapter implements HttpClientAdapter {
  _SlowAdapter(this.delay);

  final Duration delay;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? stream,
      Future<void>? cancelFuture) async {
    await Future<void>.delayed(delay);
    return ResponseBody.fromString('{"error":"unavailable"}', 503);
  }

  @override
  void close({bool force = false}) {}
}

/// Answers every request with a `{ user: … }` profile payload.
class _StubAdapter implements HttpClientAdapter {
  _StubAdapter(this.user);

  final Map<String, dynamic> user;

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? stream,
      Future<void>? cancelFuture) async {
    return ResponseBody.fromString(
      jsonEncode({'user': user}),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
