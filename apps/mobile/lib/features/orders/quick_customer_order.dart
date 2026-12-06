import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/rbac/permissions.dart';
import '../../core/api/pob_api.dart';
import '../../core/api/orders_api.dart'
    show orderListProvider, orderSummaryProvider;
import '../pob/pob_screen.dart';
import '../orders/orders_screen.dart';
import '../../shared/widgets/adaptive_layout.dart';

Future<bool> openQuickCustomerOrder({
  required BuildContext context,
  required WidgetRef ref,
  required String customerType,
  required String customerId,
  required String customerName,
  String? sourceVisitId,
}) async {
  final permissions = ref.read(permissionsProvider).valueOrNull;
  final primary = customerType == 'stockist';
  final allowed = permissions?.can(primary ? 'orders' : 'secondary_orders', AccessLevel.write) ?? false;
  if (!allowed || customerId.isEmpty || !['doctor', 'chemist', 'farm', 'stockist'].contains(customerType)) return false;
  final saved = await showAdaptiveOrderWorkspace<bool>(
    context: context,
    guarded: true,
    builder: (_) => primary
        ? OrderFormSheet(initialStockistId: customerId, initialStockistName: customerName, sourceVisitId: sourceVisitId)
        : CreatePobSheet(customerType: customerType, customerId: customerId, customerName: customerName, sourceVisitId: sourceVisitId, onSaved: () {
            ref.invalidate(pobListProvider);
            ref.invalidate(pobSummaryProvider);
          }),
  );
  if (!context.mounted || saved != true) return saved == true;
  if (primary) {
    ref.invalidate(orderListProvider);
    ref.invalidate(orderSummaryProvider);
  }
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(primary
      ? 'Primary order draft saved and stock reserved for 24 hours.'
      : 'Order draft saved. Confirm and share from Secondary Orders.')));
  return true;
}

/// Uses the same secondary-order form as Sales. Never issues samples or moves
/// inventory, and opening/closing it does not submit or discard a visit draft.
class QuickCustomerOrder extends ConsumerWidget {
  const QuickCustomerOrder({required this.customerType, required this.customerId,
    required this.customerName, this.duringVisit = false, this.sourceVisitId, super.key});
  final String customerType;
  final String customerId;
  final String customerName;
  final bool duringVisit;
  final String? sourceVisitId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    final primary = customerType == 'stockist';
    final allowed = permissions?.can(primary ? 'orders' : 'secondary_orders', AccessLevel.write) ?? false;
    if (!allowed || customerId.isEmpty || !['doctor', 'chemist', 'farm', 'stockist'].contains(customerType)) {
      return const SizedBox.shrink();
    }
    return OutlinedButton.icon(
      icon: const Icon(Icons.shopping_bag_outlined),
      label: Text(duringVisit ? 'Take order for $customerName' : 'Quick order'),
      onPressed: () => openQuickCustomerOrder(
        context: context, ref: ref, customerType: customerType,
        customerId: customerId, customerName: customerName,
        sourceVisitId: sourceVisitId,
      ),
    );
  }
}
