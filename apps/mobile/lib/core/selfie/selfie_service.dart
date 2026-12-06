import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';


import '../api/dio_client.dart';
import '../location/location_integrity_service.dart';

/// The exact body `POST /selfie/submit` expects.
///
/// Shared so the online call and the offline-queue payload cannot drift — the
/// field-day controller enqueues this same map when there is no signal, and a
/// selfie that replays without its location would lose the tie to the place it
/// was taken.
Map<String, dynamic> selfiePayload({
  required Uint8List bytes,
  String? visitId,
  bool livenessOk = true,
  String purpose = 'visit',
  String? clientId,
  LocationIntegrityPayload? at,
  String? livenessAttemptId,
  String? livenessNonce,
}) =>
    {
      if (visitId != null) 'visitId': visitId,
      'imageBase64': base64Encode(bytes),
      'livenessOk': livenessOk,
      'purpose': purpose,
      if (clientId != null) 'clientId': clientId,
      if (livenessAttemptId != null) 'livenessAttemptId': livenessAttemptId,
      if (livenessNonce != null) 'livenessNonce': livenessNonce,
      if (at != null) ...{
        'lat': at.latitude,
        'lng': at.longitude,
        'accuracy': at.accuracy,
        'isMocked': at.isMocked,
        'vpnActive': at.vpnActive,
        'vpnDetectionSupported': at.vpnDetectionSupported,
      },
    };

/// Phase 6 — Selfie verification client.
/// All selfie capture and upload is gated by a per-tenant flag fetched via
/// [isEnabled]. Server stores the image encrypted at rest and purges after
/// 90 days.
/// A camera problem the rep can do something about.
///
/// `toString()` is the message itself: these surface straight into a snack bar,
/// and Dart's default `Exception: ...` prefix reads as a crash rather than an
/// instruction.
class SelfieCaptureException implements Exception {
  const SelfieCaptureException(this.message, {this.permissionDenied = false});
  final String message;

  /// The camera was refused, rather than being busy or absent.
  ///
  /// Carried so the UI can offer a route to settings: once camera access has
  /// been refused twice the system stops prompting, and the message alone
  /// ("enable it in Settings") left the rep to find their own way there.
  final bool permissionDenied;

  @override
  String toString() => message;
}

class SelfieService {
  SelfieService(this._dio);
  final Dio _dio;

  Future<bool> isEnabled() async {
    try {
      final r = await _dio.get('/selfie/enabled');
      final data = r.data;
      if (data is Map && data['enabled'] is bool) return data['enabled'] as bool;
      return false;
    } on DioException {
      return false;
    }
  }

  /// Captures a front-camera selfie. Returns null when the rep cancels.
  ///
  /// `pickImage` does not merely return null on failure — it throws a
  /// `PlatformException` when the camera permission is denied, when no camera
  /// is available, or when another app holds it. That reached the rep as a raw
  /// framework exception on the check-in screen. Cancelling is a choice and
  /// returns null; everything else is a condition the rep can act on, so it is
  /// raised as [SelfieCaptureException] with wording that says what to do.
  Future<XFile?> capture() async {
    try {
      return await ImagePicker().pickImage(
        source: ImageSource.camera,
        // A hint, not a guarantee: some camera apps ignore it and open the
        // rear lens. The server-side check is what actually enforces a selfie.
        preferredCameraDevice: CameraDevice.front,
        imageQuality: 70,
        maxWidth: 1024,
      );
    } on PlatformException catch (error) {
      throw SelfieCaptureException(
        permissionDenied: error.code == 'camera_access_denied',
        switch (error.code) {
        'camera_access_denied' => 'Camera access is off.',
        'no_available_camera' => 'No camera is available on this device.',
        _ => 'The camera could not be opened. Close any other app using it and try again.',
      });
    }
  }

  /// Uploads a captured selfie. Returns the server record id on success.
  /// `livenessOk` should be true when on-device liveness checks pass; for
  /// the initial rollout we trust the camera capture and let manager review
  /// any anomalies via the location-review queue.
  /// [at] ties the capture to a place. A selfie without it proves only that
  /// someone photographed themselves, not that they were where they claimed —
  /// so every caller should pass the same integrity fix it sends as evidence.
  Future<String?> submit({
    required XFile file,
    String? visitId,
    bool livenessOk = true,
    String purpose = 'visit',
    String? clientId,
    LocationIntegrityPayload? at,
  }) async {
    Map<dynamic, dynamic> attempt;
    try {
      final issued = await _dio.post<dynamic>('/selfie/liveness-attempt', data: {'purpose': purpose});
      if (issued.data is! Map) throw const SelfieCaptureException('Could not start the secure liveness check. Retry.');
      attempt = issued.data as Map;
    } on DioException {
      // Do not let the controller turn this into an offline selfie queued with
      // a trusted boolean. A server nonce is mandatory evidence.
      throw const SelfieCaptureException('Connect to the internet to complete the secure liveness check.');
    }
    final attemptId = attempt['id']?.toString();
    final nonce = attempt['nonce']?.toString();
    if (attemptId == null || nonce == null) {
      throw const SelfieCaptureException('Could not start the secure liveness check. Retry.');
    }
    late final Response<dynamic> r;
    try {
      r = await _dio.post(
        '/selfie/submit',
        data: selfiePayload(
          bytes: await file.readAsBytes(),
          visitId: visitId,
          livenessOk: livenessOk,
          purpose: purpose,
          clientId: clientId,
          at: at,
          livenessAttemptId: attemptId,
          livenessNonce: nonce,
        ),
      );
    } on DioException catch (error) {
      // The secure attempt cannot be reconstructed by the generic offline
      // queue. Preserve a server error for the UI, but never downgrade this to
      // the legacy queued selfie payload without a nonce.
      final data = error.response?.data;
      final message = data is Map && data['message'] != null
          ? data['message'].toString()
          : 'The secure selfie could not be verified. Connect and retry the capture.';
      throw SelfieCaptureException(message);
    }
    final data = r.data;
    if (data is Map && data['id'] is String) return data['id'] as String;
    return null;
  }
}

final selfieServiceProvider = Provider<SelfieService>((ref) {
  return SelfieService(ref.watch(apiClientProvider));
});
