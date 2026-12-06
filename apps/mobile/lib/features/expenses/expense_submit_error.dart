import 'package:dio/dio.dart';

/// What to tell the rep when a claim could not be submitted.
///
/// Claims are not queued offline (the receipt has to upload), so a
/// connection failure must say plainly that nothing was sent.
String expenseSubmitError(Object error) {
  if (error is DioException) {
    final data = error.response?.data;
    final message = data is Map ? data['message']?.toString() : null;
    if (message != null && message.isNotEmpty) return message;
    if (error.response == null) {
      return 'No connection. This claim has not been sent: submit it again when you are back online.';
    }
  }
  return 'Could not submit this claim. Try again.';
}
