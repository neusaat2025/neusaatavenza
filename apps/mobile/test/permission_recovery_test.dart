// The app must never be stuck behind a permission it can no longer ask for.
//
// Android stops showing a permission prompt after the second refusal:
// `requestPermission()` then returns `deniedForever` *instantly*, with no
// dialog. The app checked location in twenty-two places and offered a route to
// settings in none of them, so a rep who had refused twice hit a feature that
// silently did nothing, every time, with no explanation and no way back short
// of knowing to open Android settings themselves.
//
// Two of those paths were worse than doing nothing: visit logging treated a
// refused permission as "no location available" and submitted the visit with
// **no location evidence at all** — the opposite of what the integrity checks
// exist for — and the field day threw a message telling the rep to allow a
// permission the system would no longer offer.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/permissions/location_access.dart';

void main() {
  group('the four states are told apart', () {
    test('granted is the only one that proceeds', () {
      expect(LocationAccess.granted.isGranted, isTrue);
      for (final other in LocationAccess.values.where((v) => v != LocationAccess.granted)) {
        expect(other.isGranted, isFalse, reason: '$other should not proceed');
      }
    });

    test('only the unaskable states send the user to settings', () {
      // Asking again works for a plain `denied`; it is a no-op for the rest,
      // which is exactly why they need a different route.
      expect(LocationAccess.deniedForever.needsSettings, isTrue);
      expect(LocationAccess.serviceDisabled.needsSettings, isTrue);
      expect(LocationAccess.denied.needsSettings, isFalse);
      expect(LocationAccess.granted.needsSettings, isFalse);
    });

    test('services-off is not the same as permission-denied', () {
      // The recovery differs: one needs the device location toggle, the other
      // the app's own permission page. Sending someone to the wrong one shows a
      // setting that is already correct and nothing changes.
      expect(LocationAccess.serviceDisabled.actionLabel, 'Turn on location');
      expect(LocationAccess.deniedForever.actionLabel, 'Open settings');
      expect(
        LocationAccess.serviceDisabled.message,
        isNot(LocationAccess.deniedForever.message),
      );
    });

    test('a while-in-use grant is a grant, and there is no lesser state', () {
      // There was a fifth state, `whileInUseOnly`, for callers wanting
      // background location — and it made the field day check-in unwinnable.
      // The manifest declares no ACCESS_BACKGROUND_LOCATION (the route is
      // recorded by a foreground service instead), and with that permission
      // absent geolocator reports `whileInUse` for *every* grant on Android 10+.
      // So the state was permanent for every rep on every device, and the only
      // recovery it offered was a settings page with no such toggle on it.
      //
      // Pinned as an exact set: a fifth state is where this went wrong, so
      // adding one should require reading why.
      expect(
        LocationAccess.values.map((v) => v.name).toList(),
        ['granted', 'serviceDisabled', 'denied', 'deniedForever'],
      );
    });

    test('every non-granted state has something to say', () {
      for (final state in LocationAccess.values.where((v) => v != LocationAccess.granted)) {
        expect(state.message, isNotEmpty, reason: '$state has no message');
        expect(state.actionLabel, isNotEmpty, reason: '$state has no action');
      }
    });
  });

  group('the blocking paths ask before they act', () {
    final visitLogging = File('lib/features/visits/visit_logging_screen.dart').readAsStringSync();
    final quickLog = File('lib/features/visits/quick_log_sheet.dart').readAsStringSync();
    final fieldDayButton = File('lib/features/field_day/field_day_action_button.dart').readAsStringSync();

    test('logging a visit asks, and skips capture when refused', () {
      // It used to call `capture()` regardless and treat null as "no location",
      // so a refused rep silently logged evidence-free visits forever.
      expect(visitLogging, contains('LocationPermissionGate.ensure('));
      expect(visitLogging, contains('if (hasLocation) {'));
    });

    test('a quick log does the same', () {
      expect(quickLog, contains('LocationPermissionGate.ensure('));
      expect(quickLog, contains('hasLocation'));
    });

    test('but neither blocks the visit outright', () {
      // A visit still has to be loggable when the rep genuinely cannot share
      // location — that is now a decision they make knowingly.
      for (final source in [visitLogging, quickLog]) {
        expect(source, contains('required: false'));
      }
    });

    test('starting a field day requires location, but only in the foreground', () {
      final start = fieldDayButton.substring(fieldDayButton.indexOf('LocationPermissionGate.ensure('));
      final call = start.substring(0, 300);
      // Required: a day may not start without a verified position, so there is
      // no "continue without location" here.
      expect(call, isNot(contains('required: false')));
      // But not background. This call used to ask for it, on the
      // reasonable-sounding grounds that the route is recorded while the app is
      // not in front — and every check-in was refused as a result. See the group
      // below for why the foreground grant is the whole requirement.
      expect(call, isNot(contains('needsBackground')));
    });

    test('a refused field-day permission offers settings, not a snack', () {
      // The snack said "enable it in Settings" and offered no way there.
      expect(fieldDayButton, contains('PermissionRecoveryDialog.show('));
      expect(fieldDayButton, contains('next.permissionDenied'));
    });
  });

  group('location is asked for in a way the manifest can actually satisfy', () {
    // The manifest discusses ACCESS_BACKGROUND_LOCATION at length in a comment
    // explaining why it is absent, so the comments have to go before asking
    // whether it is declared.
    final declared = File('android/app/src/main/AndroidManifest.xml')
        .readAsStringSync()
        .replaceAll(RegExp(r'<!--[\s\S]*?-->'), '');
    final tracking =
        File('lib/core/location/field_day_tracking_service.dart').readAsStringSync();

    test('the route is recorded by a foreground service, which is what makes '
        'while-in-use enough', () {
      // These two are the architecture the permission decision rests on: a
      // location foreground service keeps recording with the app backgrounded
      // and the screen off on a while-in-use grant. Drop either and the route
      // silently stops the moment the app leaves the foreground — and the fix
      // would be background location, which is a Play special-declaration
      // review rather than a one-line change.
      expect(declared, contains('android.permission.FOREGROUND_SERVICE_LOCATION'));
      expect(tracking, contains('foregroundNotificationConfig'));
    });

    test('the tracking service accepts a while-in-use grant', () {
      // The other half of the same invariant. Tightened to `always` here, the
      // check-in would succeed and then tracking would refuse to start — worse
      // than refusing up front, because the day would look begun.
      expect(tracking, contains('LocationPermission.whileInUse'));
    });

    test('nothing demands background location while the manifest omits it', () {
      // The rule, not the instance. `needsBackground` was a single parameter
      // with a single caller, and it cost every rep their check-in: geolocator
      // cannot report `always` without the manifest permission
      // (PermissionManager.checkPermissionStatus returns `whileInUse`
      // unconditionally on Android 10+ when it is absent), so any code path
      // requiring background access is unsatisfiable by construction.
      if (declared.contains('android.permission.ACCESS_BACKGROUND_LOCATION')) return;

      // Comments stripped first. The call site that carried this parameter now
      // explains at length why it no longer does, and a guard that forbade
      // *naming* the mistake would discourage recording it — which is the thing
      // most likely to stop it coming back.
      String code(String source) => source
          .replaceAll(RegExp(r'/\*[\s\S]*?\*/'), '')
          .replaceAll(RegExp(r'//[^\n]*'), '');

      final offenders = <String>[];
      for (final entity in Directory('lib').listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) continue;
        if (code(entity.readAsStringSync()).contains('needsBackground')) {
          offenders.add(entity.path.replaceAll(r'\', '/'));
        }
      }

      expect(offenders, isEmpty,
          reason: 'These ask for background location, which this app cannot be '
              'granted: the manifest declares no ACCESS_BACKGROUND_LOCATION, so '
              'the request can never succeed and the rep is sent to a settings '
              'page with no such option. Declare the permission first (and take '
              'it through Play review), or record location in a foreground '
              'service instead:\n${offenders.join('\n')}');
    });
  });

  group('a refused camera is distinguishable from a broken one', () {
    final selfie = File('lib/core/selfie/selfie_service.dart').readAsStringSync();
    final controller = File('lib/features/field_day/field_day_controller.dart').readAsStringSync();

    test('the exception says which it was', () {
      // "No camera on this device" and "you refused the camera" need different
      // recoveries, and only one of them is fixable from settings.
      expect(selfie, contains('this.permissionDenied = false'));
      expect(selfie, contains("permissionDenied: error.code == 'camera_access_denied'"));
    });

    test('the flag survives the trip to the UI', () {
      // It used to be flattened into a string by `_message`, losing the one
      // fact the UI needed to offer a fix.
      expect(controller, contains('_isPermissionDenied(error)'));
      expect(controller, contains('permissionDenied: _isPermissionDenied(error)'));
    });
  });

  group('the recovery route exists at all', () {
    final gate = File('lib/shared/widgets/location_permission_gate.dart').readAsStringSync();
    final settings = File('lib/core/permissions/app_settings.dart').readAsStringSync();

    test('there is a way to open the app settings page', () {
      // Before this, exactly one place in the app opened any settings screen,
      // and it was the mock-location helper — not a permission recovery.
      expect(settings, contains('openAppSettingsPage'));
      expect(gate, contains('PermissionRecoveryDialog'));
    });

    test('the dialog explains why before asking', () {
      // A permission request with no reason is the one people refuse — and a
      // refusal is what created the dead end in the first place.
      expect(gate, contains(r"'Location is needed to $reason.'"));
    });

    test('access is re-checked after the settings trip, not assumed', () {
      // Granting, changing nothing, and backing out are indistinguishable from
      // the app's side, so the answer has to be read again.
      expect(gate, contains('service.check('));
    });
  });
}
