/// User-facing label; storage and API payloads intentionally retain `office`.
String workTypeDisplayLabel(String? value) {
  if (value == null || value.isEmpty) return 'Workday';
  if (value == 'office') return 'Admin Activity';
  return '${value[0].toUpperCase()}${value.substring(1)}';
}
