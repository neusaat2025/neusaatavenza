import 'dart:io';
import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart' show XFile;
import 'package:sqflite/sqflite.dart';
import 'package:uuid/uuid.dart';
import 'package:geolocator/geolocator.dart';

import '../../core/api/field_day_api.dart';
import '../../core/db/app_database.dart';
import '../../core/db/offline_queue.dart';
import '../../core/location/tracking_reliability.dart';
import '../../core/config/app_config.dart';
import '../../core/location/field_day_tracking_service.dart';
import '../../core/location/location_integrity_service.dart';
import '../../core/notifications/notifications_service.dart';
import '../../core/selfie/selfie_service.dart';
import 'field_day_progress.dart';

class FieldDayLocationAccuracyException implements Exception {
  const FieldDayLocationAccuracyException(this.message);
  final String message;
  @override
  String toString() => message;
}

class PreparedFieldDayStopAction {
  PreparedFieldDayStopAction({
    required this.key,
    required this.sessionId,
    required this.stopId,
    required this.action,
    required this.mutationId,
    required this.occurredAt,
    required this.integrity,
    required this.outcome,
    this.photoId,
    this.photo,
    this.selfiePayload,
  });

  final String key;
  final String sessionId;
  final String stopId;
  final String action;
  final String mutationId;
  final DateTime occurredAt;
  final LocationIntegrityPayload? integrity;
  final Map<String, dynamic>? outcome;
  final String? photoId;
  final XFile? photo;
  final Map<String, dynamic>? selfiePayload;
  bool photoUploaded = false;
}

class FieldDayController extends AsyncNotifier<FieldDaySessionModel?> {
  static const _uuid = Uuid();
  final Map<String, String> _activeStopActions = {};

  @override
  Future<FieldDaySessionModel?> build() async {
    FieldDaySessionModel? session;
    try {
      // Watched, so a sign-out (which rebuilds the API client) clears the
      // previous person's field day from memory.
      session = await ref.watch(fieldDayApiProvider).today();
      if (session != null) session = await _overlayPending(session);
      if (session != null) await _persist(session);
    } catch (_) {
      session = await _cached();
    }
    if (session?.active == true) {
      unawaited(ref.read(fieldDayTrackingServiceProvider).start(session!.id, initialSequence: session.lastSequence, segmentId: session.openSegment?.id, evidenceToken: session.evidenceUploadToken, segmentStartedAt: session.openSegment?.startedAt, transportPolicy: session.transportPolicy));
    }
    return session;
  }

  Future<void> refresh() async {
    final previous = state.valueOrNull;
    final refreshed = await AsyncValue.guard(() async {
      var session = await ref.read(fieldDayApiProvider).today();
      if (session != null) session = await _overlayPending(session);
      if (session != null) await _persist(session);
      if (session?.active == true) {
        await ref.read(fieldDayTrackingServiceProvider).start(session!.id, initialSequence: session.lastSequence, segmentId: session.openSegment?.id, evidenceToken: session.evidenceUploadToken, segmentStartedAt: session.openSegment?.startedAt, transportPolicy: session.transportPolicy);
      } else {
        await ref.read(fieldDayTrackingServiceProvider).stop();
      }
      return session;
    });
    state = refreshed.hasError && previous != null ? AsyncData(previous) : refreshed;
  }

