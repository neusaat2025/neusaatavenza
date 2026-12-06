import 'package:dio/dio.dart';
import 'dart:convert';
import 'package:flutter/material.dart';
import '../../core/models/product_units.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:uuid/uuid.dart';
import '../../core/api/dio_client.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';

String _label(Object? value) => (value ?? '')
    .toString()
    .replaceAll('_', ' ')
    .split(' ')
    .where((word) => word.isNotEmpty)
    .map((word) => '${word[0].toUpperCase()}${word.substring(1)}')
    .join(' ');
const _queueLabels = <String, String>{
  'mine': 'My Orders',
  'assigned': 'Awaiting My Approval',
  'team': 'Team Orders',
  'fulfilment': 'Warehouse Queue',
  'history': 'History',
  'legacy': 'Legacy Reconciliation',
};
String _position(Map<String, dynamic> order) => order['workflow']?['phase'] ==
        'complete'
    ? _label(order['status'])
    : '${order['workflow']?['reason'] ?? 'Pending with ${order['workflow']?['holder']?['name'] ?? 'order creator'}'}';
String _historyComment(dynamic comment) {
  if (comment == null) return '';
  try {
    final data = jsonDecode('$comment');
    return '${data['reason'] ?? (data['revision'] == null ? 'Audited action recorded' : 'Commercial revision ${data['revision']} recorded')}';
  } catch (_) {
    return '$comment';
  }
}

List<Map<String, dynamic>> _rows(dynamic value) => (value as List? ?? [])
    .whereType<Map>()
    .map((r) => Map<String, dynamic>.from(r))
    .toList();

class OrderFulfilmentScreen extends ConsumerStatefulWidget {
  const OrderFulfilmentScreen(
      {super.key, this.orderId, this.view, this.stateFilter});
  final String? orderId;
  final String? view, stateFilter;
  @override
  ConsumerState<OrderFulfilmentScreen> createState() =>
      _OrderFulfilmentScreenState();
}

