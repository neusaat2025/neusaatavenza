import 'dart:convert';
import '../../core/models/product_units.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';
import '../../core/api/api_failure.dart';
import '../../core/api/dio_client.dart';
import '../../core/db/offline_queue.dart';
import '../../core/db/sync_notifier.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/skeleton.dart';
import '../auth/auth_notifier.dart';
import 'stock_request_form_sheet.dart';
import 'stock_request_validation.dart';

typedef StockMap = Map<String, dynamic>;
List<StockMap> stockRows(dynamic value) => (value as List? ?? [])
    .map((r) => Map<String, dynamic>.from(r as Map))
    .toList();
String stockLabel(dynamic value) {
  final s = value?.toString() ?? '';
  const labels = {
    'catalogue': 'Product setup',
    'central': 'Final approver',
    'mine': 'My requests',
    'assigned': 'Needs my action',
    'fulfilment': 'Fulfilment',
    'history': 'History',
    'resolution': 'Admin resolution',
    'sample': 'Sample replenishment',
    'company': 'Company inventory',
    'pending': 'Awaiting review',
    'forward': 'Endorse and forward',
    'resolve_product': 'Set up requested product',
    'awaiting_product_setup': 'Awaiting product setup',
    'approve': 'Approve stock release',
    'return': 'Return for changes',
    'warehouse_receive': 'Record warehouse receipt',
    'allocate': 'Allocate stock',
    'release': 'Release reservation',
    'dispatch': 'Release to Headquarter',
    'dispatched': 'Released to Headquarter',
    'receive': 'Confirm receipt',
    'wait': 'Update expected supply',
    'close': 'Close remaining quantity',
    'reconcile': 'Resolve discrepancy',
    'assign': 'Assign owner',
    'submit': 'Submit request',
    'copy': 'Copy to new request'
  };
  return labels[s] ??
      (s.isEmpty
          ? ''
          : '${s[0].toUpperCase()}${s.substring(1).replaceAll('_', ' ')}');
}

String stockState(StockMap r) => r['resolutionReason'] != null
    ? 'Admin resolution'
    : r['status'] == 'pending' &&
            r['stage'] == 'central' &&
            stockRows(r['lines']).any((line) => line['productId'] == null)
        ? 'Awaiting product setup'
        : stockLabel(
            r['status'] == 'approved' ? r['fulfilmentStatus'] : r['status']);
String stockDate(dynamic value) =>
    value == null ? '—' : value.toString().split('T').first;
String? stockIso(String value) =>
    value.isEmpty ? null : DateTime.tryParse(value)?.toUtc().toIso8601String();
String? stockCalendarDate(String value) =>
    RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(value) ? value : null;
String stockProposedMrp(dynamic product) {
  final value = product is Map ? product['mrp'] : null;
  return value == null ? 'MRP not provided' : 'MRP $value';
}

String stockHolder(StockMap r) {
  final workflow = r['workflow'];
  if (workflow is Map && workflow['holder'] is Map) {
    return Map<String, dynamic>.from(workflow['holder'] as Map)['name']
            ?.toString() ??
        'Awaiting assignment';
  }
  return 'Awaiting assignment';
}

String stockComment(dynamic value) {
  try {
    final parsed = jsonDecode(value.toString());
    return parsed is Map ? parsed['text']?.toString() ?? '' : value.toString();
  } catch (_) {
    return value?.toString() ?? '';
  }
}

class StockRequestsScreen extends ConsumerStatefulWidget {
  const StockRequestsScreen(
      {this.requestId, this.purpose, this.view, this.status, super.key});
  final String? view, status;
  final String? requestId;
  final String? purpose;
  @override
  ConsumerState<StockRequestsScreen> createState() => _StockRequestsState();
}

