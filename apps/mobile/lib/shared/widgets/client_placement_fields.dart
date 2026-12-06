import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/org_api.dart';
import '../../core/theme/tokens.dart';
import '../sheet_insets.dart';

typedef PlacementJson = Map<String, dynamic>?;

Map<String, dynamic>? _unit(Map<String, dynamic>? placement, String key) {
  final value = placement?[key];
  return value is Map ? Map<String, dynamic>.from(value) : null;
}

String _unitName(Map<String, dynamic>? unit) => unit?['name']?.toString() ?? '';
String? _unitId(Map<String, dynamic>? unit) => unit?['id']?.toString();

class ClientPlacementFields extends ConsumerWidget {
  const ClientPlacementFields({
    required this.territoryId,
    required this.value,
    required this.onChanged,
    this.deferred = false,
    super.key,
  });

  final String? territoryId;
  final PlacementJson value;
  final ValueChanged<PlacementJson> onChanged;
  final bool deferred;

  Future<Map<String, dynamic>?> _pick(
    BuildContext context,
    WidgetRef ref, {
    required String level,
    String? routeId,
  }) {
    return showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _PlacementPickerSheet(
        territoryId: territoryId!,
        level: level,
        routeId: routeId,
        api: ref.read(orgApiProvider),
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final route = _unit(value, 'route');
    final area = _unit(value, 'area');
    final routeEnabled = territoryId != null && territoryId!.isNotEmpty;
    final areaEnabled = routeEnabled && route != null;
    return Column(
      children: [
        _PlacementTile(
          label: 'Route',
          value: _unitName(route),
          enabled: routeEnabled,
          hint: routeEnabled ? 'Optional · search or add' : 'Select a Headquarter first',
          isNew: route != null && _unitId(route) == null,
          deferred: deferred,
          onClear: route == null ? null : () => onChanged(null),
          onTap: !routeEnabled ? null : () async {
            final picked = await _pick(context, ref, level: 'route');
            if (picked != null) onChanged({'route': picked, 'area': null});
          },
        ),
        const SizedBox(height: AppSpacing.md),
        _PlacementTile(
          label: 'Area',
          value: _unitName(area),
          enabled: areaEnabled,
          hint: areaEnabled ? 'Optional · search or add' : 'Select a Route first',
          isNew: area != null && _unitId(area) == null,
          deferred: deferred,
          onClear: area == null ? null : () => onChanged({'route': route, 'area': null}),
          onTap: !areaEnabled ? null : () async {
            final picked = await _pick(context, ref, level: 'area', routeId: _unitId(route));
            if (picked != null) onChanged({'route': route, 'area': picked});
          },
        ),
      ],
    );
  }
}

class _PlacementTile extends StatelessWidget {
  const _PlacementTile({
    required this.label,
    required this.value,
    required this.enabled,
    required this.hint,
    required this.isNew,
    required this.deferred,
    this.onTap,
    this.onClear,
  });
  final String label;
  final String value;
  final bool enabled;
  final String hint;
  final bool isNew;
  final bool deferred;
  final VoidCallback? onTap;
  final VoidCallback? onClear;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(label, style: AppTextStyles.labelSm),
      const SizedBox(height: AppSpacing.xs),
      InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.sm),
        child: InputDecorator(
          decoration: InputDecoration(
            enabled: enabled,
            hintText: hint,
            suffixIcon: onClear == null
                ? const Icon(Icons.expand_more)
                : IconButton(onPressed: onClear, icon: const Icon(Icons.close), tooltip: 'Clear $label'),
          ),
          child: Text(value.isEmpty ? hint : value,
              style: value.isEmpty ? TextStyle(color: Theme.of(context).hintColor) : null),
        ),
      ),
      if (isNew) ...[
        const SizedBox(height: AppSpacing.xs),
        Text(
          'New $label · created ${deferred ? 'after approval' : 'when saved'}',
          style: AppTextStyles.bodySm.copyWith(color: AppColors.warning),
        ),
      ],
    ],
  );
}

class _PlacementPickerSheet extends StatefulWidget {
  const _PlacementPickerSheet({
    required this.territoryId,
    required this.level,
    required this.api,
    this.routeId,
  });
  final String territoryId;
  final String level;
  final String? routeId;
  final OrgApi api;

  @override
  State<_PlacementPickerSheet> createState() => _PlacementPickerSheetState();
}

class _PlacementPickerSheetState extends State<_PlacementPickerSheet> {
  final _search = TextEditingController();
  List<OrgUnit> _items = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() { super.initState(); _load(); }

  @override
  void dispose() { _search.dispose(); super.dispose(); }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    // A custom Route does not have an id until publication. In that case there
    // cannot be existing Areas to query yet, but the user can still type a new
    // Area that will be created beneath the Route in the same transaction.
    if (widget.level == 'area' && (widget.routeId == null || widget.routeId!.isEmpty)) {
      setState(() { _items = const []; _loading = false; });
      return;
    }
    try {
      final items = await widget.api.placementOptions(
        territoryId: widget.territoryId,
        level: widget.level,
        routeId: widget.routeId,
        query: _search.text,
      );
      if (mounted) setState(() { _items = items; _loading = false; });
    } catch (error) {
      if (mounted) setState(() { _error = error.toString(); _loading = false; });
    }
  }

  @override
  Widget build(BuildContext context) {
    final label = widget.level == 'route' ? 'Route' : 'Area';
    final typed = _search.text.trim().replaceAll(RegExp(r'\s+'), ' ');
    final exact = _items.any((item) => item.name.toLowerCase() == typed.toLowerCase());
    return Padding(
      padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * .62,
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.lg),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Choose $label', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _search,
                autofocus: true,
                textCapitalization: TextCapitalization.words,
                decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: 'Search or type a new $label'),
                onChanged: (_) { setState(() {}); _load(); },
              ),
              const SizedBox(height: AppSpacing.sm),
              if (_loading) const LinearProgressIndicator(),
              if (_error != null) Text('Could not load $label options.', style: const TextStyle(color: AppColors.danger)),
              if (typed.length >= 2 && !exact)
                ListTile(
                  leading: const Icon(Icons.add_circle_outline),
                  title: Text('Add “$typed”'),
                  subtitle: const Text('New value'),
                  onTap: () => Navigator.pop(context, {'name': typed}),
                ),
              Expanded(
                child: ListView.builder(
                  itemCount: _items.length,
                  itemBuilder: (_, index) {
                    final item = _items[index];
                    return ListTile(
                      leading: Icon(item.type.icon),
                      title: Text(item.name),
                      subtitle: const Text('Existing'),
                      onTap: () => Navigator.pop(context, {'id': item.id, 'name': item.name}),
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
