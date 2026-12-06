import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';
import '../../core/api/api_failure.dart';
import '../../core/models/product_units.dart';
import '../../core/api/dio_client.dart';
import '../../core/db/offline_queue.dart';
import '../../core/db/sync_notifier.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/product_unit_fields.dart';
import '../../shared/widgets/unsaved_changes_guard.dart';
import '../auth/auth_notifier.dart';
import 'stock_request_validation.dart';
import 'stock_requests_screen.dart' show StockMap, StockSelect, stockCalendarDate, stockDate, stockRows;

/// Raising or editing a stock request — a sheet, not a pushed screen.
///
/// Every other data-entry form in the app (`AddDoctorSheet`, `AddChemistSheet`,
/// the POB create sheet) opens as a modal sheet that slides up from the bottom.
/// This one used to be a full-page `Navigator.push`, which read as a different
/// product from everything around it and, being its own top-level `Scaffold`
/// nested inside the shell, resized for the keyboard a second time on top of
/// the shell's own resize — leaving a blank band under the focused field
/// exactly the keyboard's height. `sheetBottomInset` and the rest of the sheet
/// chrome below is the same fix already applied to every other sheet in the
/// app; see `shared/sheet_insets.dart` for why a Scaffold cannot self-correct
/// here the way it can for a pushed screen.
///
/// Presented through `showAdaptiveSheet`, not a hand-rolled
/// `showModalBottomSheet`: this form is long (product picker, dynamic quantity
/// fields, notes), and the raw call was the exact defect behind two tester
/// reports (TC12, TC20) — a tall sheet ran off the top of the screen with
/// nothing to scroll it back into view, and stretched full-bleed on a tablet
/// instead of sitting in a centred dialog. `showAdaptiveSheet` caps the sheet's
/// height and switches to a dialog at >=600px.
class StockRequestFormSheet extends ConsumerStatefulWidget {
  const StockRequestFormSheet({
    required this.options,
    this.initial,
    this.copy = false,
    this.purpose = '',
    super.key,
  });
  final StockMap options;
  final StockMap? initial;
  final bool copy;
  final String purpose;

  /// Present the sheet and return what `StockRequestForm` used to return from
  /// its pushed route: the new/edited request id, `'draft'`, or `'queued'`.
  static Future<String?> show(
    BuildContext context, {
    required StockMap options,
    StockMap? initial,
    bool copy = false,
    String purpose = '',
  }) =>
      showAdaptiveSheet<String>(
        context: context,
        // Give up drag-to-dismiss — see UnsavedChangesGuard's own note: a drag
        // calls Navigator.pop directly, bypassing any guard.
        guarded: true,
        builder: (_) => StockRequestFormSheet(
          options: options,
          initial: initial,
          copy: copy,
          purpose: purpose,
        ),
      );

  @override
  ConsumerState<StockRequestFormSheet> createState() => _StockRequestFormSheetState();
}

class _StockRequestFormSheetState extends ConsumerState<StockRequestFormSheet> {
  final _reason = TextEditingController(), _notes = TextEditingController(), _needed = TextEditingController();
  final _reasonFocus = FocusNode();
  final Map<String, TextEditingController> _qty = {};
  final Map<String, ProductUnits> _productUnits = {};
  final Map<String, _RequestedProductFields> _requestedProducts = {};
  String _purpose = 'sample', _territory = '', _user = '', _priority = 'normal', _search = '', _route = '';
  String? _error, _reasonError;
  bool _busy = false;
  String _mutationId = const Uuid().v4();
  String _fingerprint = '';

  /// What a controller cannot see — the pickers, and which products are
  /// selected at all.
  ///
  /// Checking a product creates a *new* [TextEditingController] with baseline
  /// text `'1'`, so the controller diff alone never notices a fresh selection
  /// — only a later edit to its quantity. The joined, sorted id list is what
  /// makes ticking a box register as unsaved work on its own; a `List` here
  /// instead of a `String` would not, since Dart's default `List.==` is
  /// identity-based and `read()` returns a new list on every call.
  late final _extras = FormExtras(() => [
        _purpose,
        _territory,
        _user,
        _priority,
        (_qty.keys.toList()..sort()).join(','),
        (_requestedProducts.entries.map((entry) => '${entry.key}:${entry.value.principalId}').toList()..sort()).join(','),
        jsonEncode({for (final entry in _requestedProducts.entries) entry.key: entry.value.units.toJson()}),
      ]);

