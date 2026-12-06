import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/expenses/expense_submit_error.dart';

void main() {
  final req = RequestOptions(path: '/expenses');

  test('tells the rep a claim made offline was not saved', () {
    final e = DioException(requestOptions: req, type: DioExceptionType.connectionError);
    expect(expenseSubmitError(e), contains('No connection'));
    expect(expenseSubmitError(e), contains('not been sent'));
  });

  test("shows the server's reason when it refuses the claim", () {
    final e = DioException(
      requestOptions: req,
      response: Response(requestOptions: req, statusCode: 422, data: {'message': 'Over the daily limit'}),
    );
    expect(expenseSubmitError(e), 'Over the daily limit');
  });

  test('falls back to a plain message otherwise', () {
    expect(expenseSubmitError(StateError('x')), 'Could not submit this claim. Try again.');
  });
}
