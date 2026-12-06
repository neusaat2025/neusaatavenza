import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/tour_plan_api.dart';
import '../../core/api/visits_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import 'stop_picker.dart';

/// Selects clients by organisation Route. Route membership is only a picker:
/// the day continues to persist the final client ids, so old applications and
/// approved-plan behavior remain compatible.
class RoutePlanner extends ConsumerStatefulWidget {
  const RoutePlanner({
    required this.territoryId,
    required this.selection,
    required this.onChanged,
    this.planningActionsBuilder,
    super.key,
  });

  final String territoryId;
  final StopSelection selection;
  final ValueChanged<List<TourPlanRouteClient>> onChanged;
  final Widget Function(TourPlanRouteClient client)? planningActionsBuilder;

  @override
  ConsumerState<RoutePlanner> createState() => _RoutePlannerState();
}

class _RoutePlannerState extends ConsumerState<RoutePlanner> {
  List<TourPlanOrgRoute> _routes = const [];
  final Map<String, List<TourPlanRouteClient>> _clients = {};
  final Set<String> _draftKeys = {};
  final Set<String> _touchedRoutes = {};
  final Set<String> _reviewRouteIds = {};
  final _search = TextEditingController();
  final _routeSearchController = TextEditingController();
  String _routeSearch = "";
  bool _loading = true;
  int _loadGeneration = 0;
  bool _reviewing = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    Future<void>.microtask(_load);
  }

  @override
  void didUpdateWidget(covariant RoutePlanner oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.territoryId != widget.territoryId) { _routeSearch = ""; _routeSearchController.clear(); _search.clear(); _load(); }
    else if (!_loading) {
      _draftKeys.clear();
      for (final clients in _clients.values) {
        for (final client in clients) {
          final type = _type(client.type);
          if (type != null && widget.selection.contains(type, client.id)) _draftKeys.add(client.key);
        }
      }
    }
  }

  @override
  void dispose() {
    _search.dispose();
    _routeSearchController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final generation = ++_loadGeneration;
    final headquarterId = widget.territoryId;
    setState(() {
      _loading = true;
      _error = null;
      _reviewing = false;
      _routes = const [];
      _clients.clear();
      _draftKeys.clear();
      _touchedRoutes.clear();
      _reviewRouteIds.clear();
    });
    try {
      final api = ref.read(tourPlanApiProvider);
      final routes = await api.orgRoutes(headquarterId);
      final lists = await Future.wait([
        for (final route in routes)
          api.orgRouteClients(headquarterId, route.id),
      ]);
      if (!mounted || generation != _loadGeneration) return;
      for (var i = 0; i < routes.length; i++) {
        _clients[routes[i].id] = lists[i];
        for (final client in lists[i]) {
          final type = _type(client.type);
          if (type != null && widget.selection.contains(type, client.id)) {
            _draftKeys.add(client.key);
            _reviewRouteIds.add(client.routeId);
          }
        }
      }
      setState(() {
        _routes = routes;
        _loading = false;
      });
    } catch (_) {
      if (!mounted || generation != _loadGeneration) return;
      setState(() {
        _loading = false;
        _error = 'Could not load Routes for this Headquarter.';
      });
    }
  }

  VisitTargetType? _type(String wire) => switch (wire) {
        'doctor' => VisitTargetType.doctor,
        'chemist' => VisitTargetType.chemist,
        'stockist' => VisitTargetType.stockist,
        'farm' => VisitTargetType.farm,
        _ => null,
      };

  int _selectedCount(String routeId) =>
      (_clients[routeId] ?? const []).where((client) => _draftKeys.contains(client.key)).length;

  bool? _routeValue(TourPlanOrgRoute route) {
    final selected = _selectedCount(route.id);
    if (selected == 0) return false;
    if (selected == (_clients[route.id]?.length ?? route.total)) return true;
    return null;
  }

  void _toggleRoute(TourPlanOrgRoute route) {
    if (route.total == 0) return;
    final clients = _clients[route.id] ?? const [];
    final selectAll = _routeValue(route) != true;
    setState(() {
      _touchedRoutes.add(route.id);
      if (selectAll) { _reviewRouteIds.add(route.id); } else { _reviewRouteIds.remove(route.id); }
      for (final client in clients) {
        selectAll ? _draftKeys.add(client.key) : _draftKeys.remove(client.key);
      }
    });
    _publishSelection();
  }

  List<TourPlanRouteClient> get _reviewClients {
    final query = _search.text.trim().toLowerCase();
    final selectedRouteIds = {
      for (final route in _routes)
        if (_reviewRouteIds.contains(route.id)) route.id,
    };
    final rows = [
      for (final route in _routes)
        if (selectedRouteIds.contains(route.id)) ...?_clients[route.id],
    ].where((client) {
      if (query.isEmpty) return true;
      return client.name.toLowerCase().contains(query) ||
          (client.areaName ?? '').toLowerCase().contains(query) ||
          (client.city ?? '').toLowerCase().contains(query);
    }).toList();
    rows.sort((a, b) {
      final route = a.routeName.compareTo(b.routeName);
      if (route != 0) return route;
      final area = (a.areaName ?? '').compareTo(b.areaName ?? '');
      if (area != 0) return area;
      return a.name.compareTo(b.name);
    });
    return rows;
  }

  void _toggleClient(TourPlanRouteClient client) {
    setState(() {
      _touchedRoutes.add(client.routeId);
      _draftKeys.contains(client.key)
          ? _draftKeys.remove(client.key)
          : _draftKeys.add(client.key);
    });
    _publishSelection();
  }

  void _publishSelection() {
    for (final routeId in _touchedRoutes) {
      for (final client in _clients[routeId] ?? const []) {
        final type = _type(client.type);
        if (type == null) continue;
        widget.selection.deselect(type, client.id);
        if (_draftKeys.contains(client.key)) widget.selection.select(type, client.id);
      }
    }
    _touchedRoutes.clear();
    final selectedClients = [
      for (final clients in _clients.values)
        for (final client in clients)
          if (_draftKeys.contains(client.key)) client,
    ];
    widget.onChanged(selectedClients);

  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final matches = _routes.where((r) => r.name.toLowerCase().contains(_routeSearch.trim().toLowerCase())).toList();
    if (_loading) {
      return const Padding(
        padding: EdgeInsets.all(AppSpacing.xl),
        child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
      );
    }
    if (_error != null) {
      return Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(_error!, style: AppTextStyles.bodySm.copyWith(color: scheme.error)),
          TextButton(onPressed: _load, child: const Text('Retry')),
        ]),
      );
    }
    if (_routes.isEmpty) {
      return Container(
        padding: const EdgeInsets.all(AppSpacing.lg),
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: const Text('No Routes are configured under this Headquarter. You can still use Browse or Map.'),
      );
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(
        'Select Routes. Their clients are checked automatically, then you can remove exceptions.',
        style: AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
      ),
      const SizedBox(height: AppSpacing.sm),
      TextField(controller: _routeSearchController, decoration: InputDecoration(labelText: 'Search Routes', prefixIcon: const Icon(Icons.search), suffixIcon: _routeSearch.isEmpty ? null : IconButton(icon: const Icon(Icons.clear), onPressed: () => setState(() { _routeSearch = ""; _routeSearchController.clear(); }))), onChanged: (value) => setState(() => _routeSearch = value)),
      if (matches.isEmpty) const Text('No matching Routes.'),
      Container(
        constraints: const BoxConstraints(maxHeight: 260),
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: ListView.separated(
          shrinkWrap: true,
          itemCount: matches.length,
          separatorBuilder: (_, __) => Divider(height: 1, color: Theme.of(context).dividerColor),
          itemBuilder: (context, index) {
            final route = matches[index];
            final selected = _selectedCount(route.id);
            return CheckboxListTile(
              tristate: true,
              dense: true,
              value: _routeValue(route),
              onChanged: route.total == 0 ? null : (_) => _toggleRoute(route),
              title: Text(route.name, style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700)),
              subtitle: Text(
                route.total == 0
                    ? 'No mapped clients'
                    : '${route.total} clients · ${route.doctors} doctors · ${route.chemists} chemists · ${route.stockists} stockists · ${route.farms} farms',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
              secondary: selected > 0 ? PrBadge('$selected/${route.total}', tone: PrBadgeTone.brand) : null,
            );
          },
        ),
      ),
      const SizedBox(height: AppSpacing.sm),
      Text('${_draftKeys.length} calls selected from Routes', style: AppTextStyles.bodySm),
      PrButton(
        _reviewing ? 'Hide client review' : 'Review ${_draftKeys.length} clients',
        variant: PrButtonVariant.secondary,
        fullWidth: true,
        onPressed: _draftKeys.isEmpty && !_reviewing ? null : () => setState(() => _reviewing = !_reviewing),
      ),
      if (_reviewing) ...[
        const SizedBox(height: AppSpacing.md),
        TextField(
          controller: _search,
          decoration: const InputDecoration(
            hintText: 'Search selected Route clients…',
            prefixIcon: Icon(Icons.search),
            isDense: true,
          ),
          onChanged: (_) => setState(() {}),
        ),
        const SizedBox(height: AppSpacing.sm),
        Container(
          constraints: const BoxConstraints(maxHeight: 300),
          decoration: BoxDecoration(
            border: Border.all(color: Theme.of(context).dividerColor),
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
          child: ListView.builder(
            shrinkWrap: true,
            itemCount: _reviewClients.length,
            itemBuilder: (context, index) {
              final client = _reviewClients[index];
              final type = _type(client.type)!;
              return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [CheckboxListTile(
                dense: true,
                value: _draftKeys.contains(client.key),
                onChanged: (_) => _toggleClient(client),
                secondary: Icon(stopTypeIcon(type), size: 18, color: stopTypeColor(type)),
                title: Text(client.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                subtitle: Text(
                  '${client.routeName} · ${client.areaName ?? 'Route level'}${client.hasCoordinates ? '' : ' · No map location'}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
                if (_draftKeys.contains(client.key) && widget.planningActionsBuilder != null)
                  Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 12), child: widget.planningActionsBuilder!(client)),
              ]);
            },
          ),
        ),
        const SizedBox(height: AppSpacing.sm),
        PrButton('Done reviewing', fullWidth: true, onPressed: () => setState(() => _reviewing = false)),
      ],
    ]);
  }
}
