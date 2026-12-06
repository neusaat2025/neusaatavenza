import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

/// Retries 429s with backoff, honouring the server's `retry-after`.
///
/// The API applies a global 100 requests/minute limit with `ban: 10`
/// (`apps/api/src/index.ts`), so a user moving quickly between screens can trip
/// it and then be temporarily banned. Without this, that arrives as an ordinary
/// failure and is indistinguishable from an outage — which is exactly the
/// "sometimes very slow, no data" report we could not explain.
///
/// Deliberately narrow: only 429, only idempotent reads, and a small fixed
/// number of attempts. Retrying writes could duplicate a visit or a DCR, and
/// retrying hard is how a rate limit turns into a ban.
class RateLimitInterceptor extends Interceptor {
  RateLimitInterceptor({
    required this.retryRequest,
    this.maxAttempts = 2,
    this.onRetry,
  });

  final Future<Response<dynamic>> Function(RequestOptions options) retryRequest;

  /// Retries *after* the first failure, so 2 means at most 3 requests total.
  final int maxAttempts;

  /// Called with the wait duration before each retry. Lets callers surface or
  /// log that throttling is actually happening.
  final void Function(Duration wait, RequestOptions options)? onRetry;

  static const _attemptKey = '__rate_limit_attempt';

  /// Caps the wait so a large `retry-after` cannot hang the UI behind a
  /// pending request; past this we fail and let the screen show cached data.
  static const _maxWait = Duration(seconds: 10);

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final options = err.requestOptions;
    final isRead = options.method.toUpperCase() == 'GET';
    final attempt = (options.extra[_attemptKey] as int?) ?? 0;

    if (err.response?.statusCode != 429 || !isRead || attempt >= maxAttempts) {
      return handler.next(err);
    }

    final wait = _retryAfter(err.response) ?? Duration(seconds: 1 << attempt);
    if (wait > _maxWait) return handler.next(err);

    onRetry?.call(wait, options);
    if (kDebugMode) {
      debugPrint('[API] 429 on ${options.uri.path} — retrying in ${wait.inMilliseconds}ms');
    }
    await Future<void>.delayed(wait);

    options.extra[_attemptKey] = attempt + 1;
    try {
      handler.resolve(await retryRequest(options));
    } on DioException catch (retryError) {
      handler.next(retryError);
    }
  }

  /// `retry-after` is seconds or an HTTP date; the API sends seconds, but
  /// proxies in front of it may not.
  static Duration? _retryAfter(Response<dynamic>? response) {
    final raw = response?.headers.value('retry-after');
    if (raw == null) return null;
    final seconds = int.tryParse(raw.trim());
    if (seconds != null) return Duration(seconds: seconds.clamp(0, 60));
    final until = HttpDate.tryParse(raw);
    if (until == null) return null;
    final delta = until.difference(DateTime.now());
    return delta.isNegative ? Duration.zero : delta;
  }
}

/// `HttpDate.parse` throws rather than returning null, and lives in `dart:io`,
/// which is not available on web. This keeps the interceptor platform-neutral.
class HttpDate {
  const HttpDate._();

  static DateTime? tryParse(String value) => DateTime.tryParse(value)?.toLocal();
}
