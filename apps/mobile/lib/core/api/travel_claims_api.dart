import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../features/auth/auth_notifier.dart';
import 'dio_client.dart';

final travelClaimsAvailableProvider =
    FutureProvider.autoDispose<bool>((ref) async {
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  if (user == null) return false;
  try {
    final result =
        await ref.watch(apiClientProvider).get('/travel-claims/availability');
    return result.data is Map && result.data['enabled'] == true;
  } on DioException catch (error) {
    if (error.response?.statusCode == 404) {
      return false;
    }
    rethrow;
  }
});

/// Whether an employee may choose fixed Route fares. Unknown means no.
final routeFaresEnabledProvider = FutureProvider.autoDispose<bool>((ref) async {
  final user = ref.watch(authNotifierProvider).valueOrNull?.user;
  if (user == null) return false;
  try {
    final result =
        await ref.watch(apiClientProvider).get('/travel-claims/availability');
    return result.data is Map && result.data['routeFareEnabled'] == true;
  } on DioException {
    return false;
  }
});

String travelClaimError(Object error) {
  if (error is DioException) {
    final data = error.response?.data;
    if (data is Map && data['message'] is String) {
      return data['message'] as String;
    }
    return 'Could not reach the server. Your unsaved changes are still on this screen. Try again when connected.';
  }
  return 'Could not update the travel claim. Please refresh and try again.';
}
