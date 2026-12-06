import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';

import '../../core/api/tour_plan_api.dart';
import '../../core/api/visits_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/map/safe_map.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import 'stop_picker.dart';

VisitTargetType _typeOf(String wire) => switch (wire) {
      'chemist' => VisitTargetType.chemist,
      'stockist' => VisitTargetType.stockist,
      'farm' => VisitTargetType.farm,
      _ => VisitTargetType.doctor,
    };

/// The outcome of an optimise run, handed back to the day editor.
typedef RouteResult = ({List<String> order, double estimatedKm, int estimatedMinutes});

/// Plan a day around a place: find a centre, see the clients near it on a map,
/// tick the ones to visit, and optimise the driving order between them.
///
/// The panel previously offered a text box, a radius slider and a flat list of
/// names with distances — no map at all, even though every stop already carries
/// coordinates and the optimiser already returns the road geometry. It also
/// took the *first* geocoding result blindly, so "Andheri" silently picked
/// whichever Andheri Nominatim ranked first.
class LocationPlanner extends ConsumerStatefulWidget {
  const LocationPlanner({
    required this.selection,
    required this.onChanged,
    required this.onRoute,
    this.routeOrder,
    this.estimatedKm,
    this.territoryId,
    this.territoryLatitude,
    this.territoryLongitude,
    this.onExpandedChanged,
    super.key,
  });

  final StopSelection selection;
  final VoidCallback onChanged;

  /// Called when an optimise run produces a new visiting order.
  final ValueChanged<RouteResult> onRoute;

  final List<String>? routeOrder;
  final double? estimatedKm;
  final String? territoryId;
  final double? territoryLatitude;
  final double? territoryLongitude;

  /// Fired when the map is expanded or collapsed.
  ///
  /// The host sheet has to react, not just this widget: expanding means the
  /// sheet stops scrolling its other content and hands the planner a bounded
  /// box. Without that the map has unbounded height, the stop callout sits
  /// below the fold, and adding a stop means collapsing the map first.
  final ValueChanged<bool>? onExpandedChanged;

  @override
  ConsumerState<LocationPlanner> createState() => _LocationPlannerState();
}

class _LocationPlannerState extends ConsumerState<LocationPlanner> {
  final _query = TextEditingController();
  final _mapController = MapController();
  bool _mapReady = false;
  bool _cameraPending = false;
  int _nearbyRequest = 0;

