import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'api_failure.dart';

enum SessionHealthStatus { unknown, healthy, offline, authRequired, forbidden, serviceError }

class SessionHealth {
  const SessionHealth({
    this.status = SessionHealthStatus.unknown,
    this.lastSuccess,
    this.lastFailure,
  });

  final SessionHealthStatus status;
  final DateTime? lastSuccess;
  final ApiFailure? lastFailure;
}

class SessionHealthNotifier extends StateNotifier<SessionHealth> {
  SessionHealthNotifier() : super(const SessionHealth());

  void success() => state = SessionHealth(
        status: SessionHealthStatus.healthy,
        lastSuccess: DateTime.now(),
      );

  void failure(ApiFailure failure) {
    final status = switch (failure.kind) {
      ApiFailureKind.authentication => SessionHealthStatus.authRequired,
      ApiFailureKind.permission => SessionHealthStatus.forbidden,
      ApiFailureKind.offline || ApiFailureKind.timeout => SessionHealthStatus.offline,
      ApiFailureKind.unavailable => SessionHealthStatus.serviceError,
      _ => state.status,
    };
    state = SessionHealth(
      status: status,
      lastSuccess: state.lastSuccess,
      lastFailure: failure,
    );
  }

  void reset() => state = const SessionHealth();
}

final sessionHealthProvider =
    StateNotifierProvider<SessionHealthNotifier, SessionHealth>(
  (_) => SessionHealthNotifier(),
);

