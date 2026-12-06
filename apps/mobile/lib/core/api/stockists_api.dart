import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// Just enough of a stockist to pick one.
///
/// The full record lives behind the Stockists module; order and chemist forms
/// only ever need to name one, so this stays deliberately small.
class StockistOption {
  const StockistOption({
    required this.id,
    required this.name,
    this.city,
    this.territory,
    this.creditLimit,
    this.outstandingBalance,
  });

  final String id;
  final String name;
  final String? city;
  final String? territory;

  /// Null means no limit is enforced for this stockist.
  final double? creditLimit;
  final double? outstandingBalance;

  String get label => city == null || city!.isEmpty ? name : '$name · $city';
}

/// Active stockists, for pickers.
///
/// Secondary orders need this because the API resolves a servicing stockist
/// from the chemist's territory and returns a 422 `no_stockist` when it cannot
/// — at which point the rep has to choose one explicitly.
final stockistOptionsProvider = FutureProvider<List<StockistOption>>((ref) async {
  final response = await ref
      .read(apiClientProvider)
      .get<dynamic>('/stockists', queryParameters: {'limit': 200});
  final raw = response.data is Map
      ? (response.data['items'] ?? response.data['rows'] ?? response.data['data'])
      : response.data;
  if (raw is! List) return const [];
  return raw
      .whereType<Map>()
      .map((row) => StockistOption(
            id: row['id']?.toString() ?? '',
            name: row['name']?.toString() ?? 'Unnamed',
            city: row['city']?.toString(),
            territory: row['territory']?.toString(),
            creditLimit: (row['creditLimit'] as num?)?.toDouble(),
            outstandingBalance: (row['outstandingBalance'] as num?)?.toDouble(),
          ))
      .where((row) => row.id.isNotEmpty)
      .toList();
});
