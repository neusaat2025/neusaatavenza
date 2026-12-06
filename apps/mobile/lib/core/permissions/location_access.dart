import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

/// Why the app cannot read a location right now — or that it can.
///
/// Four states, not two, because the recovery differs for each and the app used
/// to collapse them. Twenty-two call sites checked permission by hand, three of
/// them also checked whether location services were switched on, and **none**
/// offered a way out of a permanent denial: once a rep tapped "Don't allow"
/// twice, `requestPermission()` returns `deniedForever` without showing a
/// dialog at all, so every later attempt failed silently and forever.
///
/// There is deliberately **no** "granted only while in use" state, and no way to
/// ask for background location. This app does not use background location: the
/// field-day route is recorded by a location foreground service, which runs with
/// the app backgrounded and the screen off on a while-in-use grant, so the
/// manifest omits ACCESS_BACKGROUND_LOCATION on purpose (and stays clear of
/// Play's special-declaration review).
///
/// A `whileInUseOnly` state existed here once, and it made check-in impossible.
/// With no background permission in the manifest, geolocator returns
/// `whileInUse` unconditionally on Android 10+ — so a caller that treated it as
/// insufficient could never be satisfied by any rep on any device, and the only
/// recovery it offered was a settings page with no such toggle on it. If a future
/// feature genuinely needs location with no foreground service, the manifest
/// permission has to come first; `permission_recovery_test.dart` enforces that
/// order.
enum LocationAccess {
  /// Ready to read a position.
  granted,

  /// The device's location setting is off. No permission dialog will help —
  /// this needs the system location screen.
  serviceDisabled,

  /// Refused, but the system will still show the prompt if asked again.
  denied,

  /// Refused permanently ("Don't ask again", or a second refusal on newer
  /// Android). The only route back is the app's settings page; asking again
  /// returns instantly with no dialog shown, which is what made this look like
  /// the app being broken rather than a permission being off.
  deniedForever,
}

extension LocationAccessX on LocationAccess {
  bool get isGranted => this == LocationAccess.granted;

  /// Whether opening a settings screen is the only way forward.
  bool get needsSettings =>
      this == LocationAccess.deniedForever || this == LocationAccess.serviceDisabled;

  /// What to tell the rep. Deliberately describes the *state*, not the feature —
  /// the caller adds why it needs location.
  String get message => switch (this) {
        LocationAccess.granted => '',
        LocationAccess.serviceDisabled =>
          'Location is switched off on this device.',
        LocationAccess.denied =>
          'This app does not have permission to use your location.',
        LocationAccess.deniedForever =>
          'Location permission was permanently denied, so the app can no longer ask for it.',
      };

  /// The label for the button that actually fixes it.
  String get actionLabel => switch (this) {
        LocationAccess.serviceDisabled => 'Turn on location',
        LocationAccess.deniedForever => 'Open settings',
        _ => 'Allow',
      };
}

/// Reading and requesting location permission, in one place.
///
/// Every site used to inline its own `checkPermission()` / `requestPermission()`
/// pair with slightly different handling, which is how the permanent-denial case
/// came to be unhandled everywhere at once.
class LocationAccessService {
  const LocationAccessService();

  /// What the current state is, without prompting.
  Future<LocationAccess> check() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      return LocationAccess.serviceDisabled;
    }
    return _classify(await Geolocator.checkPermission());
  }

  /// Ask for permission if the system will still show a prompt, and report what
  /// the answer was.
  ///
  /// Never throws: a rep on a device where the platform channel misbehaves gets
  /// a refusal they can act on rather than a crash inside a check-in.
  Future<LocationAccess> ensure() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        return LocationAccess.serviceDisabled;
      }

      var permission = await Geolocator.checkPermission();
      // Only `denied` is worth asking about. Requesting on `deniedForever`
      // returns immediately with the same value and shows the rep nothing,
      // which is exactly what made this feel like a hang.
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      return _classify(permission);
    } catch (_) {
      // Treated as an ordinary denial so the caller shows its normal recovery
      // rather than an error nobody can act on.
      return LocationAccess.denied;
    }
  }

  /// `whileInUse` is a grant, full stop.
  ///
  /// It is also the *only* grant Android 10+ reports for this app, since the
  /// manifest declares no background location permission — so treating it as
  /// anything less than granted refuses every rep on every device.
  LocationAccess _classify(LocationPermission permission) {
    return switch (permission) {
      LocationPermission.always || LocationPermission.whileInUse => LocationAccess.granted,
      LocationPermission.deniedForever => LocationAccess.deniedForever,
      LocationPermission.denied || LocationPermission.unableToDetermine =>
        LocationAccess.denied,
    };
  }

  /// Open whichever settings screen actually resolves [access].
  ///
  /// The distinction matters: sending someone to the app's permission page when
  /// their device location is switched off shows them a permission that is
  /// already granted, and nothing changes.
  Future<void> openSettingsFor(LocationAccess access) async {
    if (access == LocationAccess.serviceDisabled) {
      await Geolocator.openLocationSettings();
    } else {
      await Geolocator.openAppSettings();
    }
  }
}

/// Provided rather than a bare global so a test can substitute it.
///
/// The platform channel behind `Geolocator` is unavailable under
/// `flutter_test`, so a const instance would make every screen that gates on
/// location impossible to widget-test — the gate would refuse and the flow
/// under test would never run.
final locationAccessServiceProvider =
    Provider<LocationAccessService>((ref) => const LocationAccessService());