  Future<FieldDaySessionModel> _overlayPending(FieldDaySessionModel session) async {
    final queue = await ref.read(offlineQueueProvider.future);
    final pending = await queue.peek(limit: 10000);
    final simplified = (await ref.read(fieldDayConfigProvider.future)).simplifiedStops;
    final json = session.toJson();
    final claimedVisits = <String>{};
    json['stops'] = session.stops.map((stop) {
      final row = stop.toJson();
      if (stop.isFinished) return row;
      for (final op in pending) {
        if (op.endpoint.startsWith('/field-days/${session.id}/stops/${stop.id}/')) {
          row['pendingSync'] = true;
          row['status'] = switch (op.endpoint.split('/').last) {
            'arrive' => simplified ? 'checked_in' : 'arrived',
            'check-in' => 'checked_in', 'complete' => 'completed', _ => 'skipped',
          };
        }
        if (!['completed', 'skipped', 'missed'].contains(row['status']) &&
            !claimedVisits.contains(op.id) && op.endpoint == '/visits' &&
            op.payload['${stop.entityType}Id'] == stop.entityId &&
            op.payload['status'] != 'planned' && op.payload['outcome'] != 'missed') {
          final occurred = DateTime.tryParse(op.payload['date']?.toString() ?? '')?.toLocal();
          final start = session.startedAt.toLocal();
          if (occurred != null && occurred.year == start.year && occurred.month == start.month && occurred.day == start.day) {
            claimedVisits.add(op.id);
            row['status'] = 'completed';
            row['pendingSync'] = true;
            break;
          }
        }
      }
      return row;
    }).toList();
    return FieldDaySessionModel.fromJson(json);
  }

  /// Starts a field day.
  ///
  /// Whether the day started is reported through [state] as usual. The return
  /// value answers a narrower question: **will the tracking notification be
  /// visible?** It is false when the rep declines notification permission, so
  /// the caller can warn that recording is running without its banner.
  ///
  /// Declining does not stop the day. Android runs the foreground service
  /// either way, and blocking someone from starting work over a notification
  /// prompt helps nobody.
  Future<bool> startDay() async {
    final progress = ref.read(fieldDayProgressProvider.notifier);
    // Refuses a second attempt while the first is still running. The button is
    // disabled too, but a tap that lands in the same frame — or a caller from
    // another screen — reaches here regardless, and two check-ins race to
    // create two segments.
    if (!progress.begin(FieldDayAction.checkIn)) return true;

    final previous = state.valueOrNull;
    state = const AsyncLoading();
    var notificationsVisible = true;
    try {
      final integrity = await ref.read(locationIntegrityServiceProvider).capture();
      if (integrity == null) throw StateError('Allow precise location before starting your field day.');
      progress.to(FieldDayPhase.verifying);
      if (integrity.vpnActive) throw StateError('VPN is active. Turn it off before starting your field day.');
      if (integrity.isMocked) throw StateError('Location could not be verified. Disable mock location and retry.');
      progress.to(FieldDayPhase.capturing);
      final photo = await ref.read(selfieServiceProvider).capture();
      if (photo == null) throw StateError('A start-of-day selfie is required.');

      // Asked here, once the blocking checks have passed, so the prompt arrives
      // with obvious context — the next thing the rep sees is the tracking
      // banner it governs. Both activation paths below start the foreground
      // service, so this has to come before either.
      notificationsVisible =
          await ref.read(notificationsServiceProvider).ensureNotificationsAllowed();

      final sessionId = _uuid.v4();
      final selfieId = _uuid.v4();
      final mutationId = _uuid.v4();
      // Built through the shared helper so the online submit and this offline
      // payload cannot drift — and so the capture carries the same fix that is
      // sent as start evidence.
      final startSelfiePayload = selfiePayload(
        bytes: await photo.readAsBytes(),
        purpose: 'field_day_start',
        clientId: selfieId,
        at: integrity,
      );
      final startPayload = {
        'clientMutationId': mutationId,
        'clientSessionId': sessionId,
        if (Platform.isAndroid) 'transportCapability': 'field_transport_v1',
        'timezone': 'Asia/Kolkata',
        'selfieId': selfieId,
        'verificationState': 'verified',
        'evidence': _evidence(integrity),
      };

      try {
        progress.to(FieldDayPhase.uploading);
        await ref.read(selfieServiceProvider).submit(
          file: photo, purpose: 'field_day_start', clientId: selfieId, at: integrity,
        );
        progress.to(FieldDayPhase.submitting);
        final session = await ref.read(fieldDayApiProvider).start(startPayload);
        await _activate(session);
      } on DioException catch (error) {
        if (error.response != null) rethrow;
        final queue = await ref.read(offlineQueueProvider.future);
        await queue.enqueue(op: 'field-day.selfie', endpoint: '/selfie/submit', method: 'POST',
          payload: startSelfiePayload, module: 'live', entityType: 'selfie', entityId: selfieId);
        await queue.enqueue(op: 'field-day.start', endpoint: '/field-days/start', method: 'POST',
          payload: {...startPayload, 'verificationState': 'pending_offline'}, module: 'live',
          entityType: 'field_day', entityId: sessionId);
        // Offline. When this is a *resume* the day already exists locally, so
        // keep its stops, its earlier segments and its sequence watermark —
        // rebuilding from nothing would restart the point counter and wipe the
        // stop progress the rep earned this morning.
        final resuming = previous != null && previous.resumable && previous.stops.isNotEmpty;
        final base = resuming ? previous : null;
        final provisional = FieldDaySessionModel(
          id: base?.id ?? sessionId,
          status: 'active',
          startedAt: base?.startedAt ?? integrity.capturedAt,
          stops: base?.stops ?? const [],
          segments: [
            ...?base?.segments.where((segment) => !segment.isOpen),
            FieldDaySegmentModel(
              id: 'pending:$mutationId',
              sequence: (base?.segments.length ?? 0) + 1,
              status: 'active',
              startedAt: integrity.capturedAt,
              distanceKm: 0,
            ),
          ],
          lastSequence: base?.lastSequence ?? 0,
          trackingHealth: 'offline',
          requiresReview: true,
          distanceKm: base?.distanceKm ?? 0,
        );
        await _activate(provisional);
      }
      progress.succeed();
    } catch (error, stack) {
      state = AsyncError(error, stack);
      progress.fail(_message(error), permissionDenied: _isPermissionDenied(error));
      if (previous != null) unawaited(Future<void>.delayed(const Duration(seconds: 3), () => state = AsyncData(previous)));
    }
    // The day may not have started at all — that is reported through `state`.
    // This only says whether the banner would be visible if it did.
    return notificationsVisible;
  }

