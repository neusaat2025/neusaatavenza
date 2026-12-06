import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/theme/tokens.dart';
import '../../features/clients/add_client_location.dart';
import 'proposed_location_map.dart';

class ClientLocationMap extends ConsumerStatefulWidget {
  const ClientLocationMap({
    required this.latitude,
    required this.longitude,
    this.height = 200,
    this.onEdit,
    this.addLocationPath,
    super.key,
  });

  final dynamic latitude;
  final dynamic longitude;
  final double height;
  final VoidCallback? onEdit;

  /// The client's API path (e.g. `/chemists/abc`). When set and the client has
  /// no location yet, an "Add location" button lets the rep save one on site.
  final String? addLocationPath;

  static double? coordinate(dynamic value, {required bool latitude}) {
    final parsed = value is num ? value.toDouble() : double.tryParse(value?.toString() ?? '');
    if (parsed == null || !parsed.isFinite) return null;
    if (latitude && (parsed < -90 || parsed > 90)) return null;
    if (!latitude && (parsed < -180 || parsed > 180)) return null;
    return parsed;
  }

  @override
  ConsumerState<ClientLocationMap> createState() => _ClientLocationMapState();
}

class _ClientLocationMapState extends ConsumerState<ClientLocationMap> {
  /// Set once the rep saves a location here, so the pin shows at once rather
  /// than after the screen next reloads the client.
  ({double lat, double lng})? _added;
  bool _saving = false;

  Future<void> _add() async {
    setState(() => _saving = true);
    final saved = await AddClientLocation.run(context, ref, path: widget.addLocationPath!);
    if (!mounted) return;
    setState(() {
      _saving = false;
      if (saved != null) _added = saved;
    });
  }

  @override
  Widget build(BuildContext context) {
    final lat = _added?.lat ?? ClientLocationMap.coordinate(widget.latitude, latitude: true);
    final lng = _added?.lng ?? ClientLocationMap.coordinate(widget.longitude, latitude: false);
    if (lat == null || lng == null) {
      return Container(
        width: double.infinity,
        padding: const EdgeInsets.all(AppSpacing.md),
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(AppRadius.lg),
        ),
        child: Row(children: [
          const Icon(Icons.location_off_outlined, size: 18),
          const SizedBox(width: AppSpacing.sm),
          const Expanded(child: Text('No map location recorded')),
          if (widget.addLocationPath != null)
            FilledButton.tonalIcon(
              onPressed: _saving ? null : _add,
              icon: const Icon(Icons.add_location_alt_outlined, size: 18),
              label: Text(_saving ? 'Locating…' : 'Add location'),
            )
          else if (widget.onEdit != null)
            TextButton(onPressed: widget.onEdit, child: const Text('Edit')),
        ]),
      );
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      ProposedLocationMap(proposedLat: lat, proposedLng: lng, height: widget.height),
      Align(
        alignment: Alignment.centerLeft,
        child: TextButton.icon(
          onPressed: () => launchUrl(
            Uri.parse('https://www.google.com/maps/search/?api=1&query=$lat,$lng'),
            mode: LaunchMode.externalApplication,
          ),
          icon: const Icon(Icons.open_in_new, size: 16),
          label: const Text('Open in Maps'),
        ),
      ),
    ]);
  }
}
