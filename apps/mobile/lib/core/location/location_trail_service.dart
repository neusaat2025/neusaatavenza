import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../db/app_database.dart';

/// Location evidence attached to a visit submission.
///
/// This used to run its own 60-second GPS sampler writing to a local
/// `location_trail` table, plus a 5-minute uploader to `/mobile/trail-batch`.
/// **`start()` had no callers anywhere in the app**, so neither timer ever ran:
///
///   * `location_trail` was never written, so [recentSamplesForVisit] always
///     returned an empty list and every visit was submitted with no
///     `locationTrail` evidence — the anti-fraud field the API accepts at
///     `POST /visits` and stores in `LocationTrail`.
///   * `/mobile/trail-batch` was never called, so the server's `DailyTrail`
///     rows were never created.
///
/// The sampler is not revived. `FieldDayTrackingService` already streams
/// high-accuracy positions under a foreground service for the whole field day
/// and persists them to `field_day_points`; a second independent GPS stream
/// would double the battery cost to collect the same fixes. Evidence is read
/// from those points instead, and the server-side `DailyTrail` dependency was
/// removed in `/tracking/daily` and `/tracking/summary`.
class LocationTrailService {
  LocationTrailService(this._ref);
  final Ref _ref;

  static const int _maxAttachPerVisit = 10;

  /// The most recent captures around this visit, newest first, in the shape
  /// `TrailSample` validates in apps/api/src/routes/visits.ts.
  Future<List<Map<String, dynamic>>> recentSamplesForVisit(
      {int limit = _maxAttachPerVisit}) async {
    final dbAsync = _ref.read(appDatabaseProvider);
    final db = dbAsync.maybeWhen(data: (d) => d, orElse: () => null);
    if (db == null) return const [];

    List<Map<String, Object?>> rows;
    try {
      rows = await db.db.query(
        'field_day_points',
        orderBy: 'captured_at DESC',
        limit: limit,
      );
    } catch (error) {
      // Trail samples enrich the visit's integrity evidence, but a local
      // cache failure must never prevent the visit itself from being saved.
      // The field-day evidence remains in its durable outbox and can sync
      // independently after the database/provider recovers.
      if (isClosedDatabaseError(error)) {
        _ref.invalidate(appDatabaseProvider);
      }
      return const [];
    }

    final samples = <Map<String, dynamic>>[];
    for (final row in rows) {
      final decoded = _decode(row['payload']);
      if (decoded == null) continue;
      final lat = (decoded['lat'] as num?)?.toDouble();
      final lng = (decoded['lng'] as num?)?.toDouble();
      if (lat == null || lng == null) continue;
      samples.add({
        'lat': lat,
        'lng': lng,
        // `accuracy` is required by the schema; a missing value would 400 the
        // whole visit rather than just dropping the evidence.
        'accuracy': (decoded['accuracy'] as num?)?.toDouble() ?? 0.0,
        'speed': (decoded['speed'] as num?)?.toDouble(),
        'timestamp': decoded['capturedAt']?.toString() ??
            DateTime.fromMillisecondsSinceEpoch(row['captured_at'] as int)
                .toUtc()
                .toIso8601String(),
        'sessionId': row['session_id'],
      });
    }
    return samples;
  }

  static Map<String, dynamic>? _decode(Object? payload) {
    if (payload is! String) return null;
    try {
      final decoded = jsonDecode(payload);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      // A malformed row must not fail the visit submission it is attached to.
      return null;
    }
  }
}

final locationTrailServiceProvider =
    Provider<LocationTrailService>((ref) => LocationTrailService(ref));