  /// The readable half of an error. `StateError.toString()` prefixes every
  /// message with "Bad state: ", which is not something to put on a button.
  /// Whether this failure is a refused permission, which needs a settings trip
  /// rather than a retry.
  static bool _isPermissionDenied(Object error) =>
      error is SelfieCaptureException && error.permissionDenied;

  static String _message(Object error) => readableError(error);

  /// What to show a rep for a failure: the server's own sentence when it sent
  /// one, never the raw exception (which read "DioException [bad response]:
  /// ... status code of 409 ..." on the field-day card before 2026-12-06).
  static String readableError(Object error) {
    if (error is StateError) return error.message;
    if (error is DioException) {
      final data = error.response?.data;
      if (data is Map && data['message'] is String) return data['message'] as String;
      if (data is Map && data['error'] is String) return data['error'] as String;
      if (error.response != null) return 'The server could not do this just now. Try again, or tell your manager if it keeps happening.';
      return 'Could not reach the server. Your work is saved and will sync.';
    }
    return error.toString();
  }

  Future<PreparedFieldDayStopAction> prepareStopAction(
    FieldDayStopModel stop,
    String action, {
    Map<String, dynamic>? outcome,
  }) async {
    final session = state.valueOrNull;
    if (session == null || !session.active) {
      throw const SelfieCaptureException('Check in to start your day before updating this stop.');
    }
    final key = '${session.id}:${stop.id}:$action';
    if (_activeStopActions.containsKey(key)) {
      throw const SelfieCaptureException('This stop action is already in progress.');
    }
    final mutationId = _uuid.v4();
    // Reserve the key before any camera/GPS await so two rapid taps cannot
    // prepare two mutations or open two camera activities.
    _activeStopActions[key] = mutationId;

    try {
    LocationIntegrityPayload? integrity;
    String? photoId;
    integrity = await ref.read(locationIntegrityServiceProvider).capture(
            preferredPosition: ref.read(currentFieldPositionProvider),
          );
      if (integrity == null) {
        // Not StateError: its `toString()` prefixes "Bad state:", which reads
        // as a crash to a rep who simply needs to step outside for a fix.
        throw const SelfieCaptureException(
          'Waiting for a precise location. Move somewhere with a clearer view of the sky and try again.',
        );
      }
      if (integrity.vpnActive) {
        throw const SelfieCaptureException(
          'VPN is active. Turn it off before updating this field-day stop.',
        );
      }
      if (integrity.isMocked) {
        throw const SelfieCaptureException(
          'Location could not be verified. Disable mock location and retry.',
        );
      }
      if (action != 'skip' && (integrity.accuracy <= 0 || integrity.accuracy > 100)) {
        throw FieldDayLocationAccuracyException(
          'Location accuracy is ${integrity.accuracy.round()} m. Move somewhere with a clearer view of the sky and retry location.',
        );
      }
    // Prepared up front so the offline branch below can queue it. The submit
    // itself used to sit *outside* the try that handles the offline
    // `DioException`, so with no signal it threw before the stop action was ever
    // enqueued — no queue row, no local state change, and the rep's check-in
    // silently evaporated. `startDay()` has always handled this correctly.
    Map<String, dynamic>? stopSelfiePayload;
    XFile? stopPhoto;
    if (action == 'check-in' &&
        !(await ref.read(fieldDayConfigProvider.future)).simplifiedStops) {
      stopPhoto = await ref.read(selfieServiceProvider).capture();
      if (stopPhoto == null) {
        // Null means the rep backed out of the camera, which is a choice rather
        // than a fault — say what is needed, not what went wrong.
        throw const SelfieCaptureException(
          'A check-in photo is required for this stop.',
        );
      }
      photoId = _uuid.v4();
      stopSelfiePayload = selfiePayload(
        bytes: await stopPhoto.readAsBytes(),
        purpose: 'field_day_stop',
        clientId: photoId,
        at: integrity,
      );
    }
    final prepared = PreparedFieldDayStopAction(
      key: key,
      sessionId: session.id,
      stopId: stop.id,
      action: action,
      mutationId: mutationId,
      occurredAt: DateTime.now().toUtc(),
      integrity: integrity,
      outcome: outcome,
      photoId: photoId,
      photo: stopPhoto,
      selfiePayload: stopSelfiePayload,
    );
    return prepared;
    } catch (_) {
      _activeStopActions.remove(key);
      rethrow;
    }
  }

