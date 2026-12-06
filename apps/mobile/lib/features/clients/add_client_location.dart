import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/dio_client.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/location_permission_gate.dart';
import '../../shared/widgets/proposed_location_map.dart';

/// A rep adds the location of a client that has none — typically one an admin
/// imported from Excel, which cannot carry a map pin.
///
/// Saved straight away (no manager approval) because there is nothing to
/// overwrite, and the reading itself is the evidence: the server accepts it only
/// when it is a real fix, precise to ±[maxAccuracyMetres] and taken in the last
/// few minutes — the rep has to be standing there. Changing an existing location
/// still goes through Edit, which needs approval.
class AddClientLocation {
  AddClientLocation._();

  /// Mirrors `FIRST_LOCATION_RULES.maxAccuracyMetres` on the server.
  static const double maxAccuracyMetres = 50;

  /// The request body for `POST /{clients}/:id/location`.
  static Map<String, dynamic> payload(Position fix) => {
        'lat': fix.latitude,
        'lng': fix.longitude,
        'accuracy': fix.accuracy,
        'capturedAt': fix.timestamp.toUtc().toIso8601String(),
        'isMocked': fix.isMocked,
      };

  /// Null when the fix is good enough; otherwise what to tell the rep.
  static String? problemWith(Position fix) {
    if (fix.isMocked) return 'This location could not be verified. Turn off any fake-location app and try again.';
    if (fix.accuracy > maxAccuracyMetres) {
      return 'GPS is only accurate to ±${fix.accuracy.round()} m. Step outside or near the entrance and try again.';
    }
    return null;
  }

  /// Runs the whole flow. Returns the saved position, or null if nothing was saved.
  static Future<({double lat, double lng})?> run(BuildContext context, WidgetRef ref, {required String path}) async {
    final allowed = await LocationPermissionGate.ensure(context, ref, reason: "record this client's location");
    if (!allowed || !context.mounted) return null;

    while (context.mounted) {
      Position fix;
      try {
        fix = await Geolocator.getCurrentPosition(
          locationSettings: const LocationSettings(accuracy: LocationAccuracy.best, timeLimit: Duration(seconds: 25)),
        );
      } catch (_) {
        if (context.mounted) showAppSnack(context, 'Could not get a GPS fix. Try again outdoors.', error: true);
        return null;
      }
      if (!context.mounted) return null;

      final problem = problemWith(fix);
      if (problem != null) {
        final retry = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            icon: const Icon(Icons.gps_not_fixed_rounded),
            title: const Text('Location not precise enough'),
            content: Text(problem),
            actions: [
              TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
              if (!fix.isMocked) FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Try again')),
            ],
          ),
        );
        if (retry == true) continue;
        return null;
      }

      final confirm = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text("Save this client's location?"),
          content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            ProposedLocationMap(proposedLat: fix.latitude, proposedLng: fix.longitude, height: 180),
            const SizedBox(height: 8),
            Text('Accurate to ±${fix.accuracy.round()} m. Save only when you are at the client\'s place.'),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
            FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Save location')),
          ],
        ),
      );
      if (confirm != true || !context.mounted) return null;

      try {
        await ref.read(apiClientProvider).post<dynamic>('$path/location', data: payload(fix));
        if (context.mounted) showAppSnack(context, 'Location saved');
        return (lat: fix.latitude, lng: fix.longitude);
      } on DioException catch (error) {
        if (!context.mounted) return null;
        final status = error.response?.statusCode;
        showAppSnack(
          context,
          status == 409
              ? 'This client already has a location. To change it, use Edit — it goes for approval.'
              : ApiFailure.from(error).message,
          error: true,
        );
        return null;
      }
    }
    return null;
  }
}
