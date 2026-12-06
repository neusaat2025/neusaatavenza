// The field-day location foreground service is only lawful under Play's
// FOREGROUND_SERVICE_LOCATION policy if the work is "noticeable to the user" —
// in practice, its persistent notification.
//
// That notification never appeared on Android 13+. The app's only
// POST_NOTIFICATIONS request lived inside a `try { Firebase.initializeApp(); … }`
// in NotificationsService.init(), and Firebase is not wired up on Android (the
// google-services Gradle plugin was never applied), so the call threw, the catch
// swallowed it, and the permission was never requested. Denied by default from
// Android 13, the banner was suppressed and the app recorded location with no
// visible indicator.
//
// The permission is now requested independently of Firebase, and again at
// check-in. Declining must not block the day — Android runs the service either
// way — but the rep has to be told the banner is missing.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/permissions/location_access.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_controller.dart';
import 'package:pharmarep_mobile/features/field_day/field_day_status_card.dart';

/// Stands in for the real controller so the test exercises the card's reaction
/// to `startDay()`'s answer without a camera, GPS, database or network.
class _FakeFieldDayController extends FieldDayController {
  _FakeFieldDayController({required this.notificationsVisible});

  final bool notificationsVisible;
  int startCalls = 0;

  @override
  Future<FieldDaySessionModel?> build() async => null;

  @override
  Future<bool> startDay() async {
    startCalls++;
    return notificationsVisible;
  }
}

void main() {
  Future<_FakeFieldDayController> pumpAndStart(
    WidgetTester tester, {
    required bool notificationsVisible,
  }) async {
    tester.view.physicalSize = const Size(420, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final fake = _FakeFieldDayController(notificationsVisible: notificationsVisible);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        fieldDayControllerProvider.overrideWith(() => fake),
        // Starting a field day now gates on location, and the Geolocator
        // platform channel does not exist under `flutter_test` — without this
        // the gate refuses and the flow under test never runs.
        locationAccessServiceProvider.overrideWithValue(const _GrantedLocation()),
      ],
      child: MaterialApp(
        theme: AppTheme.light(),
        home: const Scaffold(body: FieldDayStatusCard()),
      ),
    ));
    await tester.pumpAndSettle();
    return fake;
  }

  testWidgets('the start dialog discloses that the route is recorded', (tester) async {
    // Play expects the disclosure before the tracking begins, not buried in a
    // privacy policy. This text is also what the declaration video shows.
    await pumpAndStart(tester, notificationsVisible: true);

    await tester.tap(find.text('Start day'));
    await tester.pumpAndSettle();

    expect(find.textContaining('records your route'), findsOneWidget);
    expect(find.textContaining('persistent notification'), findsOneWidget);
  });

  testWidgets('warns when the rep declined notifications', (tester) async {
    final fake = await pumpAndStart(tester, notificationsVisible: false);

    await tester.tap(find.text('Start day'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(fake.startCalls, 1, reason: 'the day still starts');
    // A dialog now, not a snack: the old snack told the rep to "enable
    // notifications in Settings" and offered no way to get there — and once
    // notifications have been refused twice the system stops prompting, so
    // there was no route at all.
    expect(find.textContaining('will not see the banner'), findsOneWidget);
    expect(find.text('Open settings'), findsOneWidget);
  });

  testWidgets('stays quiet when the banner will be visible', (tester) async {
    final fake = await pumpAndStart(tester, notificationsVisible: true);

    await tester.tap(find.text('Start day'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Continue'));
    await tester.pumpAndSettle();

    expect(fake.startCalls, 1);
    expect(find.textContaining('will not see the banner'), findsNothing);
  });

  testWidgets('cancelling the dialog starts nothing', (tester) async {
    final fake = await pumpAndStart(tester, notificationsVisible: false);

    await tester.tap(find.text('Start day'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();

    expect(fake.startCalls, 0);
    // No day, so no banner to warn about.
    expect(find.textContaining('you will not see the field-day banner'), findsNothing);
  });
}


/// Location already granted, so these tests exercise the field-day flow rather
/// than the permission gate in front of it.
class _GrantedLocation implements LocationAccessService {
  const _GrantedLocation();

  @override
  Future<LocationAccess> check() async => LocationAccess.granted;

  @override
  Future<LocationAccess> ensure() async => LocationAccess.granted;

  @override
  Future<void> openSettingsFor(LocationAccess access) async {}
}
