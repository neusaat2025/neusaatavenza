// What a failed sign-in tells the person trying to sign in.
//
// Every 401 in the app rendered as "Your session has expired. Sign in again to
// refresh this data." — including the 401 from the sign-in request itself. So
// somebody who mistyped their password was told, on the sign-in form, that they
// needed to sign in again. Nothing had expired; nothing had ever been signed in.
//
// The distinction is drawn on *which request failed*, not by reading the
// server's string. The other 401 bodies are machine codes —
// `invalid_refresh_token`, `token_reused`, `expired` — so there is nothing there
// worth showing anyone.
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/api_failure.dart';

DioException unauthorized(String path, Object body) => DioException(
      requestOptions: RequestOptions(path: path),
      response: Response<dynamic>(
        requestOptions: RequestOptions(path: path),
        statusCode: 401,
        data: body,
      ),
    );

void main() {
  group('a rejected sign-in', () {
    final failure = ApiFailure.from(
      unauthorized('/auth/login', {'error': 'Invalid credentials'}),
    );

    test('says the email or password is wrong', () {
      expect(failure.userMessage, contains('Incorrect email or password'));
    });

    test('never says the session expired', () {
      // The bug, stated plainly. They are looking at the sign-in form.
      expect(failure.userMessage.toLowerCase(), isNot(contains('expired')));
      expect(failure.userMessage.toLowerCase(), isNot(contains('sign in again')));
    });

    test('does not reveal whether the account exists', () {
      // The API returns the same "Invalid credentials" for an unknown email and
      // a wrong password, so that a rejected sign-in cannot be used to discover
      // who has an account. The message must not undo that.
      final unknownEmail = ApiFailure.from(
        unauthorized('/auth/login', {'error': 'Invalid credentials'}),
      );
      expect(unknownEmail.userMessage, failure.userMessage);
      for (final word in ['email address', 'no account', 'not found', 'password is']) {
        expect(failure.userMessage.toLowerCase(), isNot(contains(word)), reason: word);
      }
    });

    test('is still an authentication failure', () {
      // `auth_notifier` branches on the kind in two places. Only the wording
      // changes here, never the classification.
      expect(failure.kind, ApiFailureKind.authentication);
      expect(failure.isSignIn, isTrue);
    });
  });

  group('a 401 from anywhere else', () {
    test('still reads as an expired session', () {
      final failure = ApiFailure.from(unauthorized('/visits', {'error': 'Unauthorized'}));
      expect(failure.userMessage, contains('session has expired'));
      expect(failure.isSignIn, isFalse);
    });

    test('does not leak a refresh machine code to the screen', () {
      // `invalid_refresh_token` and `token_reused` are for logs, not for people.
      // 'expired' is deliberately not in this list: it is a substring of the
      // sentence we want shown, so it cannot be checked this way.
      for (final code in ['invalid_refresh_token', 'token_reused', 'user_gone']) {
        final failure = ApiFailure.from(unauthorized('/auth/refresh', {'error': code}));
        expect(failure.userMessage, contains('session has expired'), reason: code);
        expect(failure.userMessage, isNot(contains(code)), reason: code);
      }
    });
  });

  group('the other ways a sign-in can fail', () {
    test('a locked account keeps the explanation the server gave', () {
      // 403, not 401 — the API explains why, and that explanation is the whole
      // value of the response.
      final failure = ApiFailure.from(DioException(
        requestOptions: RequestOptions(path: '/auth/login'),
        response: Response<dynamic>(
          requestOptions: RequestOptions(path: '/auth/login'),
          statusCode: 403,
          data: {'message': 'This account is locked. Contact your administrator.'},
        ),
      ));
      expect(failure.userMessage, contains('locked'));
    });

    test('an unreachable HR system is reported as unavailable, not as a bad password', () {
      final failure = ApiFailure.from(DioException(
        requestOptions: RequestOptions(path: '/auth/login'),
        response: Response<dynamic>(
          requestOptions: RequestOptions(path: '/auth/login'),
          statusCode: 503,
          data: {'error': 'HR system unreachable'},
        ),
      ));
      expect(failure.kind, ApiFailureKind.unavailable);
      expect(failure.userMessage.toLowerCase(), isNot(contains('password')));
    });
  });
}
