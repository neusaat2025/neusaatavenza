import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';

class ClientPlacementRecord {
  const ClientPlacementRecord({
    this.headquarterId,
    this.headquarterName,
    this.routeId,
    this.routeName,
    this.areaId,
    this.areaName,
  });

  factory ClientPlacementRecord.fromJson(Map<String, dynamic> row) {
    final headquarter = row['headquarter'];
    final placement = row['orgPlacement'];
    final route = placement is Map ? placement['route'] : null;
    final area = placement is Map ? placement['area'] : null;
    return ClientPlacementRecord(
      headquarterId: headquarter is Map ? headquarter['id']?.toString() : row['territoryId']?.toString(),
      headquarterName: headquarter is Map ? headquarter['name']?.toString() : row['territory']?.toString(),
      routeId: route is Map ? route['id']?.toString() : null,
      routeName: route is Map ? route['name']?.toString() : null,
      areaId: area is Map ? area['id']?.toString() : null,
      areaName: area is Map ? area['name']?.toString() : null,
    );
  }

  final String? headquarterId;
  final String? headquarterName;
  final String? routeId;
  final String? routeName;
  final String? areaId;
  final String? areaName;
}

class ClientPlacementFilterValue {
  const ClientPlacementFilterValue({this.headquarterId, this.routeId, this.areaId});
  final String? headquarterId;
  final String? routeId;
  final String? areaId;

  bool get isActive => headquarterId != null || routeId != null || areaId != null;
  int get count => [headquarterId, routeId, areaId].whereType<String>().length;

  bool matches(ClientPlacementRecord record) =>
      (headquarterId == null || record.headquarterId == headquarterId) &&
      (routeId == null || record.routeId == routeId) &&
      (areaId == null || record.areaId == areaId);
}

class ClientPlacementFilterButton extends StatelessWidget {
  const ClientPlacementFilterButton({
    required this.records,
    required this.value,
    required this.onChanged,
    super.key,
  });
  final List<ClientPlacementRecord> records;
  final ClientPlacementFilterValue value;
  final ValueChanged<ClientPlacementFilterValue> onChanged;

  @override
  Widget build(BuildContext context) => Badge(
        isLabelVisible: value.isActive,
        label: Text('${value.count}'),
        child: IconButton.filledTonal(
          tooltip: 'Placement filters',
          icon: const Icon(Icons.account_tree_outlined),
          onPressed: () async {
            final next = await showModalBottomSheet<ClientPlacementFilterValue>(
              context: context,
              useRootNavigator: true,
              isScrollControlled: true,
              useSafeArea: true,
              builder: (_) => _PlacementFilterSheet(records: records, initial: value),
            );
            if (next != null) onChanged(next);
          },
        ),
      );
}

class _PlacementFilterSheet extends StatefulWidget {
  const _PlacementFilterSheet({required this.records, required this.initial});
  final List<ClientPlacementRecord> records;
  final ClientPlacementFilterValue initial;

  @override
  State<_PlacementFilterSheet> createState() => _PlacementFilterSheetState();
}

class _PlacementFilterSheetState extends State<_PlacementFilterSheet> {
  late String? _headquarterId = widget.initial.headquarterId;
  late String? _routeId = widget.initial.routeId;
  late String? _areaId = widget.initial.areaId;

  List<DropdownMenuItem<String>> _items(Iterable<(String?, String?)> raw) {
    final values = <String, String>{};
    for (final item in raw) {
      if ((item.$1 ?? '').isNotEmpty && (item.$2 ?? '').isNotEmpty) values[item.$1!] = item.$2!;
    }
    final entries = values.entries.toList()..sort((a, b) => a.value.compareTo(b.value));
    return entries.map((entry) => DropdownMenuItem(value: entry.key, child: Text(entry.value))).toList();
  }

  @override
  Widget build(BuildContext context) {
    final routes = widget.records.where((row) => row.headquarterId == _headquarterId);
    final areas = routes.where((row) => row.routeId == _routeId);
    final headquarterItems =
        _items(widget.records.map((row) => (row.headquarterId, row.headquarterName)));
    final routeItems = _items(routes.map((row) => (row.routeId, row.routeName)));
    final areaItems = _items(areas.map((row) => (row.areaId, row.areaName)));
    final selectedHeadquarter = headquarterItems.any((item) => item.value == _headquarterId)
        ? _headquarterId
        : null;
    final selectedRoute = routeItems.any((item) => item.value == _routeId) ? _routeId : null;
    final selectedArea = areaItems.any((item) => item.value == _areaId) ? _areaId : null;
    return Padding(
      padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
          MediaQuery.viewInsetsOf(context).bottom + AppSpacing.xl),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text('Filter by placement', style: AppTextStyles.headingLg),
          const SizedBox(height: AppSpacing.lg),
          DropdownButtonFormField<String>(
            key: ValueKey(('headquarter', selectedHeadquarter)),
            initialValue: selectedHeadquarter,
            decoration: const InputDecoration(labelText: 'Headquarter'),
            items: headquarterItems,
            onChanged: (value) => setState(() { _headquarterId = value; _routeId = null; _areaId = null; }),
          ),
          const SizedBox(height: AppSpacing.md),
          DropdownButtonFormField<String>(
            key: ValueKey(('route', selectedHeadquarter, selectedRoute)),
            initialValue: selectedRoute,
            decoration: const InputDecoration(labelText: 'Route (optional)'),
            items: routeItems,
            onChanged: _headquarterId == null ? null : (value) => setState(() { _routeId = value; _areaId = null; }),
          ),
          const SizedBox(height: AppSpacing.md),
          DropdownButtonFormField<String>(
            key: ValueKey(('area', selectedRoute, selectedArea)),
            initialValue: selectedArea,
            decoration: const InputDecoration(labelText: 'Area (optional)'),
            items: areaItems,
            onChanged: _routeId == null ? null : (value) => setState(() => _areaId = value),
          ),
          const SizedBox(height: AppSpacing.lg),
          Row(
            children: [
              TextButton(
                onPressed: () => Navigator.pop(context, const ClientPlacementFilterValue()),
                child: const Text('Clear'),
              ),
              const Spacer(),
              FilledButton(
                onPressed: () => Navigator.pop(context, ClientPlacementFilterValue(
                  headquarterId: _headquarterId, routeId: _routeId, areaId: _areaId,
                )),
                child: const Text('Apply'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