  Future<bool> submitPreparedStopAction(
    PreparedFieldDayStopAction prepared, {
    String? reason,
  }) async {
    if (_activeStopActions[prepared.key] != prepared.mutationId) {
      throw const SelfieCaptureException('This stop action is no longer active. Retry it.');
    }
    final payload = <String, dynamic>{
      'clientMutationId': prepared.mutationId,
      'occurredAt': prepared.occurredAt.toIso8601String(),
      if (prepared.integrity != null) 'evidence': _evidence(prepared.integrity!),
      if (prepared.photoId != null) 'photoVerificationId': prepared.photoId,
      if (reason != null) 'deviationReason': reason,
      if (prepared.outcome != null) 'meetingOutcome': prepared.outcome,
    };
    final queue = await ref.read(offlineQueueProvider.future);
    final simplified = (await ref.read(fieldDayConfigProvider.future)).simplifiedStops;
    if (simplified && prepared.photo == null) {
      final current = state.valueOrNull;
      final stop = current?.stops.where((s) => s.id == prepared.stopId).firstOrNull;
      final evidence = prepared.integrity;
      if (stop?.lat != null && stop?.lng != null && evidence != null && reason == null) {
        final distance = Geolocator.distanceBetween(stop!.lat!, stop.lng!, evidence.latitude, evidence.longitude);
        if (distance - evidence.accuracy > stop.geofenceMeters) {
          final options = RequestOptions(path: '/field-days/${prepared.sessionId}/stops/${prepared.stopId}');
          throw DioException(requestOptions: options, response: Response(requestOptions: options, statusCode: 422,
            data: {'error': 'outside_checkpoint', 'message': 'A reason is required outside the checkpoint area.',
              'details': {'measuredDistanceMeters': distance, 'radiusMeters': stop.geofenceMeters}}));
        }
      }
      await queue.enqueue(op: 'field-day.stop.${prepared.action}',
        endpoint: '/field-days/${prepared.sessionId}/stops/${prepared.stopId}/${prepared.action}',
        method: 'POST', payload: payload, submissionKey: prepared.mutationId,
        module: 'live', entityType: 'field_day_stop', entityId: prepared.stopId);
      if (current != null) {
        final local = await _overlayPending(current);
        await _persist(local);
        state = AsyncData(local);
      }
      _activeStopActions.remove(prepared.key);
      return false;
    }
    // Attendance photos keep their existing online verification. Stop actions
    // are journalled before transmission and replay with the same identity.
    if (prepared.photo == null) {
      await queue.enqueue(op: 'field-day.stop.${prepared.action}',
        endpoint: '/field-days/${prepared.sessionId}/stops/${prepared.stopId}/${prepared.action}',
        method: 'POST', payload: payload, submissionKey: prepared.mutationId,
        initialDelay: const Duration(seconds: 90),
        module: 'live', entityType: 'field_day_stop', entityId: prepared.stopId);
    }
    try {
      if (prepared.photo != null && !prepared.photoUploaded) {
        await ref.read(selfieServiceProvider).submit(
          file: prepared.photo!,
          purpose: 'field_day_stop',
          clientId: prepared.photoId!,
          at: prepared.integrity,
        );
        prepared.photoUploaded = true;
      }
      await ref.read(fieldDayApiProvider).stopAction(
            prepared.sessionId,
            prepared.stopId,
            prepared.action,
            payload,
          );
      if (prepared.photo == null) await queue.discard(prepared.mutationId);
    } on DioException catch (error) {
      final status = error.response?.statusCode;
      if (status != null && status < 500 && ![401, 408, 425, 429].contains(status)) {
        if (prepared.photo == null) await queue.discard(prepared.mutationId);
        rethrow;
      }
      // Selfie first: the stop action references it by id, and the queue
      // replays strictly in insertion order.
      if (prepared.selfiePayload != null && !prepared.photoUploaded) {
        await queue.enqueue(
          op: 'field-day.stop.selfie', endpoint: '/selfie/submit', method: 'POST',
          payload: prepared.selfiePayload!, module: 'live', entityType: 'selfie', entityId: prepared.photoId,
        );
      }
      if (prepared.photo != null) {
        await queue.enqueue(
        op: 'field-day.stop.${prepared.action}', endpoint: '/field-days/${prepared.sessionId}/stops/${prepared.stopId}/${prepared.action}',
        method: 'POST', payload: payload, module: 'live', entityType: 'field_day_stop', entityId: prepared.stopId,
      );
      }
      final current = state.valueOrNull;
      if (current != null) {
        final simplified = (await ref.read(fieldDayConfigProvider.future)).simplifiedStops;
        final json = current.toJson();
        json['stops'] = current.stops.map((stop) {
          final row = stop.toJson();
          if (stop.id == prepared.stopId) {
            row['pendingSync'] = true;
            row['status'] = switch (prepared.action) {
            'arrive' => simplified ? 'checked_in' : 'arrived',
            'check-in' => 'checked_in', 'complete' => 'completed', _ => 'skipped',
          };
          }
          return row;
        }).toList();
        final local = FieldDaySessionModel.fromJson(json);
        await _persist(local);
        state = AsyncData(local);
      }
      _activeStopActions.remove(prepared.key);
      return false;
    }
    _activeStopActions.remove(prepared.key);
    unawaited(refresh());
    return true;
  }