  @override
  void didUpdateWidget(covariant LocationPlanner oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.territoryId != widget.territoryId ||
        oldWidget.territoryLatitude != widget.territoryLatitude ||
        oldWidget.territoryLongitude != widget.territoryLongitude) {
      // Invalidate any response already in flight before its replacement is
      // scheduled, so the old territory can never flash onto the new map.
      _nearbyRequest++;
      final territory = safeLatLng(widget.territoryLatitude, widget.territoryLongitude);
      final initial = territory ?? kFallbackCenter;
      setState(() {
        _centre = (
          lat: initial.latitude,
          lng: initial.longitude,
          label: territory == null ? 'Locating you…' : 'Selected Headquarter',
        );
        _stops = const [];
        _routeLine = const [];
        _focused = null;
      });
      _fitToStops();
      Future<void>.microtask(_loadNearby);
    }
  }
  Timer? _debounce;

  bool _showMap = true;

  /// Map takes over the sheet, hiding the search field and stop list.
  ///
  /// Expanded in place rather than pushed as a second screen: the map is driven
  /// entirely by this State — selection, focus, camera — so a separate route
  /// would need that state mirrored or lifted, and picking a stop in one view
  /// would not show in the other. `setState` here drives both sizes.
  bool _expanded = false;
  bool _searching = false;
  bool _loadingStops = false;
  bool _optimising = false;
  String? _error;

  List<GeocodeResult> _suggestions = const [];
  ({double lat, double lng, String label})? _centre;
  double _radiusKm = 10;
  List<NearbyStop> _stops = const [];
  List<LatLng> _routeLine = const [];
  NearbyStop? _focused;

  /// Types to show. All four by default — narrowing is a planning aid, not a
  /// filter on what can be selected.
  final Set<VisitTargetType> _visibleTypes = {...kStopTypes};

  @override
  void initState() {
    super.initState();
    final territory = safeLatLng(widget.territoryLatitude, widget.territoryLongitude);
    final initial = territory ?? kFallbackCenter;
    _centre = (
      lat: initial.latitude,
      lng: initial.longitude,
      label: territory == null ? 'Locating you…' : 'Selected Headquarter',
    );
    // Open on where the rep is standing.
    //
    // The planner used to open with no centre, so "Plan by Location" showed a
    // search box and nothing else — the map only appeared after a search
    // succeeded, which is why the search and the map felt unrelated. Nearly
    // every plan starts from where the rep already is, so that is the default;
    // searching a place is how you go somewhere else.
    //
    // Deferred past the first frame: `_useCurrentLocation` calls setState and
    // may raise the OS permission prompt, neither of which belongs in build.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      // A territory centre is useful immediately; GPS can replace it when the
      // permission/location request completes. Both paths share the stale
      // response guard in `_loadNearby`.
      if (territory != null) unawaited(_loadNearby());
      unawaited(_useCurrentLocation());
    });
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _query.dispose();
    _mapController.dispose();
    super.dispose();
  }

  List<NearbyStop> get _filtered =>
      _stops.where((s) => _visibleTypes.contains(_typeOf(s.type))).toList();

  // ── location search ────────────────────────────────────────────────────

  /// Debounced autocomplete.
  ///
  /// `/tour-plan/geocode` proxies Nominatim, whose usage policy asks for at
  /// most one request per second — so this waits for a pause in typing rather
  /// than firing per keystroke, and needs three characters before it starts.
  void _onQueryChanged(String value) {
    _debounce?.cancel();
    final query = value.trim();
    if (query.length < 3) {
      setState(() => _suggestions = const []);
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 600), () => _suggest(query));
  }

  Future<void> _suggest(String query) async {
    if (!mounted) return;
    setState(() {
      _searching = true;
      _error = null;
    });
    try {
      final results = await ref.read(tourPlanApiProvider).geocode(query);
      if (!mounted) return;
      setState(() {
        _suggestions = results;
        if (results.isEmpty) _error = 'No places match "$query".';
      });
    } catch (_) {
      if (mounted) setState(() => _error = 'Location lookup failed. Try a more specific place.');
    } finally {
      if (mounted) setState(() => _searching = false);
    }
  }

  Future<void> _pickPlace(GeocodeResult result) async {
    FocusScope.of(context).unfocus();
    setState(() {
      _centre = (lat: result.lat, lng: result.lng, label: result.displayName);
      _suggestions = const [];
      _query.text = result.displayName;
      _error = null;
    });
    // Move first, load second. `_loadNearby` also fits the camera, but only on
    // success — so a failed or empty lookup used to leave the map sitting on
    // the previous place while the header named the new one.
    _fitToStops();
    await _loadNearby();
  }

  Future<void> _useCurrentLocation() async {
    setState(() {
      _searching = true;
      _error = null;
      _suggestions = const [];
    });
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        setState(() => _error = 'Turn on location services to use GPS.');
        return;
      }
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission != LocationPermission.always && permission != LocationPermission.whileInUse) {
        setState(() => _error = 'Location permission denied.');
        return;
      }
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 15),
        ),
      );
      if (!mounted) return;
      setState(() {
        _centre = (lat: position.latitude, lng: position.longitude, label: 'Current location');
        _query.text = 'Current location';
      });
      await _loadNearby();
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not get your location.');
    } finally {
      if (mounted) setState(() => _searching = false);
    }
  }

  Future<void> _loadNearby() async {
    final centre = _centre;
    if (centre == null) return;
    final request = ++_nearbyRequest;
    setState(() => _loadingStops = true);
    try {
      final stops = await ref.read(tourPlanApiProvider).nearby(
            lat: centre.lat,
            lng: centre.lng,
            radiusKm: _radiusKm,
            territoryId: widget.territoryId,
          );
      if (!mounted || request != _nearbyRequest) return;
      setState(() {
        _stops = stops;
        // A previous route belongs to a previous set of stops.
        _routeLine = const [];
        _focused = null;
      });
      _fitToStops();
    } catch (_) {
      if (mounted && request == _nearbyRequest) setState(() => _error = 'Could not load nearby clients.');
    } finally {
      if (mounted && request == _nearbyRequest) setState(() => _loadingStops = false);
    }
  }

  void _fitToStops() {
    final centre = _centre;
    if (centre == null) return;
    final camera = SafeCamera.forPoints(
      [
        safeLatLng(centre.lat, centre.lng),
        for (final stop in _filtered) safeLatLng(stop.lat, stop.lng),
      ],
      padding: const EdgeInsets.all(40),
      singlePointZoom: 13,
    );
    if (!_mapReady) {
      _cameraPending = true;
      return;
    }
    _cameraPending = false;
    // Scheduled: the map may not be laid out yet on the frame a search returns.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final fit = camera.fit;
      if (fit != null) {
        _mapController.fitCamera(fit);
      } else {
        _mapController.move(camera.center, camera.zoom);
      }
    });
  }

  void _onMapReady() {
    _mapReady = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (_cameraPending || _centre != null) _fitToStops();
    });
  }

  void _toggleStop(NearbyStop stop) {
    setState(() {
      widget.selection.toggle(_typeOf(stop.type), stop.id);
      // The line no longer describes what is selected.
      _routeLine = const [];
    });
    widget.onChanged();
  }

  Future<void> _optimise() async {
    final chosen = _stops.where((s) => widget.selection.contains(_typeOf(s.type), s.id)).toList();
    if (chosen.length < 2) {
      setState(() => _error = 'Select at least 2 mapped stops to optimise.');
      return;
    }
    if (chosen.length > 25) {
      setState(() => _error = 'Optimise supports up to 25 stops at a time.');
      return;
    }
    setState(() {
      _optimising = true;
      _error = null;
    });
    try {
      final result = await ref.read(tourPlanApiProvider).optimize(
            [for (final s in chosen) (id: s.id, lat: s.lat, lng: s.lng)],
          );
      if (!mounted) return;
      // `order` indexes into what was sent, so map it back through `chosen`.
      final ordered = [
        for (final i in result.order)
          if (i >= 0 && i < chosen.length) chosen[i].id,
      ];
      final rank = {for (var i = 0; i < ordered.length; i++) ordered[i]: i};
      setState(() {
        _stops = [..._stops]..sort((a, b) => (rank[a.id] ?? 999).compareTo(rank[b.id] ?? 999));
        _routeLine = [
          for (final point in result.geometry)
            if (safeLatLng(point.lat, point.lng) case final at?) at,
        ];
      });
      widget.onRoute((
        order: ordered,
        estimatedKm: result.estimatedKm,
        estimatedMinutes: result.estimatedMinutes,
      ));
    } on DioException catch (error) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (mounted) setState(() => _error = message ?? 'Route optimisation failed. Try again.');
    } catch (_) {
      if (mounted) setState(() => _error = 'Route optimisation failed. Try again.');
    } finally {
      if (mounted) setState(() => _optimising = false);
    }
  }

  // ── build ──────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    // Expanded map: the search field and stop list step aside so the map gets
    // the sheet. The selection count stays, because the point of the bigger map
    // is picking stops and the rep needs to see that number climb.
    //
    // A flex child is correct *here* because the sheet stops scrolling when it
    // is told the map expanded, so this subtree gets a bounded height. That
    // matters beyond sizing: the stop callout is pinned to the bottom of the
    // map, so an unbounded map pushes the Add button below the fold and forces
    // the rep to collapse the map to add the stop they just tapped.
    if (_expanded && _centre != null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(child: _map(scheme)),
          const SizedBox(height: AppSpacing.sm),
          _countLabel(scheme),
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _search(scheme),
        if (_suggestions.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.sm),
          _suggestionList(scheme),
        ],
        if (_error != null) ...[
          const SizedBox(height: AppSpacing.sm),
          Text(_error!, style: AppTextStyles.labelSm.copyWith(color: AppColors.danger)),
        ],
        if (_centre != null) ...[
          const SizedBox(height: AppSpacing.sm),
          _radiusRow(scheme),
          const SizedBox(height: AppSpacing.sm),
          _typeFilter(),
          const SizedBox(height: AppSpacing.sm),
          if (!_showMap && _loadingStops)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: AppSpacing.xl),
              child: Center(
                child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
              ),
            )
          else if (!_showMap && _filtered.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
              child: Text(
                'No mapped clients within ${_radiusKm.round()} km. Widen the radius, '
                'or add stops from the list above — a client with no saved location '
                'can still be planned.',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
            )
          else ...[
            _viewToggle(scheme),
            const SizedBox(height: AppSpacing.sm),
            if (_showMap) _map(scheme, height: 260) else _stopList(scheme),
            const SizedBox(height: AppSpacing.sm),
            if (_filtered.isNotEmpty) _optimiseRow(scheme),
          ],
        ],
      ],
    );
  }

  Widget _search(ColorScheme scheme) => Column(
        children: [
          TextField(
            controller: _query,
            textInputAction: TextInputAction.search,
            onChanged: _onQueryChanged,
            onSubmitted: (value) {
              _debounce?.cancel();
              if (value.trim().length >= 3) _suggest(value.trim());
            },
            decoration: InputDecoration(
              hintText: 'Search an area, city or landmark…',
              prefixIcon: const Icon(Icons.search),
              isDense: true,
              suffixIcon: _searching
                  ? const Padding(
                      padding: EdgeInsets.all(12),
                      child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                    )
                  : _query.text.isEmpty
                      ? null
                      : IconButton(
                          icon: const Icon(Icons.close, size: 18),
                          onPressed: () {
                            _debounce?.cancel();
                            _query.clear();
                            setState(() => _suggestions = const []);
                          },
                        ),
            ),
          ),
          const SizedBox(height: AppSpacing.sm),
          Row(
            children: [
              Expanded(
                child: PrButton(
                  'Use my location',
                  variant: PrButtonVariant.secondary,
                  icon: const Icon(Icons.my_location, size: 16),
                  onPressed: _searching ? null : _useCurrentLocation,
                ),
              ),
            ],
          ),
        ],
      );

  /// Every match, not just the first.
  Widget _suggestionList(ColorScheme scheme) => Container(
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final result in _suggestions)
              ListTile(
                dense: true,
                leading: const Icon(Icons.place_outlined, size: 18, color: AppColors.brand500),
                title: Text(
                  result.displayName,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.bodySm,
                ),
                onTap: () => _pickPlace(result),
              ),
          ],
        ),
      );

  Widget _radiusRow(ColorScheme scheme) => Row(
        children: [
          const Icon(Icons.place, size: 14, color: AppColors.brand500),
          const SizedBox(width: 4),
          Expanded(
            child: Text(
              _centre!.label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
            ),
          ),
          SizedBox(
            width: 132,
            child: Slider(
              value: _radiusKm,
              min: 1,
              max: 50,
              divisions: 49,
              label: '${_radiusKm.round()} km',
              onChanged: (v) => setState(() => _radiusKm = v),
              // Refetch on release, not on every tick of the slider.
              onChangeEnd: (_) => _loadNearby(),
            ),
          ),
          Text('${_radiusKm.round()} km',
              style: AppTextStyles.labelSm.copyWith(fontWeight: FontWeight.w700)),
        ],
      );

  Widget _typeFilter() => SizedBox(
        height: 34,
        child: ListView(
          scrollDirection: Axis.horizontal,
          children: [
            for (final type in kStopTypes)
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: FilterChip(
                  selected: _visibleTypes.contains(type),
                  showCheckmark: false,
                  avatar: Icon(
                    stopTypeIcon(type),
                    size: 14,
                    color: _visibleTypes.contains(type) ? Colors.white : stopTypeColor(type),
                  ),
                  label: Text('${type.label}s'),
                  selectedColor: stopTypeColor(type),
                  labelStyle: AppTextStyles.labelSm.copyWith(
                    fontWeight: FontWeight.w600,
                    color: _visibleTypes.contains(type) ? Colors.white : null,
                  ),
                  onSelected: (on) {
                    if (!on && _visibleTypes.length == 1) return;
                    setState(() {
                      // Never leave every type hidden — an empty map reads as
                      // "nothing nearby" rather than "you filtered it all out".
                      on ? _visibleTypes.add(type) : _visibleTypes.remove(type);
                    });
                    _fitToStops();
                  },
                ),
              ),
          ],
        ),
      );

  /// "12 nearby · 3 selected" — shared by the inline and expanded layouts so
  /// the two cannot drift apart.
  Widget _countLabel(ColorScheme scheme) => Text(
        '${_filtered.length} nearby · ${widget.selection.total} selected',
        style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
      );

  Widget _viewToggle(ColorScheme scheme) => Row(
        children: [
          Expanded(child: _countLabel(scheme)),
          SegmentedButton<bool>(
            style: const ButtonStyle(visualDensity: VisualDensity.compact),
            segments: const [
              ButtonSegment(value: true, icon: Icon(Icons.map_outlined, size: 16), label: Text('Map')),
              ButtonSegment(value: false, icon: Icon(Icons.list_rounded, size: 16), label: Text('List')),
            ],
            selected: {_showMap},
            onSelectionChanged: (value) => setState(() => _showMap = value.first),
          ),
        ],
      );

  Widget _map(ColorScheme scheme, {double? height}) {
    final centre = _centre!;
    final camera = SafeCamera.forPoints(
      [
        safeLatLng(centre.lat, centre.lng),
        for (final stop in _filtered) safeLatLng(stop.lat, stop.lng),
      ],
      padding: const EdgeInsets.all(40),
      singlePointZoom: 13,
    );

    return ClipRRect(
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: SizedBox(
        // Null height means "fill whatever the parent gives us" — the expanded
        // layout hands it an Expanded, the inline one a fixed box.
        height: height,
        child: Stack(
          children: [
            FlutterMap(
              mapController: _mapController,
              options: camera.toOptions(onMapReady: _onMapReady),
              children: [
                TileLayer(
                  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                  userAgentPackageName: 'com.neusaat.avenza',
                ),
                if (_routeLine.length > 1)
                  PolylineLayer(
                    polylines: [
                      Polyline(points: _routeLine, strokeWidth: 4, color: AppColors.brand600),
                    ],
                  ),
                MarkerLayer(markers: _markers(centre)),
              ],
            ),
            if (_loadingStops)
              const Positioned.fill(
                child: IgnorePointer(
                  child: ColoredBox(
                    color: Color(0x22000000),
                    child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
                  ),
                ),
              )
            else if (_filtered.isEmpty)
              Positioned(
                left: AppSpacing.sm,
                right: AppSpacing.sm,
                bottom: AppSpacing.sm,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: scheme.surface.withValues(alpha: 0.94),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(AppSpacing.sm),
                    child: Text(
                      _centre?.label == 'Locating you…'
                          ? 'Locating you…'
                          : 'No mapped clients in this radius. Widen the radius or use the stop list.',
                      textAlign: TextAlign.center,
                      style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                    ),
                  ),
                ),
              ),
            if (_focused != null)
              Positioned(
                left: AppSpacing.sm,
                right: AppSpacing.sm,
                bottom: AppSpacing.sm,
                child: _stopCallout(_focused!, scheme),
              ),
            Positioned(
              right: AppSpacing.sm,
              top: AppSpacing.sm,
              child: Material(
                color: Theme.of(context).colorScheme.surface,
                elevation: 2,
                borderRadius: BorderRadius.circular(AppRadius.sm),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    IconButton(
                      tooltip: 'Fit all stops',
                      visualDensity: VisualDensity.compact,
                      iconSize: 18,
                      icon: const Icon(Icons.fit_screen_rounded),
                      onPressed: _fitToStops,
                    ),
                    IconButton(
                      tooltip: _expanded ? 'Exit full screen' : 'Expand map',
                      visualDensity: VisualDensity.compact,
                      iconSize: 18,
                      icon: Icon(_expanded
                          ? Icons.close_fullscreen_rounded
                          : Icons.open_in_full_rounded),
                      onPressed: () {
                        setState(() => _expanded = !_expanded);
                        // The host has to re-lay-out before this subtree can be
                        // measured, so tell it first, then refit to whatever
                        // viewport we end up with.
                        widget.onExpandedChanged?.call(_expanded);
                        _fitToStops();
                      },
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Marker> _markers(({double lat, double lng, String label}) centre) {
    final markers = <Marker>[];

    if (safeLatLng(centre.lat, centre.lng) case final at?) {
      markers.add(
        Marker(
          point: at,
          width: 22,
          height: 22,
          child: Container(
            decoration: BoxDecoration(
              color: Colors.white,
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.brand600, width: 4),
              boxShadow: AppElevation.level1(Brightness.light),
            ),
          ),
        ),
      );
    }

    for (final stop in _filtered) {
      final at = safeLatLng(stop.lat, stop.lng);
      if (at == null) continue;
      final type = _typeOf(stop.type);
      final picked = widget.selection.contains(type, stop.id);
      final order = widget.routeOrder?.indexOf(stop.id) ?? -1;
      markers.add(
        Marker(
          point: at,
          width: 34,
          height: 34,
          child: GestureDetector(
            // Tap shows the detail; the callout carries the add/remove action,
            // so a marker tap can never silently change the plan.
            onTap: () => setState(() => _focused = _focused?.key == stop.key ? null : stop),
            child: Container(
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: picked ? stopTypeColor(type) : Theme.of(context).colorScheme.surface,
                shape: BoxShape.circle,
                border: Border.all(
                  color: _focused?.key == stop.key ? AppColors.brand700 : stopTypeColor(type),
                  width: _focused?.key == stop.key ? 3 : 2,
                ),
                boxShadow: AppElevation.level1(Theme.of(context).brightness),
              ),
              child: picked && order >= 0
                  // Once optimised, the marker carries its position in the run.
                  ? Text(
                      '${order + 1}',
                      style: const TextStyle(
                          color: Colors.white, fontWeight: FontWeight.w800, fontSize: 12),
                    )
                  : Icon(
                      stopTypeIcon(type),
                      size: 16,
                      color: picked ? Colors.white : stopTypeColor(type),
                    ),
            ),
          ),
        ),
      );
    }
    return markers;
  }

  Widget _stopCallout(NearbyStop stop, ColorScheme scheme) {
    final type = _typeOf(stop.type);
    final picked = widget.selection.contains(type, stop.id);
    return Material(
      color: Theme.of(context).colorScheme.surface,
      elevation: 6,
      borderRadius: BorderRadius.circular(AppRadius.md),
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    stop.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 2),
                  Row(
                    children: [
                      PrBadge(type.label, tone: stopTypeTone(type)),
                      const SizedBox(width: 6),
                      Flexible(
                        child: Text(
                          [
                            if ((stop.city ?? '').isNotEmpty) stop.city!,
                            '${stop.distanceKm.toStringAsFixed(1)} km away',
                          ].join(' · '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            FilledButton.tonalIcon(
              onPressed: () => _toggleStop(stop),
              icon: Icon(picked ? Icons.remove_rounded : Icons.add_rounded, size: 16),
              label: Text(picked ? 'Remove' : 'Add'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _stopList(ColorScheme scheme) => ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 260),
        child: Container(
          decoration: BoxDecoration(
            border: Border.all(color: Theme.of(context).dividerColor),
            borderRadius: BorderRadius.circular(AppRadius.md),
          ),
          clipBehavior: Clip.antiAlias,
          child: ListView.builder(
            shrinkWrap: true,
            itemCount: _filtered.length,
            itemBuilder: (context, i) {
              final stop = _filtered[i];
              final type = _typeOf(stop.type);
              return CheckboxListTile(
                dense: true,
                value: widget.selection.contains(type, stop.id),
                onChanged: (_) => _toggleStop(stop),
                secondary: Icon(stopTypeIcon(type), size: 18, color: stopTypeColor(type)),
                title: Text(
                  stop.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w600),
                ),
                subtitle: Row(
                  children: [
                    PrBadge(type.label, tone: stopTypeTone(type)),
                    const SizedBox(width: 6),
                    Text(
                      '${stop.distanceKm.toStringAsFixed(1)} km',
                      style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
      );

  Widget _optimiseRow(ColorScheme scheme) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          PrButton(
            'Optimise driving order',
            variant: PrButtonVariant.secondary,
            icon: const Icon(Icons.route_outlined, size: 16),
            loading: _optimising,
            fullWidth: true,
            onPressed: widget.selection.total < 2 ? null : _optimise,
          ),
          if (widget.estimatedKm != null)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child: Text(
                'Optimised order set · approx ${widget.estimatedKm!.toStringAsFixed(1)} km. '
                'Numbered markers show the visiting sequence.',
                style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant),
              ),
            ),
        ],
      );
}
