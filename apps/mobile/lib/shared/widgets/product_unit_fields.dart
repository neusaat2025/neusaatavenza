import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/api/products_api.dart';
import '../../core/models/product_units.dart';
import '../../core/api/api_failure.dart';
import '../../core/rbac/permissions.dart';

final productUnitCatalogueProvider = FutureProvider<Map<String,dynamic>>((ref) => ref.watch(productsApiProvider).unitCatalogue());

class ProductUnitFields extends ConsumerStatefulWidget {
  const ProductUnitFields({super.key,required this.initial,required this.onChanged});
  final ProductUnits initial;
  final ValueChanged<ProductUnits> onChanged;
  @override
  ConsumerState<ProductUnitFields> createState() => _ProductUnitFieldsState();
}
class _ProductUnitFieldsState extends ConsumerState<ProductUnitFields> {
  final _customSingular = TextEditingController();
  final _customPlural = TextEditingController();
  String _customKind = 'count';
  String? _customError;
  bool _adding = false, _saving = false;
  late String _unit = widget.initial.quantityUnit ?? '';
  late String _contentUnit = widget.initial.contentUnit ?? '';
  late String _form = widget.initial.productForm ?? '';
  late final _content = TextEditingController(text:widget.initial.contentQuantity?.toString() ?? '');
  late final _note = TextEditingController(text:widget.initial.packagingNote ?? '');
  @override
  void dispose() { _content.dispose(); _note.dispose(); _customSingular.dispose(); _customPlural.dispose(); super.dispose(); }
  Future<void> _saveCustom() async {
    if (_customSingular.text.trim().isEmpty || _customPlural.text.trim().isEmpty) {
      setState(() => _customError = 'Enter both singular and plural labels.');
      return;
    }
    setState(() { _saving = true; _customError = null; });
    try {
      await ref.read(productsApiProvider).addUnitCatalogueEntry(kind: _customKind, singular: _customSingular.text.trim(), plural: _customPlural.text.trim());
      if (!mounted) return;
      ref.invalidate(productUnitCatalogueProvider);
      setState(() => _adding = false);
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Catalogue entry added. Select it in the unit or form field.')));
      _customSingular.clear(); _customPlural.clear();
    } catch (error) {
      if (mounted) setState(() => _customError = ApiFailure.from(error).userMessage);
    } finally { if (mounted) setState(() => _saving = false); }
  }
  void changed() => widget.onChanged(ProductUnits(quantityUnit:_unit.isEmpty ? null : _unit,
    contentQuantity:_content.text.isEmpty ? null : double.tryParse(_content.text) ?? 0,
    contentUnit:_contentUnit.isEmpty ? null : _contentUnit,productForm:_form.isEmpty ? null : _form,
    packagingNote:_note.text.isEmpty ? null : _note.text,version:widget.initial.version));
  Widget picker(String label,String value,List<dynamic> entries,ValueChanged<String> onChanged) => Autocomplete<String>(
    initialValue:TextEditingValue(text:value),
    optionsBuilder:(text) => entries.whereType<Map>().where((entry)=>'${entry['code']} ${entry['singular']} ${entry['plural']} ${entry['aliases'] ?? ''}'.toLowerCase().contains(text.text.toLowerCase())).map((entry)=>entry['code'].toString()),
    onSelected:(text) {onChanged(text); changed();},
    fieldViewBuilder:(context,controller,focus,onSubmit) => TextField(controller:controller,focusNode:focus,
      decoration:InputDecoration(labelText:label),onChanged:(text){onChanged(text); changed();}),
  );
  @override
  Widget build(BuildContext context) {
    final catalogue = ref.watch(productUnitCatalogueProvider);
    final data = catalogue.valueOrNull ?? {};
    final canManage = ref.watch(permissionsProvider).valueOrNull?.can('products', AccessLevel.full) ?? false;
    return Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      const Text('Product unit and presentation',style:TextStyle(fontWeight:FontWeight.bold)),
      const SizedBox(height:8),
      const Text('Whole quantities only. All prices are per transaction unit; pack contents do not multiply stock or prices.'),
      if (catalogue.hasError) TextButton(onPressed:()=>ref.invalidate(productUnitCatalogueProvider),child:const Text('Unable to load units. Retry')),
      const SizedBox(height:12),
      picker('Quantity unit *',_unit,data['countUnits'] as List? ?? [],(value)=>_unit=value),
      const SizedBox(height:12),
      TextField(controller:_content,keyboardType:const TextInputType.numberWithOptions(decimal:true),decoration:const InputDecoration(labelText:'Contents per unit',hintText:'e.g. 100'),onChanged:(_)=>changed()),
      const SizedBox(height:12),
      picker('Content unit (required with contents)',_contentUnit,data['contentUnits'] as List? ?? [],(value)=>_contentUnit=value),
      const SizedBox(height:12),
      picker('Product form (optional)',_form,data['forms'] as List? ?? [],(value)=>_form=value),
      const SizedBox(height:12),
      TextField(controller:_note,maxLength:240,decoration:const InputDecoration(labelText:'Packaging note',hintText:'e.g. 10 strips × 10 tablets'),onChanged:(_)=>changed()),
      const Text('Existing balances are never converted. Used products require a separate product entry for a different pack. Review legacy sample-pack limits separately.'),
      if (canManage) TextButton(onPressed: _saving ? null : () => setState(() => _adding = !_adding), child: const Text('Add a custom count unit or form')),
      if (_adding && canManage) ...[
        DropdownButtonFormField<String>(initialValue: _customKind, items: const [DropdownMenuItem(value: 'count', child: Text('Count unit')), DropdownMenuItem(value: 'form', child: Text('Product form'))], onChanged: _saving ? null : (value) => setState(() => _customKind = value ?? 'count')),
        const SizedBox(height: 12),
        TextField(controller: _customSingular, enabled: !_saving, maxLength: 60, decoration: const InputDecoration(labelText: 'Singular label *')),
        const SizedBox(height: 12),
        TextField(controller: _customPlural, enabled: !_saving, maxLength: 60, decoration: const InputDecoration(labelText: 'Plural label *')),
        if (_customError != null) Text(_customError!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
        TextButton(onPressed: _saving ? null : _saveCustom, child: Text(_saving ? 'Saving…' : 'Save catalogue entry')),
      ],
    ]);
  }
}
