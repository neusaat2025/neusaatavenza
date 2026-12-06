import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// One product line on a secondary order being composed.
///
/// Carries only what `POST /secondary-orders` accepts. Note what is **not**
/// here: `schemeDiscount` and the GST split. The server derives those — it
/// reads the scheme's own conditions and the product's `gstPercent` — so a
/// client that computed them would be guessing at business rules that can
/// change without it, and would disagree with the order it just created.
class SecondaryOrderLine {
  const SecondaryOrderLine({
    required this.productId,
    required this.productName,
    required this.quantity,
    required this.ptr,
    this.discount = 0,
    this.freeQty = 0,
  });

  final String productId;
  final String productName;
  final int quantity;
  final double ptr;

  /// Manual line discount, percent. The scheme's discount is applied on top,
  /// server-side.
  final double discount;
  final int freeQty;

  /// Indicative line value, before the scheme and before GST.
  ///
  /// Shown so the rep can sanity-check what they are entering, and used as the
  /// `totalValue` sent to `/schemes/applicable` to decide which schemes qualify.
  /// The order's real totals come back from the server.
  double get subtotal => quantity * ptr * (1 - discount / 100);

  SecondaryOrderLine copyWith({
    String? productId,
    String? productName,
    int? quantity,
    double? ptr,
    double? discount,
    int? freeQty,
  }) =>
      SecondaryOrderLine(
        productId: productId ?? this.productId,
        productName: productName ?? this.productName,
        quantity: quantity ?? this.quantity,
        ptr: ptr ?? this.ptr,
        discount: discount ?? this.discount,
        freeQty: freeQty ?? this.freeQty,
      );

  Map<String, dynamic> toJson() => {
        'productId': productId,
        'quantity': quantity,
        'ptr': ptr,
        'discount': discount,
        'freeQty': freeQty,
      };
}

/// What went wrong creating an order, in words a rep can act on.
class SecondaryOrderError implements Exception {
  const SecondaryOrderError(this.message);
  final String message;

  @override
  String toString() => message;
}

class SecondaryOrdersApi {
  SecondaryOrdersApi(this._dio);
  final Dio _dio;

  /// Create an order. Returns the created row.
  ///
  /// `stockistId` is optional: the API resolves the servicing stockist from the
  /// chemist's territory, then the rep's. When it cannot, it answers 422
  /// `no_stockist` and asks for an explicit choice — surfaced here as a message
  /// rather than a generic failure, because the rep can fix it.
  Future<Map<String, dynamic>> create({
    required String chemistId,
    required List<SecondaryOrderLine> lines,
    String? stockistId,
    String schemeMode = 'best',
    String? schemeId,
    DateTime? orderDate,
    DateTime? deliveryDate,
    String? notes,
  }) async {
    if (lines.isEmpty) {
      throw const SecondaryOrderError('Add at least one product before saving.');
    }
    try {
      final r = await _dio.post<dynamic>('/secondary-orders', data: {
        'chemistId': chemistId,
        if (stockistId != null && stockistId.isNotEmpty) 'stockistId': stockistId,
        'schemeMode': schemeMode,
        if (schemeMode == 'specific' && schemeId != null && schemeId.isNotEmpty)
          'schemeId': schemeId,
        if (orderDate != null) 'orderDate': orderDate.toIso8601String(),
        if (deliveryDate != null) 'deliveryDate': deliveryDate.toIso8601String(),
        if (notes != null && notes.trim().isNotEmpty) 'notes': notes.trim(),
        'items': lines.map((line) => line.toJson()).toList(),
      });
      final data = r.data;
      if (data is Map) return Map<String, dynamic>.from(data);
      throw const SecondaryOrderError('The order was not created. Please try again.');
    } on DioException catch (e) {
      throw SecondaryOrderError(_reason(e));
    }
  }

  /// The API's own message when it has one — it distinguishes "no stockist for
  /// this territory" from "scheme outside its validity period", and both tell
  /// the rep exactly what to change.
  static String _reason(DioException e) {
    final data = e.response?.data;
    if (data is Map) {
      final message = data['message'] ?? data['error'];
      if (message is String && message.isNotEmpty) return message;
    }
    if (e.response?.statusCode == 403) {
      return 'You do not have permission to create orders.';
    }
    return 'Could not save the order. Check your connection and try again.';
  }
}

final secondaryOrdersApiProvider =
    Provider<SecondaryOrdersApi>((ref) => SecondaryOrdersApi(ref.watch(apiClientProvider)));