  void discardPreparedStopAction(PreparedFieldDayStopAction prepared) {
    if (_activeStopActions[prepared.key] == prepared.mutationId) {
      _activeStopActions.remove(prepared.key);
    }
  }

  Future<void> stopAction(FieldDayStopModel stop, String action,
      {String? reason, Map<String, dynamic>? outcome}) async {
    final prepared = await prepareStopAction(stop, action, outcome: outcome);
    try {
      await submitPreparedStopAction(prepared, reason: reason);
    } catch (_) {
      discardPreparedStopAction(prepared);
      rethrow;
    }
  }

  /// Finish the day.
  ///
  /// [requireSelfie] mirrors the tenant's `fieldDayRequireEndSelfie` setting,
  /// which `GET /field-days/config` advertises and `checkout()` now enforces
  /// server-side. Until this was wired the client never captured an end selfie
  /// at all, so any tenant that switched the setting on would have had every
  /// checkout rejected with a 422.
  Future<void> checkout({bool requireSelfie = false}) async {
    final session = state.valueOrNull;
    if (session == null || !session.active) return;
    final progress = ref.read(fieldDayProgressProvider.notifier);
    // Same duplicate guard as `startDay`. A second check-out is harmless
    // server-side (it is idempotent) but it reopens the camera and re-runs the
    // GPS capture, which looks like a malfunction.
    if (!progress.begin(FieldDayAction.checkOut)) return;
    try {
      await _checkout(session, requireSelfie: requireSelfie, progress: progress);
      progress.succeed();
    } catch (error) {
      progress.fail(_message(error), permissionDenied: _isPermissionDenied(error));
      rethrow;
    }
  }

