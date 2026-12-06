import 'api_failure.dart';

class ApiResult<T> {
  const ApiResult.success(this.value) : failure = null;
  const ApiResult.failure(this.failure) : value = null;

  final T? value;
  final ApiFailure? failure;
  bool get isSuccess => failure == null;
}

class ApiResponseDecoder {
  const ApiResponseDecoder._();

  static Map<String, dynamic> map(dynamic data, {String label = 'response'}) {
    if (data is Map<String, dynamic>) return data;
    if (data is Map) return Map<String, dynamic>.from(data);
    throw ApiFailure(ApiFailureKind.malformed, 'Invalid $label');
  }

  static List<Map<String, dynamic>> list(
    dynamic data, {
    List<String> keys = const ['items'],
    bool objectAsItem = false,
    String label = 'response',
  }) {
    dynamic raw = data;
    if (data is Map) {
      raw = null;
      for (final key in keys) {
        if (data[key] is List) {
          raw = data[key];
          break;
        }
      }
      if (raw == null && objectAsItem) {
        return [Map<String, dynamic>.from(data)];
      }
    }
    if (raw is! List) {
      throw ApiFailure(ApiFailureKind.malformed, 'Invalid $label list');
    }
    return raw
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList(growable: false);
  }
}