  String get _draftKey { final u = ref.read(authNotifierProvider).valueOrNull?.user; return 'stock_request_draft_${u?.tenantId}_${u?.id}'; }
  @override void initState() { super.initState();
    final r = widget.initial;
    _purpose = r?['purpose'] as String? ?? (widget.purpose.isEmpty ? 'sample' : widget.purpose);
    _territory = r?['territoryId'] as String? ?? stockRows(widget.options['territories']).firstOrNull?['id'] as String? ?? '';
    _user = r?['requestedForUserId'] as String? ?? widget.options['currentUserId'] as String;
    if (r != null) { _reason.text = r['reason'].toString(); _notes.text = r['notes'].toString(); _needed.text = r['neededBy'] == null ? '' : stockDate(r['neededBy']); _priority = r['priority'].toString(); for (final l in stockRows(r['lines'])) { if (l['productId'] != null) { _qty[l['productId'] as String] = TextEditingController(text: '${l['requested']}'); } else { _requestedProducts[l['lineId'] as String] = _RequestedProductFields.fromLine(l); } } }
    if (r == null) { _restore(); } else { _captureUnits(stockRows(r['lines'])); _preview(); }
  }
  void _captureUnits(List<StockMap> lines) {
    for (final line in lines) {
      if (line['productId'] != null && line['unitSnapshot'] is Map) {
        _productUnits[line['productId'] as String] = ProductUnits.fromJson(Map<String, dynamic>.from(line['unitSnapshot'] as Map));
      }
    }
  }
  @override void dispose() { _reason.dispose(); _reasonFocus.dispose(); _notes.dispose(); _needed.dispose(); for (final c in _qty.values) { c.dispose(); } for (final fields in _requestedProducts.values) { fields.dispose(); } super.dispose(); }
  Future<void> _restore() async {
    final raw = (await SharedPreferences.getInstance()).getString(_draftKey);
    if (raw != null && mounted) { final r = Map<String, dynamic>.from(jsonDecode(raw) as Map); setState(() {
      _captureUnits(stockRows(r['lines']));
      _purpose = r['purpose'] as String; _territory = r['territoryId'] as String? ?? ''; _user = r['requestedForUserId'] as String; _priority = r['priority'] as String; _reason.text = r['reason'] as String; _notes.text = r['notes'] as String; _needed.text = r['neededBy'] == null ? '' : stockDate(r['neededBy']);
      for (final l in stockRows(r['lines'])) { if (l['productId'] != null) { _qty[l['productId'] as String] = TextEditingController(text: '${l['quantity']}'); } else if (l['requestedProduct'] != null) { _requestedProducts[l['lineId'] as String] = _RequestedProductFields.fromDraft(l); } }
    }); }
    await _preview();
  }
  StockMap _payload() => {'purpose': _purpose, 'territoryId': _territory.isEmpty ? null : _territory, 'requestedForUserId': _user, 'priority': _priority, 'reason': _reason.text.trim(), 'notes': _notes.text.trim(), 'neededBy': stockCalendarDate(_needed.text), 'lines': [..._qty.entries.map((e) => {'productId': e.key, 'quantity': int.tryParse(e.value.text) ?? 0, if (_productUnits.containsKey(e.key)) ...{'unitVersion': _productUnits[e.key]!.version, 'unitSnapshot': _productUnits[e.key]!.toJson()}}), ..._requestedProducts.entries.map((e) => {'lineId': e.key, 'requestedProduct': e.value.product, 'quantity': int.tryParse(e.value.quantity.text) ?? 0})]};

