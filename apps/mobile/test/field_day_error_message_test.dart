// The field-day card used to print `error.toString()`, so a refusal from the
// server reached the rep as "DioException [bad response]: ... status code of
// 409 ..." instead of the server's own sentence ("No approved plan exists for
// this workday."). Found in the Android UAT run, 2026-12-06.
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_controller.dart';

DioException refused(int status, Object? body) {
  final options = RequestOptions(path: '/field-days/start');
  return DioException(
    requestOptions: options,
    type: DioExceptionType.badResponse,
    response: Response(requestOptions: options, statusCode: status, data: body),
  );
}

void main() {
  test('shows the server\'s own message for a refused start', () {
    final error = refused(409, {'error': 'NO_APPROVED_PLAN', 'message': 'No approved plan exists for this workday.'});
    expect(FieldDayController.readableError(error), 'No approved plan exists for this workday.');
  });

  test('never shows the raw exception text', () {
    final error = refused(500, 'Internal Server Error');
    final text = FieldDayController.readableError(error);
    expect(text, isNot(contains('DioException')));
    expect(text, isNot(contains('status code')));
  });

  test('a plain state error keeps its message without the "Bad state" prefix', () {
    expect(FieldDayController.readableError(StateError('Location is off')), 'Location is off');
  });
}
