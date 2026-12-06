import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:uuid/uuid.dart';
import '../db/offline_queue.dart';
import '../rbac/permissions.dart';
import 'dio_client.dart';

const clientModules = ['doctors', 'chemists', 'stockists', 'farms'];

String clientSaveLabel(WidgetRef ref, String module) =>
    ref.watch(permissionsProvider).valueOrNull?.can(module, AccessLevel.full) == true
        ? 'Save' : 'Submit for approval';

/// The queue stores proposals only. Never insert these responses into a client cache.
Future<Map<String, dynamic>> submitClientWrite(WidgetRef ref, String module,
    Map<String, dynamic> payload, {String? id}) async {
  final key = const Uuid().v4();
  final endpoint = '/$module${id == null ? '' : '/$id'}';
  final method = id == null ? 'POST' : 'PATCH';
  try {
    final response = await ref.read(apiClientProvider).request<dynamic>(endpoint,
        data: payload, options: Options(method: method, headers: {'x-client-mutation-id': key}));
    return Map<String, dynamic>.from(response.data as Map);
  } on DioException catch (error) {
    // Timeout may follow a successful commit; the same key makes replay safe.
    if (error.response != null || ![DioExceptionType.connectionError,
      DioExceptionType.connectionTimeout, DioExceptionType.receiveTimeout,
      DioExceptionType.sendTimeout].contains(error.type)) {
      rethrow;
    }
    final queue = await ref.read(offlineQueueProvider.future);
    await queue.enqueue(op: 'client_change', endpoint: endpoint, method: method,
        payload: payload, module: module, entityId: id, submissionKey: key);
    return {'outcome': 'waiting_to_sync', 'reference': key};
  }
}

/// Returns true when this is a proposal, not a published client.
bool showClientWriteReceipt(BuildContext context, Map<String, dynamic> result) {
  final outcome = result['outcome'];
  if (outcome != 'pending_approval' && outcome != 'waiting_to_sync') return false;
  final amended = result['amended'] == true;
  final router = GoRouter.of(context);
  final id = result['requestId'];
  final messenger = ScaffoldMessenger.of(context);
  messenger.hideCurrentSnackBar();
  late ScaffoldFeatureController<SnackBar, SnackBarClosedReason> controller;
  controller = messenger.showSnackBar(SnackBar(
    duration: const Duration(seconds: 5),
    content: Text(outcome == 'waiting_to_sync'
        ? 'Waiting to sync. This client is not published.'
        : amended
            ? 'Your pending edit was updated. Track it in Client approvals.'
            : 'Awaiting approval. Track your submission in Client approvals.'),
    action: SnackBarAction(label: 'Track', onPressed: () {
      controller.close();
      router.push('/client-approvals${id == null ? '' : '?request=${Uri.encodeComponent(id.toString())}'}');
    }),
  ));
  // Material deliberately keeps actionable snackbars alive when accessibility
  // navigation is enabled. This receipt is informational and the destination
  // remains in the main navigation, so honour the product's fixed five-second
  // lifetime by closing this controller (never whichever snackbar is current).
  final timer = Timer(const Duration(seconds: 5), controller.close);
  unawaited(controller.closed.whenComplete(timer.cancel));
  return true;
}