  Future<void> _pickNeededBy() async {
    final now = DateTime.now();
    final parsed = DateTime.tryParse(_needed.text);
    final picked = await showDatePicker(context: context, initialDate: parsed ?? now.add(const Duration(days: 3)), firstDate: now, lastDate: DateTime(now.year + 3));
    if (picked == null) return;
    setState(() => _needed.text = '${picked.year.toString().padLeft(4, '0')}-${picked.month.toString().padLeft(2, '0')}-${picked.day.toString().padLeft(2, '0')}');
  }
  Future<void> _preview() async {
    try { final r = await ref.read(apiClientProvider).post<dynamic>('/stock-requests/preview', data: {'purpose': _purpose, 'territoryId': _territory.isEmpty ? null : _territory, 'requestedForUserId': _user});
      if (mounted) setState(() => _route = r.data['resolutionReason']?.toString() ?? stockRows(r.data['people']).map((p) => p['name']).join(' → '));
    } catch (_) { if (mounted) setState(() => _route = 'Review route will be checked when the server accepts your request.'); }
  }
  Future<void> _save(bool submit) async {
    if (_busy) return;
    final editing = widget.initial != null && !widget.copy;
    // A brand-new local draft may be incomplete. Anything sent to the server
    // must meet the same rule the API enforces.
    final reasonError = submit || editing ? validateStockRequestReason(_reason.text) : null;
    if (reasonError != null) {
      setState(() { _reasonError = reasonError; _error = null; });
      _reasonFocus.requestFocus();
      return;
    }
    final invalidRequestedProduct = _requestedProducts.values.any((fields) => fields.name.text.trim().length < 2 || fields.category.text.trim().isEmpty || (fields.mrp.text.trim().isNotEmpty && (double.tryParse(fields.mrp.text) ?? 0) <= 0) || fields.units.setupNeeded || ((fields.units.contentQuantity == null) != (fields.units.contentUnit == null)) || (fields.units.contentQuantity != null && fields.units.contentQuantity! <= 0) || (int.tryParse(fields.quantity.text) ?? 0) <= 0);
    if (_qty.isEmpty && _requestedProducts.isEmpty) { setState(() => _error = 'Select a product or request a new Product Master item.'); return; }
    if (invalidRequestedProduct) { setState(() => _error = 'Complete the new-product name, category, quantity unit and requested quantity. Provide both contents and content unit together. If supplied, MRP must be positive.'); return; }
    setState(() { _busy = true; _error = null; _reasonError = null; });
    final draft = _payload();
    final body = editing ? {'version': widget.initial!['version'], 'draft': draft} : {...draft, 'submit': submit};
    final fingerprint = jsonEncode({'body': body, 'submit': submit});
    if (_fingerprint != fingerprint) { _mutationId = const Uuid().v4(); _fingerprint = fingerprint; }
    body['mutationId'] = _mutationId;
    try {
      if (!submit && !editing) { await (await SharedPreferences.getInstance()).setString(_draftKey, jsonEncode(draft)); if (mounted) Navigator.pop(context, 'draft'); return; }
      final response = await ref.read(apiClientProvider).post<dynamic>(editing ? '/stock-requests/${widget.initial!['id']}/${submit ? 'submit' : 'edit'}' : '/stock-requests', data: body);
      await (await SharedPreferences.getInstance()).remove(_draftKey);
      if (mounted) Navigator.pop(context, response.data['id'] as String);
    } on DioException catch (error) {
      if (error.response == null && !editing && submit) {
        final queue = await ref.read(offlineQueueProvider.future);
        if (!(await queue.peek(includeFailed: true, limit: 1000)).any((q) => q.id == _mutationId)) {
          await queue.enqueue(op: 'stock_request', endpoint: '/stock-requests', method: 'POST', payload: body, module: 'stock_requests', submissionKey: _mutationId);
        }
        await (await SharedPreferences.getInstance()).remove(_draftKey);
        if (mounted) { ref.read(syncNotifierProvider.notifier).sync(); Navigator.pop(context, 'queued'); }
      } else if (mounted) {
        final fieldError = stockRequestFieldError(error.response?.data, 'reason');
        setState(() { _reasonError = fieldError; _error = fieldError == null ? ApiFailure.from(error).userMessage : null; });
        if (fieldError != null) _reasonFocus.requestFocus();
      }
    } catch (error) { if (mounted) setState(() => _error = ApiFailure.from(error).userMessage); }
    finally { if (mounted) setState(() => _busy = false); }
  }
  @override Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final products = stockRows(widget.options['products']);
    final visible = products.where((p) => '${p['name']} ${p['category']}'.toLowerCase().contains(_search.toLowerCase())).toList();
    final isEdit = widget.initial != null && !widget.copy;
    return UnsavedChangesGuard(
      controllers: [_reason, _notes, _needed, ..._qty.values, ..._requestedProducts.values.expand((fields) => fields.controllers)],
      alsoDirty: () => _extras.isDirty,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(20, 16, 20, 20 + sheetBottomInset(context)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Center(
            child: Container(
              width: 40,
              height: 4,
              margin: const EdgeInsets.only(bottom: 12),
              decoration: BoxDecoration(color: theme.dividerColor, borderRadius: BorderRadius.circular(AppRadius.full)),
            ),
          ),
          Text(isEdit ? 'Edit ${widget.initial!['reference']}' : 'Request stock', style: AppTextStyles.headingLg),
          const SizedBox(height: AppSpacing.lg),
          StockSelect(label: 'Purpose', value: _purpose, items: {for (final p in widget.options['purposes'] as List) p.toString(): _purposeLabel(p)}, onChanged: (v) { setState(() => _purpose = v); _preview(); }),
          const SizedBox(height: AppSpacing.md),
          StockSelect(label: 'Headquarter', value: _territory, items: {'': _purpose == 'company' ? 'Company warehouse (central staff)' : 'Select Headquarter', for (final t in stockRows(widget.options['territories'])) t['id'] as String: t['name'] as String}, onChanged: (v) { setState(() => _territory = v); _preview(); }),
          const SizedBox(height: AppSpacing.md),
          StockSelect(label: 'Requested for', value: _user, items: {for (final u in stockRows(widget.options['users'])) u['id'] as String: u['name'] as String}, onChanged: (v) { setState(() => _user = v); _preview(); }),
          const SizedBox(height: AppSpacing.md),
          TextField(controller: _needed, readOnly: true, onTap: _pickNeededBy,
            decoration: InputDecoration(labelText: 'Needed by', suffixIcon: Row(mainAxisSize: MainAxisSize.min, children: [if (_needed.text.isNotEmpty) IconButton(icon: const Icon(Icons.clear), onPressed: () => setState(_needed.clear)), IconButton(icon: const Icon(Icons.calendar_month_outlined), onPressed: _pickNeededBy)]))),
          const SizedBox(height: AppSpacing.md),
          StockSelect(label: 'Priority', value: _priority, items: const {'normal': 'Normal', 'urgent': 'Urgent'}, onChanged: (v) => setState(() => _priority = v)),
          const SizedBox(height: AppSpacing.md),
          TextField(
            controller: _reason,
            focusNode: _reasonFocus,
            maxLines: 3,
            maxLength: 1500,
            onChanged: (_) {
              if (_reasonError == null) return;
              setState(() => _reasonError = validateStockRequestReason(_reason.text));
            },
            decoration: InputDecoration(
              labelText: 'Reason / urgency *',
              helperText: 'Required · enter at least 5 characters.',
              errorText: _reasonError,
            ),
          ),
          TextField(decoration: const InputDecoration(labelText: 'Select products', hintText: 'Search product or category', prefixIcon: Icon(Icons.search)), onChanged: (v) => setState(() => _search = v)),
          PrButton(visible.isNotEmpty && visible.every((p) => _qty.containsKey(p['id'])) ? 'Clear filtered' : 'Select all filtered', variant: PrButtonVariant.ghost, onPressed: () => setState(() { final all = visible.every((p) => _qty.containsKey(p['id'])); for (final p in visible) { final id = p['id'] as String; if (all) { _qty.remove(id)?.dispose(); } else { _qty.putIfAbsent(id, () => TextEditingController(text: '1')); } } })),
          SizedBox(height: 240, child: ListView(children: visible.map((p) => CheckboxListTile(controlAffinity: ListTileControlAffinity.leading, title: Text(p['name'].toString()), subtitle: Text('${ProductUnits.fromJson(p).quantity((p['stock'] as num?) ?? 0)} available · ${ProductUnits.fromJson(p).contents}'), value: _qty.containsKey(p['id']), onChanged: (checked) => setState(() { final id = p['id'] as String; if (checked == true) { _qty[id] = TextEditingController(text: '1'); _productUnits[id] = ProductUnits.fromJson(p); } else { _qty.remove(id)?.dispose(); _productUnits.remove(id); } }))).toList())),
          for (final entry in _qty.entries) Padding(padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm), child: TextField(key: ValueKey(entry.key), controller: entry.value, keyboardType: TextInputType.number, decoration: InputDecoration(labelText: products.where((p) => p['id'] == entry.key).firstOrNull?['name']?.toString() ?? entry.key, helperText: 'Quantity (${(_productUnits[entry.key] ?? const ProductUnits()).plural})'))),
          const SizedBox(height: AppSpacing.md),
          PrCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Text('Product not listed?', style: AppTextStyles.headingSm),
            const Text('Request Product Master setup without adding usable stock.', style: AppTextStyles.bodySm),
            const SizedBox(height: AppSpacing.sm),
            PrButton('Request new product', variant: PrButtonVariant.secondary, icon: const Icon(Icons.add), onPressed: () => setState(() { final id = const Uuid().v4(); _requestedProducts[id] = _RequestedProductFields(name: _search); })),
          ])),
          for (final entry in _requestedProducts.entries) Padding(padding: const EdgeInsets.only(top: AppSpacing.md), child: PrCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Text('New Product Master request', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.name, decoration: const InputDecoration(labelText: 'Proposed product name *')),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.category, decoration: const InputDecoration(labelText: 'Category *')),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.principalName, decoration: const InputDecoration(labelText: 'Principal / manufacturer', hintText: 'Select a suggestion or type a new name'), onChanged: (value) { setState(() {
              final match = stockRows(widget.options['principals']).where((p) => p['name'].toString().toLowerCase() == value.trim().toLowerCase()).firstOrNull;
              entry.value.principalId = match?['id']?.toString() ?? '';
            }); }),
            Wrap(spacing: AppSpacing.xs, children: stockRows(widget.options['principals']).where((p) => p['name'].toString().toLowerCase().contains(entry.value.principalName.text.toLowerCase())).take(5).map((p) => ActionChip(label: Text(p['name'].toString()), onPressed: () => setState(() { entry.value.principalName.text = p['name'].toString(); entry.value.principalId = p['id'].toString(); }))).toList()),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.brand, decoration: const InputDecoration(labelText: 'Brand')),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.strength, decoration: const InputDecoration(labelText: 'Strength')),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.dosageForm, decoration: const InputDecoration(labelText: 'Dosage form')),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.mrp, keyboardType: const TextInputType.numberWithOptions(decimal: true), decoration: const InputDecoration(labelText: 'MRP (optional until Product setup)')),
            const SizedBox(height: AppSpacing.sm),
            ProductUnitFields(key: ValueKey('units-${entry.key}'), initial: entry.value.units, onChanged: (units) => setState(() => entry.value.units = units)),
            const SizedBox(height: AppSpacing.sm),
            TextField(controller: entry.value.quantity, keyboardType: TextInputType.number, decoration: InputDecoration(labelText: 'Requested quantity (${entry.value.units.plural}) *')),
            PrButton('Remove', variant: PrButtonVariant.ghost, onPressed: () => setState(() { _requestedProducts.remove(entry.key)?.dispose(); })),
          ]))),
          const SizedBox(height: AppSpacing.md),
          TextField(controller: _notes, maxLines: 2, decoration: const InputDecoration(labelText: 'Notes / related visit reference')),
          const SizedBox(height: AppSpacing.md),
          Container(padding: const EdgeInsets.all(AppSpacing.md), decoration: BoxDecoration(color: theme.colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(AppRadius.md)), child: Text(_route)),
          const SizedBox(height: AppSpacing.sm),
          const Text('A request does not add usable stock. Availability and permissions are rechecked on submission.', style: AppTextStyles.bodySm),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: AppSpacing.sm), child: Text(_error!, style: const TextStyle(color: AppColors.danger))),
          const SizedBox(height: AppSpacing.lg),
          Row(children: [
            Expanded(child: PrButton('Save draft', variant: PrButtonVariant.secondary, loading: _busy, onPressed: () => _save(false))),
            const SizedBox(width: AppSpacing.sm),
            Expanded(child: PrButton('Submit request', loading: _busy, onPressed: () => _save(true))),
          ]),
        ]),
      ),
    );
  }
}