class _StockRequestsState extends ConsumerState<StockRequestsScreen>
    with WidgetsBindingObserver {
  StockMap? _options;
  StockMap? _detail;
  List<StockMap> _rows = [];
  List<QueuedOp> _queued = [];
  StockMap _counts = {};
  String _view = 'mine',
      _purpose = '',
      _status = '',
      _search = '',
      _sort = 'newest';
  String? _selected, _error;
  bool _loading = false;
  int _page = 1, _total = 0;
  String _listLocation() => Uri(path: '/stock-requests', queryParameters: {
        if (_purpose.isNotEmpty) 'purpose': _purpose,
        if (_view != 'mine') 'view': _view,
        if (_status.isNotEmpty) 'status': _status,
      }).toString();
  String _detailLocation(String id) =>
      Uri(path: '/stock-requests', queryParameters: {
        'request': id,
        if (_purpose.isNotEmpty) 'purpose': _purpose,
        if (_view != 'mine') 'view': _view,
        if (_status.isNotEmpty) 'status': _status,
      }).toString();
  void _back() {
    final router = GoRouter.maybeOf(context);
    if (_selected != null) {
      if (router?.canPop() == true) {
        router!.pop();
      } else if (router != null) {
        router.go(_listLocation());
      } else {
        setState(() {
          _selected = null;
          _detail = null;
        });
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
    WidgetsBinding.instance.addObserver(this);
    _selected = widget.requestId;
    _purpose = widget.purpose ?? '';
    _view = widget.view ?? 'mine';
    _status = widget.status ?? '';
    _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didUpdateWidget(covariant StockRequestsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.requestId != widget.requestId) {
      _selected = widget.requestId;
      _load();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _load();
  }

  String get _cacheKey {
    final u = ref.read(authNotifierProvider).valueOrNull?.user;
    return 'stock_request_options_${u?.tenantId}_${u?.id}';
  }

  Future<void> _load() async {
    if (_loading || !mounted) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final queue = await ref.read(offlineQueueProvider.future);
      final queued = (await queue.peek(includeFailed: true, limit: 1000))
          .where((q) => q.endpoint == '/stock-requests')
          .toList();
      if (mounted) setState(() => _queued = queued);
      final dio = ref.read(apiClientProvider);
      final options = Map<String, dynamic>.from(
          (await dio.get<dynamic>('/stock-requests/options')).data as Map);
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_cacheKey, jsonEncode(options));
      final response =
          await dio.get<dynamic>('/stock-requests', queryParameters: {
        'view': _view,
        'page': _page,
        'sort': _sort,
        if (_purpose.isNotEmpty) 'purpose': _purpose,
        if (_status.isNotEmpty) 'status': _status,
        if (_search.isNotEmpty) 'q': _search
      });
      final data = Map<String, dynamic>.from(response.data as Map);
      final detail = _selected == null
          ? null
          : Map<String, dynamic>.from(
              (await dio.get<dynamic>('/stock-requests/$_selected')).data
                  as Map);
      if (mounted)
        setState(() {
          _options = options;
          _rows = stockRows(data['items']);
          _counts = Map<String, dynamic>.from(data['counts'] as Map);
          _total = data['total'] as int;
          _detail = detail;
        });
    } catch (error) {
      if (!mounted) return;
      if (error is DioException && error.response == null) {
        final cached =
            (await SharedPreferences.getInstance()).getString(_cacheKey);
        if (cached != null && mounted)
          setState(() =>
              _options = Map<String, dynamic>.from(jsonDecode(cached) as Map));
      } else {
        _options = null;
        _rows = [];
        _detail = null;
      }
      if (mounted)
        setState(() {
          _error = ApiFailure.from(error).userMessage;
          _detail = null;
        });
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _form({StockMap? initial, bool copy = false}) async {
    if (_options == null) return;
    // A modal sheet, not a pushed screen — see StockRequestFormSheet's own
    // note for why (matches AddDoctorSheet/AddChemistSheet and fixes the
    // keyboard covering a focused field a second Scaffold caused here).
    final id = await StockRequestFormSheet.show(context,
        options: _options!, initial: initial, copy: copy, purpose: _purpose);
    if (!mounted) return;
    if (id != null && id != 'queued' && id != 'draft') _selected = id;
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(syncNotifierProvider, (previous, next) {
      if (next.lastSync != previous?.lastSync && next.lastSync != null) _load();
    });
    final options = _options;
    return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _back();
        },
        child: Scaffold(
          // The shell (AppShell) already resizes for the keyboard. This nested
          // Scaffold resizing again subtracted the keyboard height a second
          // time, leaving a blank band that size below the search field here.
          resizeToAvoidBottomInset: false,
          floatingActionButton:
              _selected == null && options?['canWrite'] == true
                  ? FloatingActionButton.extended(
                      onPressed: () => _form(),
                      icon: const Icon(Icons.add_box_outlined),
                      label: const Text('Request stock'))
                  : null,
          body: RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                  padding: const EdgeInsets.all(AppSpacing.lg),
                  children: [
                    if (_selected != null)
                      PrButton('Back to requests',
                          variant: PrButtonVariant.ghost, onPressed: _back),
                    if (_error != null)
                      Padding(
                          padding: const EdgeInsets.only(bottom: AppSpacing.md),
                          child: Text(_error!,
                              style: const TextStyle(color: AppColors.danger))),
                    if (_loading) const SkeletonCard(),
                    if (_detail != null && options != null)
                      StockRequestDetail(
                        key: ValueKey(
                            '${_detail!['id']}:${_detail!['version']}'),
                        request: _detail!,
                        options: options,
                        onSaved: (updated) async {
                          // Every action endpoint already returns the authoritative detail.
                          // Paint that response first so a reassignment cannot keep showing
                          // the previous owner while the list/options refresh is in flight.
                          if (mounted) setState(() => _detail = updated);
                          await _load();
                        },
                        onEdit: (copy) => _form(initial: _detail, copy: copy),
                      ),
                    if (_selected == null) ...[
                      Wrap(
                          spacing: AppSpacing.sm,
                          runSpacing: AppSpacing.sm,
                          children: [
                            if (options?['canConfigure'] == true)
                              PrButton('Routing settings',
                                  variant: PrButtonVariant.secondary,
                                  onPressed: () async {
                                await Navigator.of(context).push(
                                    MaterialPageRoute<void>(
                                        builder: (_) => StockRoutingScreen(
                                            options: options!)));
                                await _load();
                              }),
                          ]),
                      const SizedBox(height: AppSpacing.md),
                      Wrap(
                          spacing: AppSpacing.sm,
                          children: [
                            'mine',
                            'assigned',
                            'fulfilment',
                            if (options?['canFulfil'] == true) 'catalogue',
                            'history',
                            if (options?['canConfigure'] == true) 'resolution'
                          ]
                              .map((v) => ChoiceChip(
                                  label: Text(
                                      '${stockLabel(v)} (${_counts[v] ?? 0})'),
                                  selected: _view == v,
                                  onSelected: (_) {
                                    setState(() {
                                      _view = v;
                                      _page = 1;
                                    });
                                    _load();
                                  }))
                              .toList()),
                      const SizedBox(height: AppSpacing.md),
                      TextField(
                          decoration: const InputDecoration(
                              labelText: 'Search request reference',
                              prefixIcon: Icon(Icons.search)),
                          onSubmitted: (v) {
                            _search = v;
                            _page = 1;
                            _load();
                          }),
                      const SizedBox(height: AppSpacing.sm),
                      StockSelect(
                          label: 'Purpose',
                          value: _purpose,
                          items: const {
                            '': 'All purposes',
                            'sample': 'Sample replenishment',
                            'company': 'Company inventory'
                          },
                          onChanged: (v) {
                            setState(() {
                              _purpose = v;
                              _page = 1;
                            });
                            _load();
                          }),
                      const SizedBox(height: AppSpacing.sm),
                      StockSelect(
                          label: 'Status',
                          value: _status,
                          items: {
                            '': 'All statuses',
                            for (final v in [
                              'draft',
                              'pending',
                              'returned',
                              'approved',
                              'waiting_for_stock',
                              'allocated',
                              'dispatched',
                              'partially_received',
                              'received',
                              'discrepancy',
                              'rejected',
                              'withdrawn',
                              'closed_with_shortfall'
                            ])
                              v: stockLabel(v)
                          },
                          onChanged: (v) {
                            setState(() {
                              _status = v;
                              _page = 1;
                            });
                            _load();
                          }),
                      const SizedBox(height: AppSpacing.sm),
                      StockSelect(
                          label: 'Sort',
                          value: _sort,
                          items: const {
                            'newest': 'Newest first',
                            'oldest': 'Oldest first'
                          },
                          onChanged: (v) {
                            setState(() {
                              _sort = v;
                              _page = 1;
                            });
                            _load();
                          }),
                      const SizedBox(height: AppSpacing.md),
                      for (final q in _queued)
                        Padding(
                            padding:
                                const EdgeInsets.only(bottom: AppSpacing.sm),
                            child: PrCard(
                                child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                  Text(
                                      q.status == 'failed' ||
                                              q.status == 'conflict'
                                          ? 'Submission needs attention'
                                          : 'Waiting to sync',
                                      style: AppTextStyles.headingSm),
                                  Text(q.payload['reason']?.toString() ??
                                      'Stock request'),
                                  if (q.lastError != null) Text(q.lastError!)
                                ]))),
                      if (!_loading && _rows.isEmpty)
                        const EmptyStateView(
                            icon: Icons.inventory_2_outlined,
                            title: 'No stock requests',
                            description:
                                'Requests for this queue appear here. Use Request stock to raise a shortage.'),
                      for (final r in _rows)
                        Padding(
                            padding:
                                const EdgeInsets.only(bottom: AppSpacing.md),
                            child: PrCard(
                                onTap: () => context
                                    .push(_detailLocation(r['id'] as String)),
                                child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(r['reference'].toString(),
                                          style: AppTextStyles.headingSm),
                                      const SizedBox(height: AppSpacing.sm),
                                      PrBadge(stockState(r),
                                          tone: r['fulfilmentStatus'] ==
                                                  'received'
                                              ? PrBadgeTone.success
                                              : PrBadgeTone.info),
                                      const SizedBox(height: AppSpacing.sm),
                                      Text(
                                          '${stockLabel(r['purpose'])} · ${r['territoryName']}'),
                                      Text(
                                          stockRows(r['lines'])
                                              .map((l) => l['name'])
                                              .join(', '),
                                          maxLines: 2,
                                          overflow: TextOverflow.ellipsis),
                                      Text(
                                          'Needed ${stockDate(r['neededBy'])} · ${stockLabel(r['priority'])}',
                                          style: AppTextStyles.bodySm),
                                      Text('Pending with: ${stockHolder(r)}',
                                          style: AppTextStyles.bodySm),
                                    ]))),
                      Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            PrButton('Previous',
                                variant: PrButtonVariant.ghost,
                                onPressed: _page <= 1
                                    ? null
                                    : () {
                                        _page--;
                                        _load();
                                      }),
                            Text('Page $_page'),
                            PrButton('Next',
                                variant: PrButtonVariant.ghost,
                                onPressed: _page * 30 >= _total
                                    ? null
                                    : () {
                                        _page++;
                                        _load();
                                      })
                          ]),
                    ],
                  ])),
        ));
  }
}