class _OrderFulfilmentScreenState extends ConsumerState<OrderFulfilmentScreen> {
  List<Map<String, dynamic>> _orders = [];
  Map<String, dynamic>? _order;
  Map<String, int> _queueCounts = {};
  String _view = 'mine', _error = '';
  String _sort = 'newest', _status = '';
  final _search = TextEditingController();
  int _page = 1, _pages = 1, _total = 0, _limit = 20;
  bool _loading = true, _filtersOpen = false;
  String _listLocation() => Uri(path: '/order-fulfilment', queryParameters: {
        if (_view != 'mine') 'view': _view,
        if (_status.isNotEmpty) 'state': _status,
      }).toString();
  String _detailLocation(String id) =>
      Uri(path: '/order-fulfilment', queryParameters: {
        'order': id,
        if (_view != 'mine') 'view': _view,
        if (_status.isNotEmpty) 'status': _status,
      }).toString();
  void _back() {
    final router = GoRouter.maybeOf(context);
    if (_order != null) {
      if (router?.canPop() == true) {
        router!.pop();
      } else if (router != null) {
        router.go(_listLocation());
      } else {
        _load();
      }
      return;
    }
    final warehouse =
        ref.read(permissionsProvider).valueOrNull?.isWarehouse ?? false;
    if (router?.canPop() == true) {
      router!.pop();
    } else {
      router?.go(warehouse ? '/warehouse' : '/dashboard');
    }
  }

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      _view = widget.view ??
          ((ref.read(permissionsProvider).valueOrNull?.isWarehouse ?? false)
              ? 'fulfilment'
              : 'mine');
      _status = widget.stateFilter ?? '';
      _load(widget.orderId);
    });
  }

  @override
  void didUpdateWidget(covariant OrderFulfilmentScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.orderId == widget.orderId &&
        oldWidget.view == widget.view &&
        oldWidget.stateFilter == widget.stateFilter) {
      return;
    }
    _view = widget.view ?? _view;
    _status = widget.stateFilter ?? '';
    _page = 1;
    _load(widget.orderId);
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load([String? id]) async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _error = '';
    });
    try {
      final api = ref.read(apiClientProvider);
      if (id != null) {
        final r = await api.get<Map<String, dynamic>>('/orders/$id/workflow');
        if (mounted) setState(() => _order = r.data);
      } else {
        final r = await api
            .get<Map<String, dynamic>>('/orders/workflow', queryParameters: {
          'view': _view,
          'page': _page,
          if (_search.text.trim().isNotEmpty) 'q': _search.text.trim(),
          'sort': _sort,
          if (_status.isNotEmpty) 'status': _status,
        });
        if (mounted) {
          setState(() {
            _orders = _rows(r.data?['items']);
            _pages = (r.data?['totalPages'] as num? ?? 1).toInt();
            _total = (r.data?['total'] as num? ?? 0).toInt();
            _limit = (r.data?['limit'] as num? ?? 20).toInt();
            _queueCounts = Map<String, dynamic>.from(
                    r.data?['queueCounts'] as Map? ?? const {})
                .map((key, value) =>
                    MapEntry(key, (value as num? ?? 0).toInt()));
            _order = null;
          });
        }
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e is DioException && e.response?.data is Map
              ? '${e.response?.data['message'] ?? e.response?.data['error']}'
              : 'Could not load orders. Check your connection and retry.';
          if (e is DioException &&
              [401, 403, 404].contains(e.response?.statusCode)) {
            _order = null;
            _orders = [];
          }
        });
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _act(String action) async {
    final order = _order!;
    final values = <String, dynamic>{};
    final allocations = <String>[];
    final fields = <String, TextEditingController>{};
    String? failure;
    bool saving = false;
    Map<String, dynamic>? updatedOrder;
    final mutationId = const Uuid().v4();
    final success = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => StatefulBuilder(builder: (context, update) {
              Widget input(String key, String label, {bool number = false}) {
                final controller =
                    fields.putIfAbsent(key, () => TextEditingController());
                return Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: TextField(
                        controller: controller,
                        keyboardType: number ? TextInputType.number : null,
                        decoration: InputDecoration(
                            labelText: label,
                            border: const OutlineInputBorder())));
              }

              Widget select(String key, String label,
                      List<Map<String, dynamic>> options) =>
                  Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: DropdownButtonFormField<String>(
                          key: ValueKey(
                              '$key:${values[key]}:${values['lineId']}'),
                          isExpanded: true,
                          initialValue: values[key] as String?,
                          decoration: InputDecoration(
                              labelText: label,
                              border: const OutlineInputBorder()),
                          items: options
                              .map((o) => DropdownMenuItem(
                                  value: '${o['id']}',
                                  child: Text('${o['name']}',
                                      overflow: TextOverflow.ellipsis)))
                              .toList(),
                          onChanged: saving
                              ? null
                              : (v) => update(() {
                                    values[key] = v;
                                    if (key == 'lineId') {
                                      values.remove('batchId');
                                    }
                                  })));
              final lines = _rows(order['quantities']);
              final batches = _rows(order['batches']);
              return AlertDialog(
                  title: Text(_label(action)),
                  content: SizedBox(
                      width: 480,
                      child: SingleChildScrollView(
                          child:
                              Column(mainAxisSize: MainAxisSize.min, children: [
                        if (failure != null)
                          Text(failure!,
                              style: TextStyle(
                                  color: Theme.of(context).colorScheme.error)),
                        if (action == 'assign')
                          select('approverId', 'Reviewer *',
                              _rows(order['reviewers'])),
                        if (action == 'allocate') ...[
                          select(
                              'lineId',
                              'Order line *',
                              lines
                                  .where((l) =>
                                      (l['availableToAllocate'] as num) > 0)
                                  .map((l) => {
                                        'id': l['lineId'],
                                        'name':
                                            '${l['name']} (${_quantity(l,l['availableToAllocate'])} remaining)'
                                      })
                                  .toList()),
                          select('batchId', 'Batch allocation', [
                            {
                              'id': '',
                              'name': 'Automatic FEFO — split if required'
                            },
                            ...batches
                                .where((b) => lines.any((l) =>
                                    l['lineId'] == values['lineId'] &&
                                    l['productId'] == b['productId']))
                                .toList()
                                .asMap()
                                .entries
                                .map((entry) => {
                                      'id': entry.value['id'],
                                      'name':
                                          '${entry.key == 0 ? 'Use first · ' : ''}${entry.value['batchNo']} · ${entry.value['availableQty']} available · exp ${entry.value['expiryDate'] ?? 'unknown'}'
                                    })
                          ]),
                          if ((values['batchId'] ?? '').toString().isNotEmpty &&
                              batches
                                      .where((b) => lines.any((l) =>
                                          l['lineId'] == values['lineId'] &&
                                          l['productId'] == b['productId']))
                                      .firstOrNull?['id'] !=
                                  values['batchId'])
                            CheckboxListTile(
                              contentPadding: EdgeInsets.zero,
                              value: values['overrideFefo'] == true,
                              title: const Text(
                                  'Override FEFO (Full Batch Tracking access and an audit reason are required)'),
                              onChanged: saving
                                  ? null
                                  : (v) => update(
                                      () => values['overrideFefo'] = v == true),
                            ),
                          input('quantity', 'Quantity (${_units(lines.where((l) => l['lineId'] == fields['lineId']?.text).firstOrNull).plural}) *', number: true),
                        ],
                        if (action == 'release')
                          select('allocationId', 'Reservation *', [
                            {
                              'id': '__all__',
                              'name': 'All current reservations'
                            },
                            ..._rows(order['allocations'])
                                .where((a) => a['state'] == 'reserved')
                                .map((a) => {
                                      'id': a['id'],
                                      'name':
                                          '${lines.where((l) => l['lineId'] == a['lineId']).firstOrNull?['name']} · ${_quantity(lines.where((l) => l['lineId'] == a['lineId']).firstOrNull,a['quantity'])}'
                                    })
                          ]),
                        if (action == 'dispatch') ...[
                          ..._rows(order['allocations'])
                              .where((a) => a['state'] == 'reserved')
                              .map((a) => CheckboxListTile(
                                  value: allocations.contains(a['id']),
                                  title: Text(
                                      '${lines.where((l) => l['lineId'] == a['lineId']).firstOrNull?['name']} · ${_quantity(lines.where((l) => l['lineId'] == a['lineId']).firstOrNull,a['quantity'])}'),
                                  onChanged: saving
                                      ? null
                                      : (v) => update(() {
                                            v == true
                                                ? allocations.add('${a['id']}')
                                                : allocations.remove(a['id']);
                                          }))),
                          ..._rows(order['allocations'])
                              .where((a) => allocations.contains(a['id']))
                              .map((a) => input('dispatch_${a['id']}',
                                  'Dispatch quantity (blank = ${_quantity(lines.where((l) => l['lineId'] == a['lineId']).firstOrNull,a['quantity'])})',
                                  number: true)),
                          input('tracking', 'Transport / delivery reference'),
                          input('invoiceNo', 'Invoice reference'),
                        ],
                        if (['in_transit', 'deliver', 'discrepancy']
                            .contains(action))
                          select(
                              'shipmentId',
                              'Shipment *',
                              _rows(order['shipments'])
                                  .where((s) => action == 'in_transit'
                                      ? s['status'] == 'dispatched'
                                      : ['dispatched', 'in_transit']
                                          .contains(s['status']))
                                  .map((s) => {
                                        'id': s['id'],
                                        'name':
                                            '${s['reference']} · ${_label(s['status'])}'
                                      })
                                  .toList()),
                        if (action == 'reconcile_legacy') ...[
                          const Text(
                              'Record the previously deducted paid quantities. Company stock will not be deducted again. Free units are allocated after approval.'),
                          ...lines.expand((l) => [
                                select(
                                    'legacy_${l['lineId']}',
                                    '${l['name']}: batch *',
                                    batches
                                        .where((b) =>
                                            b['productId'] == l['productId'])
                                        .map((b) => {
                                              'id': b['id'],
                                              'name':
                                                  '${b['batchNo']} · ${b['availableQty']}'
                                            })
                                        .toList()),
                                input('quantity_${l['lineId']}',
                                    'Already deducted quantity *',
                                    number: true),
                                select(
                                    'state_${l['lineId']}',
                                    'Opening shipment state',
                                    ['reserved', 'dispatched', 'delivered']
                                        .map(
                                            (s) => {'id': s, 'name': _label(s)})
                                        .toList()),
                                select('deducted_${l['lineId']}',
                                    'Batch stock already deducted?', [
                                  {'id': 'no', 'name': 'No — deduct batch now'},
                                  {
                                    'id': 'yes',
                                    'name': 'Yes — preserve batch balance'
                                  }
                                ]),
                                if (values['state_${l['lineId']}'] ==
                                    'delivered')
                                  select('credited_${l['lineId']}',
                                      'Stockist inventory already credited?', [
                                    {'id': 'no', 'name': 'No — credit once'},
                                    {
                                      'id': 'yes',
                                      'name': 'Yes — preserve balance'
                                    }
                                  ]),
                              ]),
                        ],
                        if (action == 'record_payment') ...[
                          Card(
                            child: Padding(
                              padding: const EdgeInsets.all(12),
                              child: Text(
                                  'Outstanding ₹${(order['outstandingAmount'] as num? ?? 0).toStringAsFixed(2)} · Stockist credit ₹${(order['stockistCreditBalance'] as num? ?? 0).toStringAsFixed(2)}\nAny amount above the order outstanding becomes Stockist credit.'),
                            ),
                          ),
                          input('amount', 'Amount received *', number: true),
                          select(
                              'mode',
                              'Payment mode *',
                              ['cash', 'cheque', 'dd', 'rtgs', 'neft', 'upi']
                                  .map((value) =>
                                      {'id': value, 'name': _label(value)})
                                  .toList()),
                          input('ref', 'Reference (optional)'),
                        ],
                        if (action == 'apply_credit') ...[
                          Card(
                              child: Padding(
                                  padding: const EdgeInsets.all(12),
                                  child: Text('Apply up to ₹${([
                                    order['outstandingAmount'] as num? ?? 0,
                                    order['stockistCreditBalance'] as num? ?? 0
                                  ]..sort()).first.toStringAsFixed(2)} from this Stockist’s credit balance.'))),
                          input('amount', 'Credit to apply *', number: true),
                        ],
                        input(
                            'reason',
                            [
                              'return',
                              'reject',
                              'assign',
                              'request_cancellation',
                              'decline_cancellation',
                              'cancel',
                              'cancel_draft',
                              'release',
                              'discrepancy',
                              'reconcile_legacy',
                              'apply_credit'
                            ].contains(action)
                                ? 'Audit reason *'
                                : 'Comment'),
                      ]))),
                  actions: [
                    TextButton(
                        onPressed: saving
                            ? null
                            : () => Navigator.pop(dialogContext, false),
                        child: const Text('Back')),
                    FilledButton(
                        onPressed: saving
                            ? null
                            : () async {
                                update(() {
                                  saving = true;
                                  failure = null;
                                });
                                try {
                                  final data = <String, dynamic>{
                                    ...values,
                                    ...fields.map(
                                        (k, v) => MapEntry(k, v.text.trim())),
                                    'version': order['version'],
                                    'mutationId': mutationId
                                  };
                                  if (data.containsKey('quantity')) {
                                    data['quantity'] =
                                        int.tryParse('${data['quantity']}');
                                  }
                                  if (action == 'dispatch') {
                                    data['shipmentItems'] = allocations
                                        .map((id) => {
                                              'allocationId': id,
                                              'quantity': int.tryParse(
                                                      fields['dispatch_$id']
                                                              ?.text ??
                                                          '') ??
                                                  _rows(order['allocations'])
                                                      .firstWhere((a) =>
                                                          a['id'] ==
                                                          id)['quantity']
                                            })
                                        .toList();
                                  }
                                  if (action == 'release' &&
                                      data['allocationId'] == '__all__') {
                                    data.remove('allocationId');
                                    data['releaseAll'] = true;
                                  }
                                  if (action == 'reconcile_legacy') {
                                    data['legacyAllocations'] = lines
                                        .map((l) => {
                                              'lineId': l['lineId'],
                                              'batchId': values[
                                                  'legacy_${l['lineId']}'],
                                              'quantity': int.tryParse(
                                                  fields['quantity_${l['lineId']}']
                                                          ?.text ??
                                                      ''),
                                              'openingState': values[
                                                      'state_${l['lineId']}'] ??
                                                  'reserved',
                                              'batchAlreadyDeducted': values[
                                                      'deducted_${l['lineId']}'] ==
                                                  'yes',
                                              'stockistAlreadyCredited': values[
                                                      'credited_${l['lineId']}'] ==
                                                  'yes'
                                            })
                                        .toList();
                                  }
                                  if (action == 'record_payment') {
                                    await ref.read(apiClientProvider).post(
                                      '/orders/${order['id']}/payment',
                                      data: {
                                        'amount': double.tryParse(
                                            fields['amount']?.text ?? ''),
                                        'mode': values['mode'] ?? 'cash',
                                        'date':
                                            DateTime.now().toIso8601String(),
                                        if ((fields['ref']?.text ?? '')
                                            .trim()
                                            .isNotEmpty)
                                          'ref': fields['ref']!.text.trim(),
                                        'mutationId': mutationId,
                                      },
                                    );
                                  } else if (action == 'apply_credit') {
                                    await ref.read(apiClientProvider).post(
                                      '/orders/${order['id']}/payments/apply-credit',
                                      data: {
                                        'amount': double.tryParse(
                                            fields['amount']?.text ?? ''),
                                        'reason': fields['reason']?.text.trim(),
                                        'mutationId': mutationId,
                                      },
                                    );
                                  } else {
                                    final response = await ref
                                        .read(apiClientProvider)
                                        .post<Map<String, dynamic>>(
                                            '/orders/${order['id']}/actions/$action',
                                            data: data);
                                    updatedOrder = response.data;
                                  }
                                  if (dialogContext.mounted) {
                                    Navigator.pop(dialogContext, true);
                                  }
                                } catch (e) {
                                  update(() {
                                    saving = false;
                                    failure = e is DioException &&
                                            e.response?.data is Map
                                        ? '${e.response?.data['message'] ?? e.response?.data['error']}'
                                        : 'Action failed. Check connectivity and try again.';
                                  });
                                }
                              },
                        child: Text(saving ? 'Saving…' : 'Confirm action'))
                  ]);
            }));
    for (final controller in fields.values) {
      controller.dispose();
    }
    if (success == true) {
      if (updatedOrder != null && mounted) {
        setState(() => _order = updatedOrder);
      }
      await _load('${order['id']}');
    }
  }

  ProductUnits _units(Map<String,dynamic>? line) => ProductUnits.fromJson(Map<String,dynamic>.from(line?['unitSnapshot'] as Map? ?? {}));
  String _quantity(Map<String,dynamic>? line, dynamic value) => _units(line).quantity((value as num?) ?? 0);
  String _summary(Map<String,dynamic> order,String field) => ProductUnits.summary(_rows(order['quantities']).map((line)=>(quantity:((line[field] as num?) ?? 0).toInt(), units:_units(line))));

  int _sum(Map<String, dynamic> order, String field) =>
      _rows(order['quantities']).fold<int>(
          0, (total, row) => total + (row[field] as num? ?? 0).toInt());

  PrBadgeTone _statusTone(Map<String, dynamic> order) {
    final approval = '${order['approvalStatus'] ?? ''}';
    final fulfilment = '${order['fulfilmentStatus'] ?? ''}';
    if (approval == 'rejected' || fulfilment == 'cancelled') {
      return PrBadgeTone.danger;
    }
    if (fulfilment == 'delivered') return PrBadgeTone.success;
    if (const {'allocated', 'dispatched', 'in_transit'}.contains(fulfilment)) {
      return PrBadgeTone.brand;
    }
    if (approval == 'pending' || approval == 'awaiting_approval') {
      return PrBadgeTone.warning;
    }
    return PrBadgeTone.neutral;
  }

  Color _statusAccent(Map<String, dynamic> order) =>
      switch (_statusTone(order)) {
        PrBadgeTone.success => AppColors.success,
        PrBadgeTone.danger => AppColors.danger,
        PrBadgeTone.warning => AppColors.warning,
        PrBadgeTone.brand => AppColors.brand500,
        _ => AppColors.textMutedLight,
      };

  Widget _orderCard(Map<String, dynamic> order) {
    final orderLines = _rows(order['quantities']);
    final ordered = orderLines.length;
    final delivered = orderLines.where((line) => (line['outstanding'] as num? ?? 0) <= 0).length;
    final outstanding = _sum(order, 'outstanding');
    final stockist = order['stockist'] is Map
        ? '${order['stockist']['name'] ?? 'Stockist'}'
        : 'Stockist';
    final rawStatus = '${order['fulfilmentStatus'] ?? ''}';
    final displayStatus = rawStatus == 'not_ready'
        ? order['approvalStatus']
        : order['fulfilmentStatus'];
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: PrCard(
        accentColor: _statusAccent(order),
        padding: const EdgeInsets.all(AppSpacing.lg),
        onTap: () {
          final router = GoRouter.maybeOf(context);
          if (router == null) {
            _load('${order['id']}');
          } else {
            context.push(_detailLocation('${order['id']}'));
          }
        },
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                  Text(stockist,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.headingSm),
                  const SizedBox(height: 2),
                  Text('${order['orderNumber'] ?? ''}',
                      style: AppTextStyles.labelSm
                          .copyWith(color: muted, fontFamily: 'monospace')),
                ])),
            const SizedBox(width: AppSpacing.sm),
            PrBadge(_label(displayStatus), tone: _statusTone(order)),
          ]),
          const SizedBox(height: AppSpacing.md),
          Text(_label(order['approvalStatus']),
              style: AppTextStyles.labelMd.copyWith(
                  color: Theme.of(context).colorScheme.primary,
                  fontWeight: FontWeight.w600)),
          const SizedBox(height: 3),
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(Icons.person_outline, size: 16, color: muted),
            const SizedBox(width: 5),
            Expanded(
                child: Text(_position(order),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.labelSm.copyWith(color: muted))),
          ]),
          const SizedBox(height: AppSpacing.md),
          ClipRRect(
            borderRadius: BorderRadius.circular(AppRadius.full),
            child: LinearProgressIndicator(
              minHeight: 6,
              value: ordered <= 0 ? 0 : (delivered / ordered).clamp(0, 1),
              backgroundColor:
                  Theme.of(context).colorScheme.surfaceContainerHighest,
            ),
          ),
          const SizedBox(height: AppSpacing.sm),
          Text('$delivered of $ordered product lines delivered',
              style: AppTextStyles.labelSm.copyWith(color: muted)),
          const SizedBox(height: 4),
          Row(children: [
            Expanded(child: Text('${_summary(order, 'outstanding')} outstanding',
                style: AppTextStyles.labelSm.copyWith(color: outstanding == 0
                    ? AppColors.success : AppColors.warning))),
            Icon(Icons.chevron_right, size: 18, color: muted),
          ]),
        ]),
      ),
    );
  }

  Widget _detailKpi(BuildContext context, String label, String value) => Container(
        width: 104,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(value, style: Theme.of(context).textTheme.titleMedium),
          Text(label, style: Theme.of(context).textTheme.labelSmall),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final warehouse =
        ref.watch(permissionsProvider).valueOrNull?.isWarehouse ?? false;
    final queueViews = warehouse
        ? const ['fulfilment', 'assigned', 'history']
        : const ['mine', 'assigned', 'team', 'fulfilment', 'history', 'legacy'];
    if (!queueViews.contains(_view)) {
      _view = queueViews.first;
    }
    final order = _order;
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _back();
      },
      child: Scaffold(
        body: RefreshIndicator(
            onRefresh: () => _load(order?['id'] as String?),
            child: ListView(padding: const EdgeInsets.all(16), children: [
              if (_loading) const LinearProgressIndicator(),
              if (_error.isNotEmpty)
                Card(
                    color: Theme.of(context).colorScheme.errorContainer,
                    child: ListTile(
                        leading: const Icon(Icons.error_outline),
                        title: Text(_error),
                        trailing: IconButton(
                            icon: const Icon(Icons.refresh),
                            onPressed: () => _load(order?['id'] as String?)))),
              if (order == null) ...[
                Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  Expanded(
                      child: DropdownButtonFormField<String>(
                    initialValue: _view,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Order queue'),
                    items: queueViews
                        .map((value) => DropdownMenuItem(
                              value: value,
                              child: Text(
                                  '${_queueLabels[value]} (${_queueCounts[value] ?? 0})',
                                  overflow: TextOverflow.ellipsis),
                            ))
                        .toList(),
                    onChanged: (value) {
                      if (value == null || value == _view) return;
                      setState(() {
                        _view = value;
                        _page = 1;
                      });
                      _load();
                    },
                  )),
                  const SizedBox(width: AppSpacing.sm),
                  OutlinedButton.icon(
                      onPressed: () =>
                          setState(() => _filtersOpen = !_filtersOpen),
                      icon: Icon(_filtersOpen
                          ? Icons.filter_alt_off_outlined
                          : Icons.filter_alt_outlined),
                      label: Text(_filtersOpen ? 'Hide' : 'Filters')),
                ]),
                const SizedBox(height: AppSpacing.md),
                if (_filtersOpen)
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Column(children: [
                        TextField(
                          controller: _search,
                          textInputAction: TextInputAction.search,
                          decoration: const InputDecoration(
                              prefixIcon: Icon(Icons.search),
                              labelText: 'Search Order ID or Stockist'),
                          onSubmitted: (_) {
                            _page = 1;
                            _load();
                          },
                        ),
                        const SizedBox(height: 8),
                        Row(children: [
                          Expanded(
                              child: DropdownButtonFormField<String>(
                            isExpanded: true,
                            initialValue: _status,
                            decoration:
                                const InputDecoration(labelText: 'Status'),
                            items: const {
                              '': 'All Statuses',
                              'draft': 'Draft',
                              'awaiting_approval': 'Awaiting Approval',
                              'approved': 'Approved / Waiting for Warehouse',
                              'allocated': 'Allocated',
                              'partially_dispatched': 'Partially Dispatched',
                              'dispatched': 'Dispatched',
                              'in_transit': 'In Transit',
                              'partially_delivered': 'Partially Delivered',
                              'delivered': 'Delivered',
                              'cancelled_rejected': 'Cancelled / Rejected',
                            }
                                .entries
                                .map((entry) => DropdownMenuItem(
                                    value: entry.key,
                                    child: Text(entry.value,
                                        overflow: TextOverflow.ellipsis)))
                                .toList(),
                            onChanged: (value) {
                              setState(() {
                                _status = value ?? '';
                                _page = 1;
                              });
                              _load();
                            },
                          )),
                          const SizedBox(width: 8),
                          Expanded(
                              child: DropdownButtonFormField<String>(
                            isExpanded: true,
                            initialValue: _sort,
                            decoration:
                                const InputDecoration(labelText: 'Sort'),
                            items: const [
                              DropdownMenuItem(
                                  value: 'newest', child: Text('Newest First')),
                              DropdownMenuItem(
                                  value: 'oldest', child: Text('Oldest First'))
                            ],
                            onChanged: (value) {
                              setState(() {
                                _sort = value ?? 'newest';
                                _page = 1;
                              });
                              _load();
                            },
                          )),
                        ]),
                      ]),
                    ),
                  ),
                const SizedBox(height: 12),
                if (!_loading && _orders.isEmpty)
                  const Card(
                      child: Padding(
                          padding: EdgeInsets.all(32),
                          child: Column(children: [
                            Icon(Icons.inventory_2_outlined, size: 32),
                            SizedBox(height: 8),
                            Text('No orders in this queue.'),
                          ]))),
                ..._orders.map(_orderCard),
                Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: 8,
                    children: [
                      TextButton(
                          onPressed: _page > 1
                              ? () {
                                  _page = 1;
                                  _load();
                                }
                              : null,
                          child: const Text('First')),
                      TextButton(
                          onPressed: _page > 1
                              ? () {
                                  _page--;
                                  _load();
                                }
                              : null,
                          child: const Text('Previous')),
                      Text(
                          '${_total == 0 ? 0 : ((_page - 1) * _limit) + 1}–${(_page * _limit).clamp(0, _total)} of $_total · Page $_page of $_pages'),
                      TextButton(
                          onPressed: _page < _pages
                              ? () {
                                  _page++;
                                  _load();
                                }
                              : null,
                          child: const Text('Next')),
                      TextButton(
                          onPressed: _page < _pages
                              ? () {
                                  _page = _pages;
                                  _load();
                                }
                              : null,
                          child: const Text('Last')),
                    ]),
              ] else ...[
                Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                        onPressed: _back,
                        icon: const Icon(Icons.arrow_back),
                        label: const Text('Back to orders'))),
                Text('${order['orderNumber'] ?? ''}',
                    style: Theme.of(context)
                        .textTheme
                        .labelLarge
                        ?.copyWith(fontFamily: 'monospace')),
                Text('${order['stockist']['name']}',
                    style: Theme.of(context).textTheme.headlineSmall),
                Text(
                    '${_label(order['approvalStatus'])} · ${_label(order['fulfilmentStatus'])}',
                    style: Theme.of(context).textTheme.titleMedium),
                Text(_position(order)),
                if (order['cancellationReason'] != null)
                  Text(
                      'Cancellation requested: ${order['cancellationReason']}'),
                const SizedBox(height: 12),
                Text('Summary', style: Theme.of(context).textTheme.titleMedium),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  _detailKpi(context, 'Ordered', _summary(order, 'ordered')),
                  _detailKpi(context, 'Reserved', _summary(order, 'reserved')),
                  _detailKpi(context, 'Dispatched', _summary(order, 'dispatched')),
                  _detailKpi(context, 'Delivered', _summary(order, 'delivered')),
                  _detailKpi(
                      context, 'Outstanding', _summary(order, 'outstanding')),
                ]),
                Card(
                    child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Wrap(spacing: 28, runSpacing: 10, children: [
                          Text(
                              'Total\n₹${(order['totalValueWithGst'] as num? ?? 0).toStringAsFixed(2)}'),
                          Text(
                              'Paid\n₹${(order['paidAmount'] as num? ?? 0).toStringAsFixed(2)}'),
                          Text(
                              'Outstanding\n₹${(order['outstandingAmount'] as num? ?? 0).toStringAsFixed(2)}'),
                          Text(
                              'Stockist Credit\n₹${(order['stockistCreditBalance'] as num? ?? 0).toStringAsFixed(2)}'),
                        ]))),
                if (_rows(order['workflow']?['steps']).isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Text('Order progress',
                      style: Theme.of(context).textTheme.titleMedium),
                  const SizedBox(height: 6),
                  ..._rows(order['workflow']?['steps'])
                      .asMap()
                      .entries
                      .map((entry) {
                    final step = entry.value;
                    final state = '${step['state'] ?? 'pending'}';
                    final completed = state == 'completed';
                    final blocked = state == 'blocked';
                    final current = state == 'current';
                    final color = blocked
                        ? Theme.of(context).colorScheme.error
                        : current
                            ? Theme.of(context).colorScheme.primary
                            : completed
                                ? Colors.green.shade700
                                : Theme.of(context).colorScheme.outline;
                    final completedAt = step['completedAt'];
                    final detail = completed
                        ? completedAt == null
                            ? 'Completed'
                            : 'Completed ${completedAt.toString().replaceFirst('T', ' ').split('.').first}'
                        : '${step['reason'] ?? _label(state)}';
                    return Card(
                        margin: const EdgeInsets.only(bottom: 6),
                        shape: RoundedRectangleBorder(
                            side:
                                BorderSide(color: color.withValues(alpha: .55)),
                            borderRadius: BorderRadius.circular(12)),
                        child: ListTile(
                            dense: true,
                            leading: CircleAvatar(
                                radius: 13,
                                backgroundColor: color,
                                foregroundColor: Colors.white,
                                child: Icon(
                                    completed
                                        ? Icons.check
                                        : blocked
                                            ? Icons.priority_high
                                            : Icons.circle,
                                    size: completed || blocked ? 16 : 9)),
                            title: Text('${step['label'] ?? ''}'),
                            subtitle: Text(detail)));
                  }),
                ],
                const SizedBox(height: 12),
                Text('Products',
                    style: Theme.of(context).textTheme.titleMedium),
                SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: DataTable(
                        headingRowHeight: 38,
                        dataRowMinHeight: 44,
                        dataRowMaxHeight: 52,
                        columns: const [
                          DataColumn(label: Text('Product')),
                          DataColumn(label: Text('Ordered'), numeric: true),
                          DataColumn(label: Text('Reserved'), numeric: true),
                          DataColumn(label: Text('Dispatched'), numeric: true),
                          DataColumn(label: Text('Delivered'), numeric: true),
                          DataColumn(label: Text('Outstanding'), numeric: true),
                        ],
                        rows: _rows(order['quantities'])
                            .map((line) => DataRow(cells: [
                                  DataCell(SizedBox(
                                      width: 150,
                                      child: Text('${line['name']}',
                                          overflow: TextOverflow.ellipsis))),
                                  DataCell(Text(_quantity(line,line['ordered']))),
                                  DataCell(Text(_quantity(line,line['reserved']))),
                                  DataCell(Text(_quantity(line,line['dispatched']))),
                                  DataCell(Text(_quantity(line,line['delivered']))),
                                  DataCell(Text(_quantity(line,line['outstanding']))),
                                ]))
                            .toList())),
                const SizedBox(height: 20),
                if (_rows(order['payments']).isNotEmpty) ...[
                  Text('Payment history',
                      style: Theme.of(context).textTheme.titleMedium),
                  ..._rows(order['payments']).map((payment) => ListTile(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        title: Text(
                            '${_label(payment['mode'])}${payment['reference'] == null ? '' : ' · ${payment['reference']}'}'),
                        subtitle: Text(
                            '${payment['collectionDate']} · Applied ₹${(payment['appliedAmount'] as num? ?? 0).toStringAsFixed(2)}${(payment['creditAmount'] as num? ?? 0) > 0 ? ' · Credit ₹${(payment['creditAmount'] as num).toStringAsFixed(2)}' : ''}'),
                        trailing: Text(
                            '₹${(payment['amount'] as num? ?? 0).toStringAsFixed(2)}'),
                      )),
                  const SizedBox(height: 12),
                ],
                Text('Shipments',
                    style: Theme.of(context).textTheme.titleMedium),
                ..._rows(order['shipments']).map((s) => ListTile(
                    title: Text('${s['reference']} · ${_label(s['status'])}'),
                    subtitle:
                        Text('${s['tracking'] ?? ''} ${s['note'] ?? ''}'))),
                Text('History', style: Theme.of(context).textTheme.titleMedium),
                ..._rows(order['history']).map((h) => ListTile(
                    title: Text(_label(h['action'])),
                    subtitle: Text(
                        '${h['createdAt']} ${_historyComment(h['comment'])}'))),
              ],
            ])),
        bottomNavigationBar: order == null
            ? null
            : Builder(builder: (context) {
                final actions = (order['allowedActions'] as List? ?? const [])
                    .where((action) => !['edit', 'confirm'].contains(action))
                    .toList();
                if (actions.isEmpty) return const SizedBox.shrink();
                return Material(
                  elevation: 8,
                  child: SafeArea(
                    top: false,
                    child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          children: [
                            Text('Next action',
                                style: Theme.of(context).textTheme.labelLarge),
                            const SizedBox(width: 12),
                            for (final action in actions) ...[
                              FilledButton.tonal(
                                onPressed:
                                    _loading ? null : () => _act('$action'),
                                child: Text(_label(action)),
                              ),
                              const SizedBox(width: 8),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
                );
              }),
      ),
    );
  }
}
