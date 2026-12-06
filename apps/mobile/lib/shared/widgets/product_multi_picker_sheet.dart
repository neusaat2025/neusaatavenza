import 'package:flutter/material.dart';

import '../../core/api/doctor_inventory_api.dart';
import '../../core/theme/tokens.dart';
import '../sheet_insets.dart';

typedef ProductPriceReader = double? Function(ProductSummary product);

Future<List<ProductSummary>?> showProductMultiPickerSheet(
  BuildContext context, {
  required List<ProductSummary> products,
  required Set<String> selectedIds,
  required String priceLabel,
  required ProductPriceReader priceOf,
  bool showCompanyStock = false,
}) {
  return showModalBottomSheet<List<ProductSummary>>(
    context: context,
    useRootNavigator: true,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => _ProductMultiPickerSheet(
      products: products,
      selectedIds: selectedIds,
      priceLabel: priceLabel,
      priceOf: priceOf,
      showCompanyStock: showCompanyStock,
    ),
  );
}

class _ProductMultiPickerSheet extends StatefulWidget {
  const _ProductMultiPickerSheet({
    required this.products,
    required this.selectedIds,
    required this.priceLabel,
    required this.priceOf,
    required this.showCompanyStock,
  });

  final List<ProductSummary> products;
  final Set<String> selectedIds;
  final String priceLabel;
  final ProductPriceReader priceOf;
  final bool showCompanyStock;

  @override
  State<_ProductMultiPickerSheet> createState() => _ProductMultiPickerSheetState();
}

class _ProductMultiPickerSheetState extends State<_ProductMultiPickerSheet> {
  late final Set<String> _selected = {...widget.selectedIds};
  final _search = TextEditingController();
  String _category = 'all';

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  List<String> get _categories => widget.products
      .map((product) => product.category.trim())
      .where((category) => category.isNotEmpty)
      .toSet()
      .toList()
    ..sort();

  List<ProductSummary> get _visible {
    final query = _search.text.trim().toLowerCase();
    return widget.products.where((product) {
      final categoryMatches = _category == 'all' || product.category == _category;
      final queryMatches = query.isEmpty ||
          product.name.toLowerCase().contains(query) ||
          product.category.toLowerCase().contains(query);
      return categoryMatches && queryMatches;
    }).toList();
  }

  void _toggleAllVisible() {
    final orderable = _visible.where((product) => widget.priceOf(product) != null).toList();
    final allSelected = orderable.isNotEmpty && orderable.every((product) => _selected.contains(product.id));
    setState(() {
      for (final product in orderable) {
        if (allSelected) {
          _selected.remove(product.id);
        } else {
          _selected.add(product.id);
        }
      }
    });
  }

  void _apply() {
    Navigator.of(context).pop(
      widget.products.where((product) => _selected.contains(product.id)).toList(),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final visible = _visible;
    final orderable = visible.where((product) => widget.priceOf(product) != null).toList();
    final allSelected = orderable.isNotEmpty && orderable.every((product) => _selected.contains(product.id));

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.92,
      maxChildSize: 0.97,
      minChildSize: 0.65,
      builder: (context, scrollController) => Material(
        color: theme.colorScheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 8, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('Select products', style: AppTextStyles.headingMd),
                        Text('Choose several products and add them together.',
                            style: AppTextStyles.bodySm.copyWith(color: muted)),
                      ],
                    ),
                  ),
                  IconButton(
                    tooltip: 'Close',
                    onPressed: () => Navigator.of(context).pop(),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
              child: TextField(
                controller: _search,
                autofocus: true,
                decoration: const InputDecoration(
                  hintText: 'Search product or category',
                  prefixIcon: Icon(Icons.search),
                ),
                onChanged: (_) => setState(() {}),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _category,
                      isExpanded: true,
                      decoration: const InputDecoration(labelText: 'Category', isDense: true),
                      items: [
                        const DropdownMenuItem(value: 'all', child: Text('All categories')),
                        for (final category in _categories)
                          DropdownMenuItem(value: category, child: Text(category)),
                      ],
                      onChanged: (value) => setState(() => _category = value ?? 'all'),
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  TextButton(
                    onPressed: orderable.isEmpty ? null : _toggleAllVisible,
                    child: Text(allSelected ? 'Clear filtered' : 'Select all filtered'),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            Expanded(
              child: visible.isEmpty
                  ? Center(child: Text('No products match this search.', style: AppTextStyles.bodySm.copyWith(color: muted)))
                  : ListView.separated(
                      controller: scrollController,
                      padding: EdgeInsets.zero,
                      itemCount: visible.length,
                      separatorBuilder: (_, __) => const Divider(height: 1, indent: 56),
                      itemBuilder: (context, index) {
                        final product = visible[index];
                        final price = widget.priceOf(product);
                        final disabled = price == null;
                        return CheckboxListTile(
                          value: _selected.contains(product.id),
                          enabled: !disabled,
                          controlAffinity: ListTileControlAffinity.leading,
                          title: Text(product.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                          subtitle: Text(
                            '${product.category.isEmpty ? 'Uncategorised' : product.category}'
                            '${widget.showCompanyStock ? ' · ${product.units.quantity(product.stock)} in stock' : ''}'
                            '${product.units.contents.isNotEmpty ? '\n${product.units.contents}' : ''}'
                            '${product.units.setupNeeded ? '\nUnit setup needed' : ''}',
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                          ),
                          secondary: ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 104),
                            child: Text(
                              disabled ? '${widget.priceLabel} missing' : '${widget.priceLabel} ${price.toStringAsFixed(2)} per ${product.units.singular}',
                              textAlign: TextAlign.end,
                              style: AppTextStyles.labelSm.copyWith(
                                color: disabled ? AppColors.danger : theme.colorScheme.onSurface,
                              ),
                            ),
                          ),
                          onChanged: disabled
                              ? null
                              : (checked) => setState(() {
                                    if (checked == true) {
                                      _selected.add(product.id);
                                    } else {
                                      _selected.remove(product.id);
                                    }
                                  }),
                        );
                      },
                    ),
            ),
            Container(
              padding: EdgeInsets.fromLTRB(16, 10, 16, 10 + sheetBottomInset(context)),
              decoration: BoxDecoration(
                color: theme.colorScheme.surface,
                border: Border(top: BorderSide(color: theme.dividerColor)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text('${_selected.length} product${_selected.length == 1 ? '' : 's'} selected',
                        style: AppTextStyles.labelMd),
                  ),
                  FilledButton.icon(
                    onPressed: _apply,
                    icon: const Icon(Icons.playlist_add_check),
                    label: const Text('Apply selection'),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
