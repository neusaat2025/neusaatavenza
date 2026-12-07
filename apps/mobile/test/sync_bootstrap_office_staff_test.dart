// Office staff saw a red "Recovering automatically" badge on every screen
// (2026-12-07): the field-data sync is refused for them by design
// (403 EMPLOYEE_SELF_SERVICE_ONLY), and the app counted that as a failed sync.
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/db/sync_notifier.dart';

DioException refused(int status, [Object? data]) {
  final options = RequestOptions(path: '/mobile/sync/bootstrap');
  return DioException(
    requestOptions: options,
    response: Response<dynamic>(requestOptions: options, statusCode: status, data: data),
    type: DioExceptionType.badResponse,
  );
}

void main() {
  test('office staff: a self-service-only refusal means there is nothing to sync', () {
    expect(bootstrapNotApplicable(refused(403, {'error': 'EMPLOYEE_SELF_SERVICE_ONLY', 'message': 'Self-service only'})), isTrue);
  });

  test('an older API without the bootstrap route is still fine', () {
    expect(bootstrapNotApplicable(refused(404)), isTrue);
  });

  test('other refusals and server errors still count as a failed sync', () {
    expect(bootstrapNotApplicable(refused(403, {'error': 'Forbidden'})), isFalse);
    expect(bootstrapNotApplicable(refused(500)), isFalse);
  });
}
