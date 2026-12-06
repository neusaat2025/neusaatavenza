import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// Customer confirmation codes for orders leaving draft.
///
/// One module for both order kinds, because the contract is identical on either
/// side of `/orders` and `/secondary-orders` and duplicating it is how the two
/// drift.
///
/// Nothing here can see or choose the code, or the number it goes to. The server
/// generates one and resolves the other from the customer's master record — the
/// person holding this device is the person the control constrains, so a client
/// that supplied either would be the whole feature undone.

enum OrderOtpKind {
  primary('orders'),
  secondary('secondary-orders');

  const OrderOtpKind(this.basePath);
  final String basePath;
}

/// A code in flight: which phone it went to, and what is left.
class OrderOtpChallenge {
  const OrderOtpChallenge({
    required this.maskedPhone,
    required this.customerName,
    required this.expiresAt,
    required this.attemptsRemaining,
    required this.resendsRemaining,
    required this.resendAfterSeconds,
  });

  /// Last two digits only — enough to name the phone, not enough to redirect.
  final String maskedPhone;
  final String customerName;
  final DateTime? expiresAt;
  final int attemptsRemaining;
  final int resendsRemaining;

  /// Seconds until another send is allowed. Zero when one is allowed now.
  final int resendAfterSeconds;

  factory OrderOtpChallenge.fromJson(Map<String, dynamic> j) => OrderOtpChallenge(
        maskedPhone: (j['maskedPhone'] ?? '—').toString(),
        customerName: (j['customerName'] ?? 'The customer').toString(),
        // Local, per the rule `api_timestamps_local_test` enforces: a server
        // timestamp shown without converting is simply the wrong time.
        expiresAt: DateTime.tryParse(j['expiresAt']?.toString() ?? '')?.toLocal(),
        attemptsRemaining: (j['attemptsRemaining'] as num?)?.toInt() ?? 0,
        resendsRemaining: (j['resendsRemaining'] as num?)?.toInt() ?? 0,
        resendAfterSeconds: (j['resendAfterSeconds'] as num?)?.toInt() ?? 0,
      );

  OrderOtpChallenge copyWith({int? attemptsRemaining}) => OrderOtpChallenge(
        maskedPhone: maskedPhone,
        customerName: customerName,
        expiresAt: expiresAt,
        attemptsRemaining: attemptsRemaining ?? this.attemptsRemaining,
        resendsRemaining: resendsRemaining,
        resendAfterSeconds: resendAfterSeconds,
      );
}

/// A refusal the rep can act on, with the server's own wording.
class OrderOtpFailure implements Exception {
  const OrderOtpFailure(this.message, {this.attemptsRemaining});
  final String message;

  /// The server counts attempts, so its number is the true one.
  final int? attemptsRemaining;

  @override
  String toString() => message;
}

class OrderOtpApi {
  OrderOtpApi(this._dio);
  final Dio _dio;

  /// Send, or resend, the code that lets this order advance.
  Future<OrderOtpChallenge> send({
    required OrderOtpKind kind,
    required String orderId,
    required String targetStatus,
  }) async {
    try {
      final r = await _dio.post<dynamic>(
        '/${kind.basePath}/$orderId/otp',
        data: {'status': targetStatus},
      );
      return OrderOtpChallenge.fromJson(
        Map<String, dynamic>.from((r.data as Map)['challenge'] as Map),
      );
    } on DioException catch (error) {
      throw OrderOtpFailure(_message(error, 'Could not send the confirmation code.'));
    }
  }

  /// The code already outstanding, if any.
  ///
  /// Consulted before sending so reopening the sheet adopts a live challenge
  /// instead of texting the customer a second time — every send is a real message
  /// and one of a finite number of resends.
  Future<OrderOtpChallenge?> outstanding({
    required OrderOtpKind kind,
    required String orderId,
    required String targetStatus,
  }) async {
    try {
      final r = await _dio.get<dynamic>(
        '/${kind.basePath}/$orderId/otp',
        queryParameters: {'status': targetStatus},
      );
      final raw = r.data is Map ? (r.data as Map)['challenge'] : null;
      if (raw is! Map) return null;
      return OrderOtpChallenge.fromJson(Map<String, dynamic>.from(raw));
    } catch (_) {
      // Not worth surfacing: the sheet falls back to sending, and a failure here
      // would otherwise block a confirmation the rep can still complete.
      return null;
    }
  }
}

/// Whether the server refused a transition for want of the customer's code.
///
/// The decision is the server's — the tenant setting, the transition table and
/// the SMS provider's health all live there, and a client that decided for itself
/// would be wrong the moment any of the three changed.
bool needsCustomerConfirmation(Object error) =>
    error is DioException && error.response?.statusCode == 428 &&
    _errorCode(error) == 'otp_required';

/// Whether a submitted code was rejected, as opposed to anything else failing.
bool isRejectedCode(Object error) =>
    error is DioException && error.response?.statusCode == 422 &&
    _errorCode(error) == 'otp_invalid';

/// The server's message, which is written for a rep, in preference to ours.
String otpErrorMessage(Object error, String fallback) =>
    error is DioException ? _message(error, fallback) : fallback;

/// Attempts the server says are left, when it says.
int? otpAttemptsRemaining(Object error) {
  if (error is! DioException) return null;
  final data = error.response?.data;
  if (data is! Map) return null;
  final value = data['attemptsRemaining'];
  return value is num ? value.toInt() : null;
}

String? _errorCode(DioException error) {
  final data = error.response?.data;
  return data is Map ? data['error']?.toString() : null;
}

String _message(DioException error, String fallback) {
  final data = error.response?.data;
  if (data is Map) {
    final message = data['message'] ?? data['error'];
    if (message is String && message.isNotEmpty) return message;
  }
  return fallback;
}

final orderOtpApiProvider =
    Provider<OrderOtpApi>((ref) => OrderOtpApi(ref.watch(apiClientProvider)));
