import 'package:dio/dio.dart';

enum ApiFailureKind {
  authentication,
  permission,
  validation,
  conflict,
  notFound,
  rateLimited,
  offline,
  timeout,
  unavailable,
  malformed,
  unknown,
}

class ApiFailure implements Exception {
  const ApiFailure(
    this.kind,
    this.message,
    {this.statusCode,
    this.requestId,
    this.serverExplained = false,
    this.isSignIn = false,
    this.code});

  final ApiFailureKind kind;
  final String message;
  final int? statusCode;
  final String? requestId;

  /// True when this failure came from the sign-in request itself.
  ///
  /// Every other 401 in the app means a session that was valid has stopped
  /// being valid. A 401 from `/auth/login` means the email and password did not
  /// match — nothing has expired, because nothing was ever signed in. Telling
  /// somebody their session expired while they are looking at the sign-in form
  /// is both wrong and baffling, and it was what this app did.
  ///
  /// Keyed on which request failed rather than on parsing the server's string:
  /// the other 401 bodies are machine codes (`invalid_refresh_token`,
  /// `token_reused`, `expired`), so there is nothing reliable to read there.
  final bool isSignIn;

  /// The server's machine code (`code`, or `error` when it is a string), such as
  /// `FEATURE_NOT_ENABLED`. Null when the body had none.
  final String? code;

  /// The company's plan does not include this feature.
  bool get notInPlan => code == 'FEATURE_NOT_ENABLED';

  /// The company's subscription is suspended or expired.
  bool get companyInactive => code == 'TENANT_INACTIVE';

  /// An office-staff account, which has employee self-service only.
  bool get selfServiceOnly => code == 'EMPLOYEE_SELF_SERVICE_ONLY';

  /// True when [message] came from the API rather than from Dio or this class.
  ///
  /// The distinction matters because a server-authored message is specific and
  /// actionable ("Reassign child units and members first") while a generic one
  /// is a guess. Only the former should be shown in place of a canned string.
  final bool serverExplained;

  bool get _serverExplained => serverExplained && message.trim().isNotEmpty;

  bool get canUseCache => switch (kind) {
        ApiFailureKind.offline || ApiFailureKind.timeout || ApiFailureKind.unavailable => true,
        _ => false,
      };

  String get userMessage => switch (kind) {
        // The sign-in case is deliberately identical for an unknown email and a
        // wrong password: saying which one was wrong tells an attacker whether
        // an account exists. The API returns the same "Invalid credentials" for
        // both for the same reason.
        ApiFailureKind.authentication => isSignIn
            ? 'Incorrect email or password. Check them and try again.'
            : 'Your session has expired. Sign in again to refresh this data.',
        // "No longer" is true of a session that lost access mid-use, and wrong
        // on the sign-in form, where the server explains the actual reason —
        // "This account is not active in HRMS. Your HR team can restore it
        // there." Discarding that left somebody locked out with no idea why,
        // or who to ask.
        // Plan and account answers are not about this person's role, and
        // "no longer have permission" sent people to their manager for
        // something only the company admin can change.
        ApiFailureKind.permission when notInPlan =>
          'This feature is not part of your company\'s plan. Ask your company admin if you need it.',
        ApiFailureKind.permission when companyInactive =>
          'Your company\'s account is paused. Ask your company admin to restore it.',
        ApiFailureKind.permission when selfServiceOnly =>
          'Your account is for employee self-service. Use the web app for this.',
        ApiFailureKind.permission => isSignIn && _serverExplained
            ? message
            : 'You no longer have permission to view this information.',
        ApiFailureKind.validation => message,
        // A 409 is where the API explains a business rule — "Reassign child
        // units and members first", "Only draft/revising plans can be
        // submitted", "Plan is submitted/approved and cannot be edited". The
        // blanket "changed elsewhere" replaced every one of those with a wrong
        // guess, which is how a legitimate dependency rule became invisible.
        ApiFailureKind.conflict =>
          _serverExplained ? message : 'This record changed elsewhere. Refresh and try again.',
        ApiFailureKind.notFound => 'The requested information is no longer available.',
        ApiFailureKind.rateLimited => 'Too many requests. Wait a moment and try again.',
        ApiFailureKind.offline => 'No network connection. Cached information is shown when available.',
        ApiFailureKind.timeout => 'The server took too long to respond. Check the connection and retry.',
        ApiFailureKind.unavailable => 'The service is temporarily unavailable. Please retry shortly.',
        ApiFailureKind.malformed => 'The server returned data this app could not read.',
        ApiFailureKind.unknown => message,
      };