class StockSelect extends StatelessWidget {
  const StockSelect(
      {required this.label,
      required this.value,
      required this.items,
      required this.onChanged,
      super.key});
  final String label, value;
  final Map<String, String> items;
  final ValueChanged<String> onChanged;
  @override
  Widget build(BuildContext context) => DropdownButtonFormField<String>(
        key: ValueKey('$label:$value:${items.keys.join(',')}'),
        initialValue: items.containsKey(value) ? value : null,
        isExpanded: true,
        decoration: InputDecoration(labelText: label),
        items: items.entries
            .map((e) => DropdownMenuItem(
                value: e.key,
                child: Text(e.value, overflow: TextOverflow.ellipsis)))
            .toList(),
        onChanged: (v) {
          if (v != null) onChanged(v);
        },
      );
}

class StockRequestDetail extends ConsumerStatefulWidget {
  const StockRequestDetail(
      {required this.request,
      required this.options,
      required this.onSaved,
      required this.onEdit,
      super.key});
  final StockMap request, options;
  final Future<void> Function(StockMap updated) onSaved;
  final ValueChanged<bool> onEdit;
  @override
  ConsumerState<StockRequestDetail> createState() => _StockRequestDetailState();
}

class _StockRequestDetailState extends ConsumerState<StockRequestDetail> {
  String _action = '',
      _product = '',
      _batch = '',
      _movement = '',
      _owner = '',
      _stage = 'manager',
      _resolution = 'return';
  String _resolveLine = '', _catalogMode = 'link', _existingProduct = '';
  String _mutationId = const Uuid().v4(), _fingerprint = '';
  final _comment = TextEditingController(),
      _qty = TextEditingController(text: '1'),
      _tracking = TextEditingController(),
      _batchNo = TextEditingController(),
      _expiry = TextEditingController(),
      _expected = TextEditingController(),
      _setupMrp = TextEditingController(),
      _setupPrincipal = TextEditingController();
  final Map<String, TextEditingController> _approved = {};
  List<StockMap> _batches = [];
  bool _overrideFefo = false;
  String? _error;
  bool _busy = false;
  bool get _commentRequired => stockRequestCommentRequired(
        _action,
        overrideFefo: _overrideFefo,
      );
  bool get _commentValid =>
      validateStockRequestActionComment(
        _action,
        _comment.text,
        overrideFefo: _overrideFefo,
      ) ==
      null;
  @override
  void initState() {
    super.initState();
    final lines = stockRows(widget.request['lines']);
    _product = lines
            .where((line) => line['productId'] != null)
            .firstOrNull?['productId'] as String? ??
        '';
    _resolveLine = lines
            .where((line) => line['productId'] == null)
            .firstOrNull?['lineId'] as String? ??
        '';
    _stage = widget.request['stage'] as String;
    for (final l in lines) {
      _approved[(l['lineId'] ?? l['productId']) as String] =
          TextEditingController(text: '${l['requested']}');
    }
  }

