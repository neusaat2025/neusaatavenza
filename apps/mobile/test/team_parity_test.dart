import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/hrms_api.dart';
import 'package:pharmarep_mobile/core/api/mobile_api_contracts.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';

class _TeamAdapter implements HttpClientAdapter {
  _TeamAdapter(this.body, {this.statusCode = 200});

  final String body;
  final int statusCode;
  final calls = <(String, String)>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<List<int>>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    calls.add((options.method, options.path));
    return ResponseBody.fromString(
      body,
      statusCode,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Dio _dioWith(_TeamAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'https://example.test/api/v1'));
  dio.httpClientAdapter = adapter;
  return dio;
}

void main() {
  group('Team web parity contract', () {
    test('uses the tenant-scoped local team snapshot endpoint', () async {
      final adapter = _TeamAdapter('''
        {
          "employees": [],
          "provider": "Arsha HRMS",
          "lastSyncAt": "2026-08-08T04:30:00.000Z"
        }
      ''');

      final result = await HrmsApi(_dioWith(adapter)).fetchEmployees();

      expect(adapter.calls.single, ('GET', '/team/directory'));
      expect(result.provider, 'Arsha HRMS');
      expect(result.lastSyncAt, isNotNull);
    });

    test('decodes every employee field displayed by web Team', () async {
      final adapter = _TeamAdapter('''
        {
          "employees": [{
            "id": "emp-1",
            "name": "Anita Rao",
            "email": "anita@example.test",
            "phone": "+91 9000000000",
            "designation": "Regional Manager",
            "reporting_manager_id": "emp-0",
            "reporting_manager_name": "System Admin",
            "reporting_manager_email": "admin@example.test",
            "status": "active",
            "roles": ["manager"],
            "privileges": [
              {"module": "team", "access": "full"},
              {"module": "visits", "access": "edit"}
            ]
          }],
          "provider": "Arsha HRMS",
          "lastSyncAt": null
        }
      ''');

      final employee =
          (await HrmsApi(_dioWith(adapter)).fetchEmployees()).employees.single;

      expect(employee.name, 'Anita Rao');
      expect(employee.email, 'anita@example.test');
      expect(employee.phone, '+91 9000000000');
      expect(employee.designation, 'Regional Manager');
      expect(employee.reportingManagerId, 'emp-0');
      expect(employee.reportingManagerName, 'System Admin');
      expect(employee.reportingManagerEmail, 'admin@example.test');
      expect(employee.roles, ['manager']);
      expect(employee.fullAccessCount, 1);
      expect(employee.editAccessCount, 1);

      final cached = HrmsEmployee.fromJson(employee.toJson());
      expect(cached.reportingManagerName, employee.reportingManagerName);
      expect(cached.privileges.length, 2);
    });

    test('maps disabled or absent HRMS integration to not configured',
        () async {
      final adapter = _TeamAdapter(
        '{"error":"No HRMS integration configured","code":"NO_CONFIG"}',
        statusCode: 404,
      );

      expect(
        () => HrmsApi(_dioWith(adapter)).fetchEmployees(),
        throwsA(isA<HrmsNotConfiguredException>()),
      );
    });

    test('navigation metadata cannot drift back to the SFA execution endpoint',
        () {
      final contract = MobileApiContracts.forRoute('/team');
      expect(contract?.endpoint, '/integrations/hrms/employees');
      expect(contract?.responseShape, MobileResponseShape.object);
      expect(contract?.itemKeys, contains('employees'));
      expect(
          AppModules.byPath('/team')?.endpoint, '/integrations/hrms/employees');
    });
  });
}