  factory ApiFailure.from(Object error) {
    if (error is ApiFailure) return error;
    if (error is! DioException) {
      return ApiFailure(ApiFailureKind.unknown, error.toString());
    }
    final status = error.response?.statusCode;
    final requestId = error.response?.headers.value('x-request-id') ??
        error.response?.headers.value('x-correlation-id');
    final serverMessage = _message(error.response?.data);
    final kind = switch (status) {
      400 || 422 => ApiFailureKind.validation,
      401 => ApiFailureKind.authentication,
      403 => ApiFailureKind.permission,
      404 => ApiFailureKind.notFound,
      409 => ApiFailureKind.conflict,
      429 => ApiFailureKind.rateLimited,
      500 || 502 || 503 || 504 => ApiFailureKind.unavailable,
      _ => switch (error.type) {
          DioExceptionType.connectionTimeout ||
          DioExceptionType.sendTimeout ||
          DioExceptionType.receiveTimeout => ApiFailureKind.timeout,
          DioExceptionType.connectionError => ApiFailureKind.offline,
          _ => ApiFailureKind.unknown,
        },
    };
    return ApiFailure(
      kind,
      serverMessage ?? error.message ?? 'Request failed',
      statusCode: status,
      requestId: requestId,
      serverExplained: serverMessage != null,
      isSignIn: error.requestOptions.path.contains('/auth/login'),
      code: _code(error.response?.data),
    );
  }

  static String? _code(dynamic data) {
    if (data is! Map) return null;
    for (final key in const ['code', 'error']) {
      final value = data[key];
      if (value is String && value.trim().isNotEmpty) return value.trim();
    }
    return null;
  }

  /// The server's own explanation, if it sent one this app can render.
  ///
  /// Handles the two shapes the API actually returns. Routes that reject a
  /// business rule send `{error, message}` with a sentence. Routes that fail Zod
  /// validation send `{error: <flatten>}`, where the useful part is a nested
  /// `fieldErrors` map — previously discarded, because the old check required a
  /// String and a flatten object is not one. That is why a rejected form said
  /// "Request failed" instead of naming the field.
  static String? _message(dynamic data) {
    if (data is! Map) return null;

    final message = data['message'];
    if (message is String && message.trim().isNotEmpty) return message;

    final error = data['error'];
    if (error is String && error.trim().isNotEmpty) return error;

    return _zodFieldErrors(error);
  }

  /// `{fieldErrors: {email: ["Invalid email"]}}` → `Email: Invalid email`.
  static String? _zodFieldErrors(dynamic error) {
    if (error is! Map) return null;

    final parts = <String>[];

    final fieldErrors = error['fieldErrors'];
    if (fieldErrors is Map) {
      for (final entry in fieldErrors.entries) {
        final issues = entry.value;
        if (issues is! List || issues.isEmpty) continue;
        final first = issues.first?.toString().trim();
        if (first == null || first.isEmpty) continue;
        parts.add('${_fieldLabel(entry.key.toString())}: $first');
        // Two named fields is enough to act on; a wall of text is not.
        if (parts.length >= 2) break;
      }
    }

    if (parts.isEmpty) {
      final formErrors = error['formErrors'];
      if (formErrors is List && formErrors.isNotEmpty) {
        final first = formErrors.first?.toString().trim();
        if (first != null && first.isNotEmpty) parts.add(first);
      }
    }

    return parts.isEmpty ? null : parts.join('. ');
  }

  /// `contactName` → `Contact name`.
  static String _fieldLabel(String key) {
    final spaced = key
        .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m[1]} ${m[2]}')
        .replaceAll('_', ' ')
        .trim();
    if (spaced.isEmpty) return key;
    return spaced[0].toUpperCase() + spaced.substring(1).toLowerCase();
  }

  @override
  String toString() => userMessage;
}