/// `stockLabel` handles every wire value in the module; this is the one place
/// a purpose needs its longer, explanatory form rather than the terse label
/// used on chips and badges elsewhere.
String _purposeLabel(dynamic value) => switch (value.toString()) {
      'sample' => 'Sample replenishment',
      'company' => 'Company inventory',
      _ => value.toString(),
    };

class _RequestedProductFields {
  ProductUnits units;
  _RequestedProductFields({this.units = const ProductUnits(), String name = '', String category = '', String brand = '', String strength = '', String dosageForm = '', String mrp = '', String packSize = '1', String quantity = '1', this.principalId = '', String principalName = ''})
      : name = TextEditingController(text: name), category = TextEditingController(text: category), brand = TextEditingController(text: brand),
        strength = TextEditingController(text: strength), dosageForm = TextEditingController(text: dosageForm), mrp = TextEditingController(text: mrp),
        packSize = TextEditingController(text: packSize), quantity = TextEditingController(text: quantity), principalName = TextEditingController(text: principalName);

  factory _RequestedProductFields.fromLine(StockMap line) {
    final product = Map<String, dynamic>.from(line['requestedProduct'] as Map? ?? {});
    return _RequestedProductFields(units: ProductUnits.fromJson(product), name: product['name']?.toString() ?? line['name']?.toString() ?? '', category: product['category']?.toString() ?? '',
      brand: product['brand']?.toString() ?? '', strength: product['strength']?.toString() ?? '', dosageForm: product['dosageForm']?.toString() ?? '',
      mrp: product['mrp']?.toString() ?? '', packSize: product['packSize']?.toString() ?? '1', quantity: line['requested']?.toString() ?? '1',
      principalId: product['principalId']?.toString() ?? '', principalName: product['principalName']?.toString() ?? '');
  }

