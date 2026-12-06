import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

enum IntentLevel { definite, likely, maybe }

extension IntentLevelExt on IntentLevel {
  String get label => switch (this) {
        IntentLevel.definite => 'Definite',
        IntentLevel.likely   => 'Likely',
        IntentLevel.maybe    => 'Maybe',
      };

  static IntentLevel fromString(String s) => switch (s.toLowerCase()) {
        'definite' => IntentLevel.definite,
        'likely'   => IntentLevel.likely,
        _          => IntentLevel.maybe,
      };
}

class PrescriptionIntent {
  const PrescriptionIntent({
    required this.id,
    required this.doctorId,
    required this.doctorName,
    required this.productName,
    required this.level,
    required this.month,
    this.capturedVia,
  });

  final String id;
  final String doctorId;
  final String doctorName;
  final String productName;
  final IntentLevel level;
  final String month; // YYYY-MM
  final String? capturedVia; // manual, ocr

  factory PrescriptionIntent.fromJson(Map<String, dynamic> j) => PrescriptionIntent(
        id: j['id'] as String,
        doctorId: j['doctorId'] as String,
        doctorName: (j['doctorName'] ?? j['doctor']?['name'] ?? 'Doctor') as String,
        productName: (j['productName'] ?? j['product']?['name'] ?? 'Product') as String,
        level: IntentLevelExt.fromString((j['intentLevel'] ?? j['level'] ?? 'maybe') as String),
        month: (j['month'] ?? '') as String,
        capturedVia: j['capturedVia'] as String?,
      );
}

class PrescriptionApi {
  PrescriptionApi(this._dio);
  final Dio _dio;

  Future<List<PrescriptionIntent>> list({String? doctorId}) async {
    final r = await _dio.get<dynamic>('/prescription-intent', queryParameters: {
      if (doctorId != null) 'doctorId': doctorId,
    });
    final raw = r.data is Map ? (r.data['items'] ?? r.data['data']) : r.data;
    if (raw is List) {
      return raw.whereType<Map<String, dynamic>>().map(PrescriptionIntent.fromJson).toList();
    }
    return const [];
  }

  Future<bool> create({
    required String doctorId,
    required String productName,
    required IntentLevel level,
    required String month,
    String capturedVia = 'manual',
    String? visitId,
  }) async {
    final r = await _dio.post<dynamic>('/prescription-intent', data: {
      'doctorId': doctorId,
      'productName': productName,
      'intentLevel': level.name,
      'month': month,
      'capturedVia': capturedVia,
      if (visitId != null) 'visitId': visitId,
    });
    return (r.statusCode ?? 0) < 300;
  }

  Future<bool> update(String id, IntentLevel level) async {
    final r = await _dio.patch<dynamic>('/prescription-intent/$id', data: {
      'intentLevel': level.name,
    });
    return (r.statusCode ?? 0) < 300;
  }
}

final prescriptionApiProvider = Provider<PrescriptionApi>(
  (ref) => PrescriptionApi(ref.watch(apiClientProvider)),
);

final prescriptionListProvider = FutureProvider<List<PrescriptionIntent>>(
  (ref) => ref.watch(prescriptionApiProvider).list(),
);

final prescriptionByDoctorProvider = FutureProvider.family<List<PrescriptionIntent>, String>(
  (ref, doctorId) => ref.watch(prescriptionApiProvider).list(doctorId: doctorId),
);