  Future<void> _checkout(
    FieldDaySessionModel session, {
    required bool requireSelfie,
    required FieldDayProgressNotifier progress,
  }) async {
    final integrity = await ref.read(locationIntegrityServiceProvider).capture();
    if (integrity == null) throw StateError('A fresh precise location is required to finish the field day.');
    progress.to(FieldDayPhase.verifying);
    // `startDay()` has always refused a mocked fix; checkout did not, so a rep
    // could start clean and finish somewhere else entirely. The server rejects
    // this too — checking here turns a 422 into a message that says what to do.
    if (integrity.isMocked) {
      throw StateError('Location could not be verified. Disable mock location and finish again.');
    }
    if (integrity.vpnActive) {
      throw StateError('VPN is active. Turn it off before checking out.');
    }

    // Captured before the network call so the offline branch can queue it too.
    String? endSelfieId;
    Map<String, dynamic>? endSelfiePayload;
    XFile? endPhoto;
    if (requireSelfie) {
      progress.to(FieldDayPhase.capturing);
      endPhoto = await ref.read(selfieServiceProvider).capture();
      if (endPhoto == null) throw StateError('An end-of-day selfie is required to check out.');
      endSelfieId = _uuid.v4();
      endSelfiePayload = selfiePayload(
        bytes: await endPhoto.readAsBytes(),
        purpose: 'field_day_checkout',
        clientId: endSelfieId,
        at: integrity,
      );
    }

    final mutationId = _uuid.v4();
    // Names the check-in this checkout ends. If it is queued and replays after
    // the rep has checked in again, the server ignores it instead of closing
    // the new check-in. A provisional offline segment has no server id yet;
    // the server then compares capture time against that segment's start.
    final segmentId = session.openSegment?.id;
    final payload = {
      'clientMutationId': mutationId,
      if (segmentId != null && !segmentId.startsWith('pending:')) 'segmentId': segmentId,
      'evidence': _evidence(integrity),
      'summary': {'completedStops': session.completedStops, 'plannedStops': session.stops.length},
      if (endSelfieId != null) 'endSelfieId': endSelfieId,
    };
    try {
      progress.to(FieldDayPhase.syncing);
      await ref.read(fieldDayTrackingServiceProvider).flush();
      if (endPhoto != null) {
        progress.to(FieldDayPhase.uploading);
        await ref.read(selfieServiceProvider).submit(
          file: endPhoto, purpose: 'field_day_checkout', clientId: endSelfieId, at: integrity,
        );
      }
      progress.to(FieldDayPhase.submitting);
      final completed = await ref.read(fieldDayApiProvider).checkout(session.id, payload);
      // Discard strays: the server refuses evidence outside an open check-in,
      // and a resume reuses this session id, so anything left would land in
      // the next segment.
      await ref.read(fieldDayTrackingServiceProvider).stop(discardPending: true);
      await _persist(completed);
      state = AsyncData(completed);
    } on DioException catch (error) {
      if (error.response != null) rethrow;
      final queue = await ref.read(offlineQueueProvider.future);
      // Selfie first — the checkout references it by id and the queue replays
      // in insertion order.
      if (endSelfiePayload != null) {
        await queue.enqueue(
          op: 'field-day.checkout.selfie', endpoint: '/selfie/submit', method: 'POST',
          payload: endSelfiePayload, module: 'live', entityType: 'selfie', entityId: endSelfieId,
        );
      }
      await queue.enqueue(
        op: 'field-day.checkout', endpoint: '/field-days/${session.id}/checkout', method: 'POST',
        payload: payload, module: 'live', entityType: 'field_day', entityId: session.id,
      );
      await ref.read(fieldDayTrackingServiceProvider).stop(discardPending: true);
      // `paused`, matching what the server will record once the queued
      // checkout replays. The day stays resumable offline: a rep who checks
      // out for lunch in a basement clinic must still be able to check back in
      // without a signal.
      final local = FieldDaySessionModel(
        id: session.id, status: 'paused', startedAt: session.startedAt,
        endedAt: integrity.capturedAt, effectiveCheckoutAt: integrity.capturedAt,
        stops: session.stops,
        segments: [
          for (final segment in session.segments)
            if (!segment.isOpen)
              segment
            else
              FieldDaySegmentModel(
                id: segment.id, sequence: segment.sequence, status: 'completed',
                startedAt: segment.startedAt, endedAt: integrity.capturedAt,
                effectiveEndAt: integrity.capturedAt, distanceKm: segment.distanceKm,
              ),
        ],
        lastSequence: session.lastSequence,
        trackingHealth: 'offline', requiresReview: session.requiresReview, distanceKm: session.distanceKm,
      );
      await _persist(local);
      state = AsyncData(local);
    }
  }