  @override
  void dispose() {
    for (final c in [
      _comment,
      _qty,
      _tracking,
      _batchNo,
      _expiry,
      _expected,
      _setupMrp,
      _setupPrincipal,
      ..._approved.values
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _loadBatches() async {
    try {
      final r = await ref.read(apiClientProvider).get<dynamic>(
          '/stock-requests/batches',
          queryParameters: {'productId': _product});
      if (mounted) setState(() => _batches = stockRows(r.data['items']));
    } catch (e) {
      if (mounted) setState(() => _error = ApiFailure.from(e).userMessage);
    }
  }

  Future<void> _act() async {
    if (_busy) return;
    final commentError = validateStockRequestActionComment(
      _action,
      _comment.text,
      overrideFefo: _overrideFefo,
    );
    if (commentError != null) {
      setState(() => _error = commentError);
      return;
    }
    if (_action == 'wait') {
      if (_expected.text.trim().isEmpty) {
        setState(() => _error = 'Date required');
        return;
      }
      final selected = DateTime.tryParse(_expected.text.trim());
      final now = DateTime.now();
      final today = DateTime(now.year, now.month, now.day);
      if (selected == null || !selected.isAfter(today)) {
        setState(() => _error = 'Choose a future date');
        return;
      }
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final input = <String, dynamic>{
      'version': widget.request['version'],
      'comment': _comment.text.trim(),
      if (_product.isNotEmpty) 'productId': _product,
      if (_batch.isNotEmpty) 'batchId': _batch,
      if (_action == 'allocate') 'overrideFefo': _overrideFefo,
      if (_movement.isNotEmpty) 'movementId': _movement,
      if (_owner.isNotEmpty) 'userId': _owner,
      'stage': _stage,
      'resolution': _resolution,
      'tracking': _tracking.text.trim(),
      if (int.tryParse(_qty.text) != null && (int.tryParse(_qty.text) ?? 0) > 0)
        'quantity': int.parse(_qty.text),
      if (_action == 'receive') 'acceptedQty': int.tryParse(_qty.text) ?? -1,
      if (_batchNo.text.isNotEmpty) 'batchNo': _batchNo.text,
      if (_expiry.text.isNotEmpty) 'expiryDate': stockIso(_expiry.text),
      if (_action == 'wait')
        'expectedAt': stockCalendarDate(_expected.text.trim()),
      if (_action == 'approve')
        'quantities': _approved.entries
            .map((e) =>
                {'lineId': e.key, 'quantity': int.tryParse(e.value.text) ?? -1})
            .toList(),
      if (_action == 'resolve_product') 'lineId': _resolveLine,
      if (_action == 'resolve_product' &&
          _catalogMode == 'link' &&
          _existingProduct.isNotEmpty)
        'existingProductId': _existingProduct,
      if (_action == 'resolve_product' && _catalogMode == 'create')
        'createProduct': true,
      if (_action == 'resolve_product' && _catalogMode == 'create')
        'productDetails': {
          'mrp': double.tryParse(_setupMrp.text),
          'principalName': _setupPrincipal.text.trim().isEmpty
              ? null
              : _setupPrincipal.text.trim()
        }
    };
    final fingerprint = jsonEncode({'action': _action, 'input': input});
    if (_fingerprint != fingerprint) {
      _mutationId = const Uuid().v4();
      _fingerprint = fingerprint;
    }
    input['mutationId'] = _mutationId;
    try {
      final response = await ref.read(apiClientProvider).post<dynamic>(
            '/stock-requests/${widget.request['id']}/$_action',
            data: input,
          );
      final updated = Map<String, dynamic>.from(response.data as Map);
      await widget.onSaved(updated);
    } catch (e) {
      if (mounted) setState(() => _error = ApiFailure.from(e).userMessage);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _text(String label, TextEditingController controller,
          {bool number = false}) =>
      Padding(
          padding: const EdgeInsets.only(bottom: AppSpacing.md),
          child: TextField(
              controller: controller,
              keyboardType: number ? TextInputType.number : TextInputType.text,
              decoration: InputDecoration(labelText: label)));
  Future<void> _pickExpectedDate() async {
    final now = DateTime.now();
    final first =
        DateTime(now.year, now.month, now.day).add(const Duration(days: 1));
    final chosen = await showDatePicker(
      context: context,
      initialDate: DateTime.tryParse(_expected.text) ?? first,
      firstDate: first,
      lastDate: DateTime(now.year + 5, 12, 31),
    );
    if (chosen != null && mounted) {
      setState(() {
        _expected.text =
            '${chosen.year.toString().padLeft(4, '0')}-${chosen.month.toString().padLeft(2, '0')}-${chosen.day.toString().padLeft(2, '0')}';
        _error = null;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.request;
    final lines = stockRows(r['lines']);
    final unresolved =
        lines.where((line) => line['productId'] == null).toList();
    final linkedLines =
        lines.where((line) => line['productId'] != null).toList();
    final moves = stockRows(r['movements']);
    final eligibleMoves =
        moves.where((m) => ['release', 'dispatch'].contains(_action)
            ? m['state'] == 'reserved'
            : _action == 'receive'
                ? m['state'] == 'dispatched'
                : m['state'] == 'discrepancy');
    String productName(dynamic id) =>
        lines
            .where((l) => l['productId'] == id)
            .firstOrNull?['name']
            ?.toString() ??
        'Product';
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(r['reference'].toString(), style: AppTextStyles.headingLg),
      Text('${stockState(r)} · ${r['territoryName']}'),
      const SizedBox(height: AppSpacing.md),
      Text(r['reason'].toString()),
      if (r['notes'] != '') Text(r['notes'].toString()),
      Text(
          'Needed ${stockDate(r['neededBy'])} · Expected ${stockDate(r['expectedAt'])}'),
      Text('Pending with: ${stockHolder(r)}'),
      if (r['workflow']?['nextHolder']?['name'] != null)
        Text('Next reviewer: ${r['workflow']['nextHolder']['name']}',
            style: AppTextStyles.bodySm),
      if (r['workflow']?['steps'] is List) ...[
        const SizedBox(height: AppSpacing.md),
        const Text('Request progress', style: AppTextStyles.headingSm),
        for (final step in stockRows(r['workflow']['steps']))
          ListTile(
            dense: true,
            contentPadding: EdgeInsets.zero,
            leading: Icon(
              step['state'] == 'completed'
                  ? Icons.check_circle
                  : step['state'] == 'current'
                      ? Icons.radio_button_checked
                      : step['state'] == 'blocked'
                          ? Icons.error_outline
                          : Icons.radio_button_unchecked,
              color: step['state'] == 'completed'
                  ? AppColors.success
                  : step['state'] == 'current'
                      ? Theme.of(context).colorScheme.primary
                      : step['state'] == 'blocked'
                          ? AppColors.danger
                          : null,
            ),
            title: Text('${step['label']}'),
            subtitle: step['reason'] == null ? null : Text('${step['reason']}'),
          ),
      ],
      if (r['fulfilmentOwnerId'] != null)
        Text(
            'Legacy fulfilment owner: ${stockRows(r['users']).where((u) => u['id'] == r['fulfilmentOwnerId']).map((u) => u['name']).firstOrNull ?? r['fulfilmentOwnerId']} (historical only)',
            style: AppTextStyles.bodySm),
      if (r['resolutionReason'] != null)
        Text(r['resolutionReason'].toString(),
            style: const TextStyle(color: AppColors.danger)),
      for (final l in lines)
        Padding(
            padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
            child: PrCard(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                  Text(l['name'].toString(), style: AppTextStyles.headingSm),
                  Text(l['unit'].toString(), style: AppTextStyles.bodySm),
                  if (l['requestedProduct'] != null)
                    Text(
                        [
                          l['requestedProduct']?['principalName'],
                          l['requestedProduct']?['brand'],
                          l['requestedProduct']?['strength'],
                          l['requestedProduct']?['dosageForm'],
                          l['requestedProduct']?['mrp'] == null
                              ? 'MRP not provided'
                              : 'MRP ${l['requestedProduct']?['mrp']}'
                        ]
                            .where((value) =>
                                value != null && value.toString().isNotEmpty)
                            .join(' · '),
                        style: AppTextStyles.bodySm),
                  if (l['productId'] == null)
                    const Padding(
                        padding: EdgeInsets.symmetric(vertical: AppSpacing.xs),
                        child: PrBadge('Awaiting Product Master',
                            tone: PrBadgeTone.warning)),
                  Text(
                      'Requested ${l['requested']} · Approved ${l['approved']}'),
                  Text(
                      'Reserved ${l['reserved']} · Dispatched ${l['dispatched']}'),
                  Text('Received ${l['received']} · Closed ${l['cancelled']}')
                ]))),
      for (final m in moves)
        Padding(
            padding: const EdgeInsets.symmetric(vertical: AppSpacing.xs),
            child: Text(
                '${productName(m['productId'])} · batch ${m['batch']?['batchNo']} · ${m['quantity']} ${lines.where((l)=>l['productId']==m['productId']).firstOrNull?['unit'] ?? 'units'} · ${stockLabel(m['state'])}\n${m['tracking'] ?? ''}',
                style: AppTextStyles.bodySm)),
      const SizedBox(height: AppSpacing.md),
      Wrap(
          spacing: AppSpacing.sm,
          runSpacing: AppSpacing.sm,
          children: (r['allowedActions'] as List)
              .map((a) => PrButton(
                      a == 'forward' && r['stage'] == 'head'
                          ? 'Endorse and send to final approver'
                          : stockLabel(a),
                      variant: _action == a
                          ? PrButtonVariant.primary
                          : PrButtonVariant.secondary, onPressed: () {
                    if (a == 'edit' || a == 'copy') {
                      widget.onEdit(a == 'copy');
                      return;
                    }
                    setState(() {
                      _action = a.toString();
                      _movement = '';
                      _error = null;
                    });
                    if (_action == 'allocate') _loadBatches();
                  }))
              .toList()),
      if (_action.isNotEmpty)
        Padding(
            padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
            child: PrCard(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                  Text(stockLabel(_action), style: AppTextStyles.headingSm),
                  const SizedBox(height: AppSpacing.md),
                  if (_action == 'approve')
                    for (final l in lines)
                      _text('${l['name']} · max ${l['requested']}',
                          _approved[l['lineId'] ?? l['productId']]!,
                          number: true),
                  if (_action == 'resolve_product') ...[
                    StockSelect(
                        label: 'Requested product',
                        value: _resolveLine,
                        items: {
                          for (final l in unresolved)
                            l['lineId'] as String:
                                '${l['name']} · ${l['requestedProduct']?['category']} · ${ProductUnits.fromJson(Map<String, dynamic>.from(l['requestedProduct'] as Map? ?? {})).singular} · ${stockProposedMrp(l['requestedProduct'])}'
                        },
                        onChanged: (v) => setState(() => _resolveLine = v)),
                    const SizedBox(height: AppSpacing.sm),
                    StockSelect(
                        label: 'Product Master action',
                        value: _catalogMode,
                        items: {
                          if (widget.options['canManageProducts'] == true)
                            'create': 'Create zero-stock Product Master record',
                          'link': 'Link an existing product'
                        },
                        onChanged: (v) => setState(() => _catalogMode = v)),
                    const SizedBox(height: AppSpacing.sm),
                    if (_catalogMode == 'link')
                      StockSelect(
                          label: 'Existing product',
                          value: _existingProduct,
                          items: {
                            '': 'Choose matching product',
                            for (final p
                                in stockRows(widget.options['products']))
                              p['id'] as String:
                                  '${p['name']} · ${p['category']} · ${ProductUnits.fromJson(Map<String, dynamic>.from(p)).singular}'
                          },
                          onChanged: (v) =>
                              setState(() => _existingProduct = v))
                    else ...[
                      _text('Confirmed MRP *', _setupMrp, number: true),
                      _text('Confirmed principal / manufacturer',
                          _setupPrincipal),
                      const Text(
                          'MRP is required here because Product Master cannot be created without it.',
                          style: AppTextStyles.bodySm)
                    ],
                  ],
                  if (['allocate', 'warehouse_receive'].contains(_action))
                    StockSelect(
                        label: 'Product',
                        value: _product,
                        items: {
                          for (final l in linkedLines)
                            l['productId'] as String: l['name'] as String
                        },
                        onChanged: (v) {
                          setState(() {
                            _product = v;
                            _batch = '';
                          });
                          if (_action == 'allocate') _loadBatches();
                        }),
                  if (_action == 'allocate') ...[
                    StockSelect(
                        label: 'Batch allocation',
                        value: _batch,
                        items: {
                          '': 'Automatic FEFO — split if required',
                          for (final b in _batches)
                            b['id'] as String:
                                '${b['recommended'] == true ? 'Use first · ' : ''}${b['batchNo']} · ${stockDate(b['expiryDate'])} · ${b['availableQty']} free'
                        },
                        onChanged: (v) => setState(() {
                              _batch = v;
                              _overrideFefo = false;
                            })),
                    if (_batch.isNotEmpty &&
                        _batches
                                .where((b) => b['id'] == _batch)
                                .firstOrNull?['recommended'] !=
                            true)
                      CheckboxListTile(
                          contentPadding: EdgeInsets.zero,
                          value: _overrideFefo,
                          title: const Text(
                              'Override FEFO (Full Batch Tracking access and a comment are required)'),
                          onChanged: (v) =>
                              setState(() => _overrideFefo = v == true)),
                  ],
                  if (['release', 'dispatch', 'receive', 'reconcile']
                      .contains(_action))
                    StockSelect(
                        label: 'Reservation / shipment',
                        value: _movement,
                        items: {
                          '': 'Choose movement',
                          for (final m in eligibleMoves)
                            m['id'] as String:
                                '${productName(m['productId'])} · ${m['quantity']} ${lines.where((l)=>l['productId']==m['productId']).firstOrNull?['unit'] ?? 'units'} · ${m['batch']?['batchNo']}'
                        },
                        onChanged: (v) => setState(() {
                              _movement = v;
                              _qty.text = eligibleMoves
                                      .where((m) => m['id'] == v)
                                      .firstOrNull?['quantity']
                                      ?.toString() ??
                                  '0';
                            })),
                  if (['allocate', 'warehouse_receive', 'receive']
                      .contains(_action))
                    _text(
                        _action == 'receive'
                            ? 'Quantity accepted (zero if none)'
                            : 'Quantity (${lines.where((l)=>l['productId']==_product).firstOrNull?['unit'] ?? 'units'})',
                        _qty,
                        number: true),
                  if (_action == 'warehouse_receive') ...[
                    _text('Batch number', _batchNo),
                    _text('Expiry (YYYY-MM-DD)', _expiry),
                    const Text(
                        'Sample stock still needs allocation and dispatch after this receipt.',
                        style: AppTextStyles.bodySm)
                  ],
                  if (['dispatch', 'warehouse_receive'].contains(_action))
                    _text('Delivery / receipt reference', _tracking),
                  if (_action == 'wait')
                    Padding(
                      padding: const EdgeInsets.only(bottom: AppSpacing.md),
                      child: TextField(
                        controller: _expected,
                        readOnly: true,
                        onTap: _pickExpectedDate,
                        decoration: const InputDecoration(
                          labelText: 'Expected supply date *',
                          suffixIcon: Icon(Icons.calendar_month),
                        ),
                      ),
                    ),
                  if (_action == 'reconcile')
                    StockSelect(
                        label: 'Resolve unaccepted units',
                        value: _resolution,
                        items: const {
                          'return': 'Physically returned to warehouse',
                          'write_off': 'Write off lost/damaged units'
                        },
                        onChanged: (v) => setState(() => _resolution = v)),
                  if (_action == 'assign') ...[
                    Text('Currently assigned to ${stockHolder(r)}',
                        style: AppTextStyles.bodySm),
                    const SizedBox(height: AppSpacing.sm),
                    StockSelect(
                        label: 'New owner',
                        value: _owner,
                        items: {
                          '': 'Choose owner',
                          for (final u in stockRows(widget.options['users']))
                            u['id'] as String: u['name'] as String
                        },
                        onChanged: (v) => setState(() => _owner = v)),
                    if (r['status'] == 'pending')
                      StockSelect(
                          label: 'Stage (override is audited)',
                          value: _stage,
                          items: const {
                            'manager': 'Manager',
                            'head': 'Headquarter head',
                            'central': 'Final approver'
                          },
                          onChanged: (v) => setState(() => _stage = v)),
                  ],
                  const SizedBox(height: AppSpacing.md),
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.md),
                    child: TextField(
                      controller: _comment,
                      minLines: 1,
                      maxLines: 3,
                      onChanged: (_) => setState(() => _error = null),
                      decoration: InputDecoration(
                        labelText: _commentRequired
                            ? 'Comment / reason *'
                            : 'Comment / reason (optional)',
                        helperText: _commentRequired
                            ? 'Required · minimum 2 characters'
                            : null,
                      ),
                    ),
                  ),
                  if (_error != null)
                    Text(_error!,
                        style: const TextStyle(color: AppColors.danger)),
                  PrButton('Confirm: ${stockLabel(_action)}',
                      loading: _busy, onPressed: _commentValid ? _act : null),
                ]))),
      const SizedBox(height: AppSpacing.md),
      Text('Request history · revision ${r['revision']}',
          style: AppTextStyles.headingSm),
      for (final h in stockRows(r['history']))
        ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.history),
            title: Text('${stockLabel(h['action'])} · ${h['actorName']}'),
            subtitle: Text(
                '${h['createdAt']}\n${stockComment(h['detail']?['text'])}')),
    ]);
  }
}

