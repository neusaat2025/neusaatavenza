import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';

import '../../core/theme/tokens.dart';
import 'app_snack.dart';

/// What the picker hands back.
class PickedLocation {
  const PickedLocation({
    required this.latitude,
    required this.longitude,
    this.address,
    this.street,
    this.city,
    this.taluk,
    this.district,
    this.state,
    this.pincode,
    this.radiusMeters = defaultRadius,
  });

  final double latitude;
  final double longitude;

  /// Reverse-geocoded display address, when Nominatim could resolve one.
  final String? address;
  final String? street;

  /// City/town/village from the same lookup, used to fill an empty city field.
  final String? city;
  final String? taluk;
  final String? district;
  final String? state;
  final String? pincode;

  /// Catchment radius drawn on the map.
  ///
  /// Shown for the same reason web shows it — it makes the pin's coverage
  /// legible while you place it. Client forms persist this value and may use a
  /// 50 to 5,000 metre radius; territory callers may provide different bounds.
  final int radiusMeters;

  static const int defaultRadius = 500;
}

/// One Nominatim search suggestion.
class _Suggestion {
  const _Suggestion({required this.label, required this.lat, required this.lng});
  final String label;
  final double lat;
  final double lng;
}

/// Full-screen map picker: search, tap to place, current location, radius.
///
/// Mirrors web's `LocationGeofencePicker`. The mobile form previously offered
/// only a "Get GPS" button that stamped the device's current position — no map,
/// no search, and no way to place a pin for a clinic you are not standing in.
///
/// Full-screen rather than inline: the doctor form is already a bottom sheet,
/// and a map inside a sheet inside a scroll view fights the user for drag
/// gestures.
class LocationPickerScreen extends StatefulWidget {
  const LocationPickerScreen({this.initial, this.minRadius = 50, this.maxRadius = 5000, this.defaultRadius = PickedLocation.defaultRadius, this.radiusEditable = true, super.key});

  final PickedLocation? initial;
  final int minRadius;
  final int maxRadius;
  final int defaultRadius;

  /// False where the company lets only managers and admins set a client's
  /// radius: the slider is replaced by a fixed line and the radius is kept.
  final bool radiusEditable;

  static Future<PickedLocation?> show(BuildContext context, {PickedLocation? initial, int minRadius = 50, int maxRadius = 5000, int defaultRadius = PickedLocation.defaultRadius, bool radiusEditable = true}) {
    return Navigator.of(context).push<PickedLocation>(
      MaterialPageRoute(builder: (_) => LocationPickerScreen(initial: initial, minRadius: minRadius, maxRadius: maxRadius, defaultRadius: defaultRadius, radiusEditable: radiusEditable)),
    );
  }

  @override
  State<LocationPickerScreen> createState() => _LocationPickerScreenState();
}

class _LocationPickerScreenState extends State<LocationPickerScreen> {
  final _map = MapController();
  final _searchCtrl = TextEditingController();
  Timer? _debounce;

  LatLng? _point;
  late int _radius;
  String? _address;
  String? _street;
  String? _city;
  String? _taluk;
  String? _district;
  String? _state;
  String? _pincode;
  bool _resolving = false;
  bool _locating = false;
  bool _searching = false;
  List<_Suggestion> _suggestions = const [];
  String? _searchError;

  /// Fallback centre when nothing is selected — roughly the centre of India,
  /// so the first frame is not the middle of the ocean.
  static const _fallbackCentre = LatLng(20.5937, 78.9629);