  Map<String, dynamic> _evidence(LocationIntegrityPayload value) => {
        'lat': value.latitude,
        'lng': value.longitude,
        'accuracy': value.accuracy,
        'speed': value.speed,
        'heading': value.heading,
        'isMocked': value.isMocked,
        'capturedAt': value.capturedAt.toUtc().toIso8601String(),
        'deviceEvidence': {
          'devModeEnabled': value.devModeEnabled,
          'mockPackageInstalled': value.mockPackageInstalled,
          'networkCountryCode': value.networkCountryCode,
          'cellTower': value.cellTower,
          'platform': value.platform,
          'sourceSessionId': value.sessionId,
          'vpnActive': value.vpnActive,
          'vpnDetectionSupported': value.vpnDetectionSupported,
          'rootDetected': value.rootDetected,
          'emulatorDetected': value.emulatorDetected,
          'appAttestationAvailable': false,
        },
      };

  Future<void> _activate(FieldDaySessionModel session) async {
    await _persist(session);
    state = AsyncData(session);
    await ref.read(fieldDayTrackingServiceProvider).start(session.id, initialSequence: session.lastSequence, segmentId: session.openSegment?.id, evidenceToken: session.evidenceUploadToken, segmentStartedAt: session.openSegment?.startedAt, transportPolicy: session.transportPolicy);
  }

  Future<void> _persist(FieldDaySessionModel session) async {
    final token = session.evidenceUploadToken;
    if (token != null) {
      unawaited(TrackingReliability.refreshEvidenceCredential(session.id, token, AppConfig.apiBaseUrl));
    }
    final db = await ref.read(appDatabaseProvider.future);
    await db.db.insert('field_day_state', {
      'id': session.id, 'payload': jsonEncode(session.toJson()), 'status': session.status,
      'last_sequence': session.lastSequence, 'updated_at': DateTime.now().millisecondsSinceEpoch,
    }, conflictAlgorithm: ConflictAlgorithm.replace);
  }

  Future<FieldDaySessionModel?> _cached() async {
    final db = await ref.read(appDatabaseProvider.future);
    final rows = await db.db.query('field_day_state', orderBy: 'updated_at DESC', limit: 1);
    if (rows.isEmpty) return null;
    return FieldDaySessionModel.fromJson(Map<String, dynamic>.from(jsonDecode(rows.first['payload'] as String) as Map));
  }
}

final fieldDayControllerProvider = AsyncNotifierProvider<FieldDayController, FieldDaySessionModel?>(FieldDayController.new);
