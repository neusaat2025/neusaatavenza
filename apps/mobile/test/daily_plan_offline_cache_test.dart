import 'dart:async';
import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:pharmarep_mobile/core/api/daily_plan_api.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final saved = {'date': '2026-10-27', 'repId': 'u1', 'approvalStatus': 'approved',
    'plannedStops': [{'id': 'doctor1', 'type': 'doctor', 'name': 'Client', 'lat': 12.1, 'lng': 78.2}]};
  setUp(() => SharedPreferences.setMockInitialValues({
    'daily-plan:t1:u1:self:2026-10-27': jsonEncode(saved),
  }));

  test('cached approved day opens before a stalled network request finishes', () async {
    final release = Completer<void>();
    final dio = Dio();
    dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) async {
      await release.future;
      handler.reject(DioException(requestOptions: options, type: DioExceptionType.connectionError));
    }));
    final api = DailyPlanApi(dio, cacheOwner: 't1:u1');
    final plan = await api.day('2026-10-27').timeout(const Duration(seconds: 1));
    expect(plan.approvalStatus, 'approved');
    expect(plan.plannedStops.single.id, 'doctor1');
    release.complete();
    await Future<void>.delayed(Duration.zero);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('daily-plan:t1:u1:self:2026-10-27'), jsonEncode(saved));
    dio.close(force: true);
  });

  test('another employee cannot open the cached day', () async {
    final dio = Dio();
    dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
      handler.reject(DioException(requestOptions: options, type: DioExceptionType.connectionError));
    }));
    await expectLater(DailyPlanApi(dio, cacheOwner: 't1:u2').day('2026-10-27'), throwsA(isA<DioException>()));
    dio.close(force: true);
  });
}
