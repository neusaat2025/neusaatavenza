import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/api_failure.dart';
import 'package:pharmarep_mobile/core/api/api_response.dart';
import 'package:pharmarep_mobile/core/api/mobile_api_contracts.dart';

void main() {
  test('generic operational routes have verified API contracts', () {
    expect(MobileApiContracts.forRoute('/routes')?.endpoint, '/routes');
    expect(MobileApiContracts.forRoute('/elearning')?.endpoint, '/elearning/courses');
    expect(MobileApiContracts.forRoute('/compliance')?.endpoint, '/fraud/visits');
    expect(MobileApiContracts.forRoute('/compliance')?.queryParameters,
        {'status': 'open', 'limit': 100});
    expect(MobileApiContracts.forRoute('/unknown'), isNull);
  });

  test('list decoder separates valid empty data from malformed data', () {
    expect(ApiResponseDecoder.list({'items': <Object>[]}), isEmpty);
    expect(
      () => ApiResponseDecoder.list({'error': 'Unauthorized'}),
      throwsA(
        isA<ApiFailure>().having(
          (failure) => failure.kind,
          'kind',
          ApiFailureKind.malformed,
        ),
      ),
    );
  });

  test('object contracts decode one operational record', () {
    final rows = ApiResponseDecoder.list(
      {'visits': 12, 'coverage': 82},
      objectAsItem: true,
    );
    expect(rows, hasLength(1));
    expect(rows.single['visits'], 12);
  });
}