  Dio get _osm => Dio(BaseOptions(
        baseUrl: 'https://nominatim.openstreetmap.org',
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 10),
        // Nominatim's usage policy requires an identifying User-Agent.
        headers: {'User-Agent': 'NeusaatAvenza/1.0 (field-force app)'},
      ));

  @override
  void initState() {
    super.initState();
    _radius = widget.defaultRadius.clamp(widget.minRadius, widget.maxRadius);
    final initial = widget.initial;
    if (initial != null) {
      _point = LatLng(initial.latitude, initial.longitude);
      _radius = initial.radiusMeters;
      _address = initial.address;
      _street = initial.street;
      _city = initial.city;
      _taluk = initial.taluk;
      _district = initial.district;
      _state = initial.state;
      _pincode = initial.pincode;
    }
    _searchCtrl.addListener(_onSearchChanged);
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _searchCtrl.dispose();
    super.dispose();
  }

  void _onSearchChanged() {
    _debounce?.cancel();
    final term = _searchCtrl.text.trim();
    if (term.length < 3) {
      setState(() {
        _suggestions = const [];
        _searchError = null;
      });
      return;
    }
    // Same 300ms debounce and 3-character minimum web uses — Nominatim asks
    // callers not to hammer it.
    _debounce = Timer(const Duration(milliseconds: 300), () => _runSearch(term));
  }

  Future<void> _runSearch(String term) async {
    setState(() {
      _searching = true;
      _searchError = null;
    });
    try {
      final response = await _osm.get<dynamic>('/search', queryParameters: {
        'format': 'jsonv2',
        'q': term,
        'limit': 6,
        'addressdetails': 1,
      });
      final rows = response.data;
      if (!mounted) return;
      if (rows is! List) {
        setState(() => _searchError = 'Could not read the search results.');
        return;
      }
      final results = rows.whereType<Map>().map((row) {
        return _Suggestion(
          label: row['display_name']?.toString() ?? 'Unnamed place',
          lat: double.tryParse(row['lat']?.toString() ?? '') ?? 0,
          lng: double.tryParse(row['lon']?.toString() ?? '') ?? 0,
        );
      }).where((s) => s.lat != 0 || s.lng != 0).toList();

      setState(() {
        _suggestions = results;
        _searchError = results.isEmpty ? 'No locations found.' : null;
      });
    } catch (_) {
      if (mounted) {
        setState(() => _searchError = 'Unable to fetch suggestions. Try again in a moment.');
      }
    } finally {
      if (mounted) setState(() => _searching = false);
    }
  }

  /// Places the pin and resolves an address for it.
  Future<void> _select(LatLng point, {bool recentre = true}) async {
    setState(() {
      _point = point;
      _suggestions = const [];
      _resolving = true;
    });
    if (recentre) _map.move(point, _map.camera.zoom < 13 ? 15 : _map.camera.zoom);

    try {
      final response = await _osm.get<dynamic>('/reverse', queryParameters: {
        'format': 'jsonv2',
        'addressdetails': 1,
        'lat': point.latitude,
        'lon': point.longitude,
      });
      final data = response.data;
      if (!mounted) return;
      if (data is Map) {
        final address = data['address'];
        setState(() {
          _address = data['display_name']?.toString();
          if (address is Map) {
            // Nominatim names the locality differently by country and place
            // type; take the first that is present.
            _city = [address['city'], address['town'], address['village'], address['municipality'], address['city_district'], address['locality']]
                .map((v) => v?.toString())
                .firstWhere((v) => v != null && v.isNotEmpty, orElse: () => null);
            final number = address['house_number']?.toString();
            final road = [address['road'], address['pedestrian'], address['residential']]
                .map((v) => v?.toString()).firstWhere((v) => v != null && v.isNotEmpty, orElse: () => null);
            _street = [number, road].whereType<String>().where((v) => v.isNotEmpty).join(' ').trim();
            if (_street?.isEmpty ?? true) _street = null;
            _taluk = [address['subdistrict'], address['taluk'], address['borough']]
                .map((v) => v?.toString()).firstWhere((v) => v != null && v.isNotEmpty, orElse: () => null);
            _district = [address['state_district'], address['county'], address['district']]
                .map((v) => v?.toString()).firstWhere((v) => v != null && v.isNotEmpty, orElse: () => null);
            _state = address['state']?.toString();
            _pincode = address['postcode']?.toString();
          }
        });
      }
    } catch (_) {
      // A coordinate without an address is still a usable answer.
    } finally {
      if (mounted) setState(() => _resolving = false);
    }
  }

  Future<void> _useCurrentLocation() async {
    setState(() => _locating = true);
    try {
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.denied ||
          permission == LocationPermission.deniedForever) {
        if (mounted) showAppSnack(context, 'Location permission is needed to use your position', error: true);
        return;
      }
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 15),
        ),
      );
      if (!mounted) return;
      await _select(LatLng(position.latitude, position.longitude));
    } catch (_) {
      if (mounted) showAppSnack(context, 'Could not get a GPS fix right now', error: true);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  void _save() {
    final point = _point;
    if (point == null) {
      showAppSnack(context, 'Pick a location first', error: true);
      return;
    }
    Navigator.of(context).pop(PickedLocation(
      latitude: point.latitude,
      longitude: point.longitude,
      address: _address,
      street: _street,
      city: _city,
      taluk: _taluk,
      district: _district,
      state: _state,
      pincode: _pincode,
      radiusMeters: _radius,
    ));
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final point = _point;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Pick location'),
        actions: [
          if (point != null)
            TextButton(
              onPressed: () => setState(() {
                _point = null;
                _address = null;
                _street = null;
                _city = null;
                _taluk = null;
                _district = null;
                _state = null;
                _pincode = null;
              }),
              child: const Text('Clear'),
            ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
            child: Column(
              children: [
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _searchCtrl,
                        textInputAction: TextInputAction.search,
                        decoration: InputDecoration(
                          hintText: 'Search for a clinic, area or city',
                          prefixIcon: const Icon(Icons.search),
                          suffixIcon: _searching
                              ? const Padding(
                                  padding: EdgeInsets.all(12),
                                  child: SizedBox(
                                    width: 16,
                                    height: 16,
                                    child: CircularProgressIndicator(strokeWidth: 2),
                                  ),
                                )
                              : (_searchCtrl.text.isEmpty
                                  ? null
                                  : IconButton(
                                      icon: const Icon(Icons.close),
                                      onPressed: () => _searchCtrl.clear(),
                                    )),
                        ),
                      ),
                    ),
                    const SizedBox(width: AppSpacing.sm),
                    IconButton.filledTonal(
                      tooltip: 'Use current location',
                      onPressed: _locating ? null : _useCurrentLocation,
                      icon: _locating
                          ? const SizedBox(
                              width: 18, height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.my_location),
                    ),
                  ],
                ),
                if (_searchError != null)
                  Padding(
                    padding: const EdgeInsets.only(top: AppSpacing.sm),
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: Text(
                        _searchError!,
                        style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                      ),
                    ),
                  ),
              ],
            ),
          ),

          Expanded(
            child: Stack(
              children: [
                FlutterMap(
                  mapController: _map,
                  options: MapOptions(
                    initialCenter: point ?? _fallbackCentre,
                    initialZoom: point == null ? 4 : 15,
                    // Tap anywhere to place the pin, as on web.
                    onTap: (_, latLng) => _select(latLng, recentre: false),
                  ),
                  children: [
                    TileLayer(
                      urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                      userAgentPackageName: 'com.neusaat.avenza',
                    ),
                    if (point != null) ...[
                      CircleLayer(
                        circles: [
                          CircleMarker(
                            point: point,
                            radius: _radius.toDouble(),
                            useRadiusInMeter: true,
                            color: AppColors.brand500.withValues(alpha: 0.15),
                            borderColor: AppColors.brand500,
                            borderStrokeWidth: 2,
                          ),
                        ],
                      ),
                      MarkerLayer(
                        markers: [
                          Marker(
                            point: point,
                            width: 44,
                            height: 44,
                            alignment: Alignment.topCenter,
                            child: const Icon(Icons.location_on, size: 44, color: AppColors.brand500),
                          ),
                        ],
                      ),
                    ],
                  ],
                ),

                // Search suggestions float over the map, as on web.
                if (_suggestions.isNotEmpty)
                  Positioned(
                    left: AppSpacing.lg,
                    right: AppSpacing.lg,
                    top: AppSpacing.sm,
                    child: Material(
                      elevation: 4,
                      borderRadius: BorderRadius.circular(AppRadius.md),
                      clipBehavior: Clip.antiAlias,
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxHeight: 240),
                        child: ListView.separated(
                          shrinkWrap: true,
                          itemCount: _suggestions.length,
                          separatorBuilder: (_, __) => const Divider(height: 1),
                          itemBuilder: (_, i) {
                            final suggestion = _suggestions[i];
                            return ListTile(
                              dense: true,
                              leading: const Icon(Icons.place_outlined, size: 18),
                              title: Text(
                                suggestion.label,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.bodySm,
                              ),
                              onTap: () {
                                FocusScope.of(context).unfocus();
                                _searchCtrl.clear();
                                _select(LatLng(suggestion.lat, suggestion.lng));
                              },
                            );
                          },
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),

          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      const Text('Catchment radius', style: AppTextStyles.labelMd),
                      const Spacer(),
                      Text('$_radius m', style: AppTextStyles.labelMd),
                    ],
                  ),
                  if (widget.radiusEditable)
                    Slider(
                      value: _radius.toDouble().clamp(widget.minRadius, widget.maxRadius).toDouble(),
                      min: widget.minRadius.toDouble(),
                      max: widget.maxRadius.toDouble(),
                      divisions: ((widget.maxRadius - widget.minRadius) / 5).round(),
                      label: '$_radius m',
                      onChanged: (value) => setState(() => _radius = value.round()),
                    )
                  else
                    Padding(
                      padding: const EdgeInsets.only(top: AppSpacing.xs),
                      child: Text(
                        'Set by your company. A manager or admin can widen it.',
                        style: AppTextStyles.bodySm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                      ),
                    ),
                  const SizedBox(height: AppSpacing.sm),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(AppSpacing.md),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.surfaceContainerHigh,
                      borderRadius: BorderRadius.circular(AppRadius.md),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          point == null
                              ? 'Tap the map, search, or use your current location.'
                              : 'Lat ${point.latitude.toStringAsFixed(6)}, '
                                  'Lng ${point.longitude.toStringAsFixed(6)}'
                                  '${_resolving ? ' (resolving address…)' : ''}',
                          style: AppTextStyles.labelMd.copyWith(
                            color: theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                        if (_address != null) ...[
                          const SizedBox(height: AppSpacing.xs),
                          Text(_address!, style: AppTextStyles.bodySm),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: AppSpacing.md),
                  FilledButton(
                    onPressed: point == null ? null : _save,
                    child: const Text('Use this location'),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
