/// Reads a number from API JSON. Money columns are Postgres decimals, which
/// the API sends as strings ("228.50"), so accept numbers and numeric strings.
double? jsonDoubleOrNull(Object? v) =>
    v is num ? v.toDouble() : double.tryParse(v?.toString() ?? '');

double jsonDouble(Object? v) => jsonDoubleOrNull(v) ?? 0;