class StockRoutingScreen extends ConsumerStatefulWidget {
  const StockRoutingScreen({required this.options, super.key});
  final StockMap options;
  @override
  ConsumerState<StockRoutingScreen> createState() => _StockRoutingState();
}

class _StockRoutingState extends ConsumerState<StockRoutingScreen> {
  String _purpose = 'sample', _territory = '', _head = '', _central = '';
  bool _enabled = false, _busy = false;
  int _version = 0;
  String? _error;
  final _comment = TextEditingController();
  @override
  void initState() {
    super.initState();
    _territory = stockRows(widget.options['territories']).firstOrNull?['id']
            as String? ??
        '';
    _resolve();
  }

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  void _resolve() {
    final p = stockRows(widget.options['policies'])
        .where((p) =>
            p['scopeKey'] ==
            '$_purpose:${_territory.isEmpty ? 'company' : _territory}')
        .firstOrNull;
    _head = p?['headId'] as String? ??
        stockRows(widget.options['territories'])
            .where((t) => t['id'] == _territory)
            .firstOrNull?['managerId'] as String? ??
        '';
    _central = p?['centralId'] as String? ?? '';
    _enabled = p?['enabled'] == true;
    _version = p?['version'] as int? ?? 0;
  }

  Future<void> _save() async {
    if (_comment.text.trim().length < 2) {
      setState(() => _error = 'Reason is required (at least 2 characters).');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(apiClientProvider)
          .put<dynamic>('/stock-requests/policy', data: {
        'purpose': _purpose,
        'territoryId': _territory.isEmpty ? null : _territory,
        'headId': _head.isEmpty ? null : _head,
        'centralId': _central,
        'enabled': _enabled,
        'version': _version,
        'comment': _comment.text.trim()
      });
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) setState(() => _error = ApiFailure.from(e).userMessage);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final users = {
      '': 'Choose person',
      for (final u in stockRows(widget.options['users']))
        u['id'] as String: '${u['name']} · ${u['role']}'
    };
    return Scaffold(
        appBar: AppBar(title: const Text('Stock request routing')),
        // Pushed from the shell-nested list screen, so it renders under the same
        // AppShell Scaffold and inherits its resize. Opting out here too avoids
        // the same blank band under the Comment field below.
        resizeToAvoidBottomInset: false,
        body: ListView(padding: const EdgeInsets.all(AppSpacing.lg), children: [
          const Text(
              'Reporting managers endorse to the Headquarter head. The named final approver decides before stock is released.'),
          const SizedBox(height: AppSpacing.md),
          StockSelect(
              label: 'Purpose',
              value: _purpose,
              items: const {
                'sample': 'Samples',
                'company': 'Company inventory'
              },
              onChanged: (v) => setState(() {
                    _purpose = v;
                    _resolve();
                  })),
          const SizedBox(height: AppSpacing.md),
          StockSelect(
              label: 'Headquarter',
              value: _territory,
              items: {
                '': 'Company-wide (company inventory only)',
                for (final t in stockRows(widget.options['territories']))
                  t['id'] as String: t['name'] as String
              },
              onChanged: (v) => setState(() {
                    _territory = v;
                    _resolve();
                  })),
          const SizedBox(height: AppSpacing.md),
          StockSelect(
              label: 'Headquarter head',
              value: _head,
              items: users,
              onChanged: (v) => setState(() => _head = v)),
          const SizedBox(height: AppSpacing.md),
          StockSelect(
              label: 'Final approver *',
              value: _central,
              items: users,
              onChanged: (v) => setState(() => _central = v)),
          const SizedBox(height: AppSpacing.md),
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text(
                'Fulfilment department — configured in HRMS integration'),
            for (final d
                in stockRows(widget.options['fulfilmentDepartments'])) ...[
              Text(
                  '${d['name']} · ${d['activeMembers']} active Avenza members'),
              if (d['hrmsActiveEmployees'] != null)
                Text('${d['hrmsActiveEmployees']} active employees in HRMS',
                    style: AppTextStyles.bodySm),
              if (d['syncRequired'] == true)
                const Text(
                    'Employee sync required. Save HRMS settings, then run Sync employees now.',
                    style: TextStyle(color: AppColors.warning)),
              if ((d['inactiveMembers'] as num? ?? 0) > 0)
                Text(
                    '${d['inactiveMembers']} synchronized members are locked/inactive in Avenza.',
                    style: const TextStyle(color: AppColors.warning))
            ],
            if (stockRows(widget.options['fulfilmentDepartments']).isEmpty)
              const Text(
                  'No store department configured. Administrator action required.'),
            if (stockRows(widget.options['fulfilmentDepartments']).any((d) =>
                d['activeMembers'] == 0 &&
                d['syncRequired'] != true &&
                (d['inactiveMembers'] as num? ?? 0) == 0))
              const Text(
                  'No active synchronized member is available. Check the HRMS sync result.',
                  style: TextStyle(color: AppColors.warning)),
            if (widget.options['fulfilmentDepartmentStatus'] is Map &&
                widget.options['fulfilmentDepartmentStatus']
                        ['lastSyncStatus'] !=
                    null &&
                widget.options['fulfilmentDepartmentStatus']
                        ['lastSyncStatus'] !=
                    'ok')
              Text(
                  'Last sync ${widget.options['fulfilmentDepartmentStatus']['lastSyncStatus']}: ${widget.options['fulfilmentDepartmentStatus']['lastSyncError'] ?? 'review the HRMS integration log'}',
                  style: const TextStyle(color: AppColors.danger))
          ]),
          SwitchListTile(
              title: const Text('Enable route'),
              value: _enabled,
              onChanged: (v) => setState(() => _enabled = v)),
          TextField(
              controller: _comment,
              onChanged: (_) => setState(() => _error = null),
              decoration: const InputDecoration(
                  labelText: 'Reason for configuration change *',
                  helperText: 'Required · minimum 2 characters')),
          const SizedBox(height: AppSpacing.md),
          if (_error != null)
            Text(_error!, style: const TextStyle(color: AppColors.danger)),
          PrButton('Save routing',
              loading: _busy,
              onPressed: _comment.text.trim().length >= 2 ? _save : null),
        ]));
  }
}