  factory _RequestedProductFields.fromDraft(StockMap line) {
    final product = Map<String, dynamic>.from(line['requestedProduct'] as Map? ?? {});
    return _RequestedProductFields(units: ProductUnits.fromJson(product), name: product['name']?.toString() ?? '', category: product['category']?.toString() ?? '', brand: product['brand']?.toString() ?? '',
      strength: product['strength']?.toString() ?? '', dosageForm: product['dosageForm']?.toString() ?? '', mrp: product['mrp']?.toString() ?? '',
      packSize: product['packSize']?.toString() ?? '1', quantity: line['quantity']?.toString() ?? '1', principalId: product['principalId']?.toString() ?? '', principalName: product['principalName']?.toString() ?? '');
  }

  final TextEditingController name, category, brand, strength, dosageForm, mrp, packSize, quantity, principalName;
  String principalId;
  Iterable<TextEditingController> get controllers => [name, category, brand, strength, dosageForm, mrp, packSize, quantity, principalName];
  StockMap get product => {...units.toJson(), 'name': name.text.trim(), 'category': category.text.trim(), 'mrp': mrp.text.trim().isEmpty ? null : double.tryParse(mrp.text), 'packSize': int.tryParse(packSize.text) ?? 0,
    'principalId': principalId.isEmpty ? null : principalId, 'principalName': principalName.text.trim().isEmpty ? null : principalName.text.trim(), 'brand': brand.text.trim(), 'strength': strength.text.trim(), 'dosageForm': dosageForm.text.trim()};
  void dispose() { for (final controller in controllers) { controller.dispose(); } }
}
