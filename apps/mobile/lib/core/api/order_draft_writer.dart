import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';
import '../db/offline_queue.dart';
import '../db/sync_notifier.dart';
import 'dio_client.dart';

class OrderDraftQueued implements Exception {
  const OrderDraftQueued();
}

/// Only draft writes use this helper. Confirmation, approval, documents and
/// warehouse movements always require a live server response.
class OrderDraftWriter {
  OrderDraftWriter(this.ref);
  final Ref ref;
  Future<Response<dynamic>> save(String path, Map<String, dynamic> body,
      {required bool create}) async {
    final key = const Uuid().v4();
    final method = create ? 'POST' : 'PATCH';
    try {
      return await ref.read(apiClientProvider).request<dynamic>(path,
          data: body,
          options: Options(method: method, headers: {'idempotency-key': key}));
    } on DioException catch (error) {
      if (error.response != null || error.type == DioExceptionType.cancel) {
        rethrow;
      }
      final queue = await ref.read(offlineQueueProvider.future);
      await queue.enqueue(
          op: 'order.draft',
          endpoint: path,
          method: method,
          payload: body,
          module: path.startsWith('/secondary-orders')
              ? 'secondary_orders'
              : 'orders',
          submissionKey: key);
      ref.read(syncNotifierProvider.notifier).sync();
      throw const OrderDraftQueued();
    }
  }
}

final orderDraftWriterProvider = Provider((ref) => OrderDraftWriter(ref));
