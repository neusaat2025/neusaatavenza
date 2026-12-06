String? validateStockRequestReason(String value) {
  final reason = value.trim();
  if (reason.isEmpty) return 'Reason is required.';
  if (reason.length < 5) return 'Enter at least 5 characters.';
  if (reason.length > 1500) return 'Reason must not exceed 1,500 characters.';
  return null;
}

const stockRequestCommentActions = {
  'forward',
  'approve',
  'return',
  'reject',
  'resolve_product',
  'assign',
  'reset_all',
  'wait',
  'close',
  'reconcile',
  'release',
};

bool stockRequestCommentRequired(String action, {bool overrideFefo = false}) =>
    stockRequestCommentActions.contains(action) ||
    (action == 'allocate' && overrideFefo);

String? validateStockRequestActionComment(
  String action,
  String value, {
  bool overrideFefo = false,
}) {
  if (!stockRequestCommentRequired(action, overrideFefo: overrideFefo)) {
    return null;
  }
  return value.trim().length < 2
      ? 'Comment / reason is required (at least 2 characters).'
      : null;
}

/// Reads both the current structured validation response and older nested Zod
/// responses so a field error can stay beside the field that needs attention.
String? stockRequestFieldError(dynamic responseData, String field) {
  if (responseData is! Map) return null;

  String? from(dynamic value) {
    if (value is String && value.trim().isNotEmpty) return value.trim();
    if (value is List && value.isNotEmpty) {
      final first = value.first?.toString().trim();
      return first == null || first.isEmpty ? null : first;
    }
    return null;
  }

  String? inContainer(dynamic container) {
    if (container is! Map) return null;
    final direct = from(container[field]);
    if (direct != null) return direct;
    final fields = container['fieldErrors'];
    return fields is Map ? from(fields[field]) : null;
  }

  return inContainer(responseData['fieldErrors']) ??
      inContainer(responseData['details']) ??
      inContainer(responseData['error']);
}
