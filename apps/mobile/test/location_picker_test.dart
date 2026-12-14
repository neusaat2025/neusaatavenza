// The doctor form's GPS control was a single "Get GPS" button that stamped the
// device's current position. There was no map, no search, and no way to place a
// pin for a clinic you were not standing inside — so a rep adding a doctor from
// the office could not set their location at all. Web has had a full
// search/map/radius picker (LocationGeofencePicker) throughout.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/shared/widgets/location_picker.dart';

void main() {
  Future<void> pumpPicker(WidgetTester tester, {PickedLocation? initial, bool radiusEditable = true}) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppTheme.light(),
        home: LocationPickerScreen(initial: initial, radiusEditable: radiusEditable),
      ),
    );
    await tester.pump();
  }

  group('PickedLocation', () {
    test('defaults the radius to web\'s DEFAULT_RADIUS', () {
      const picked = PickedLocation(latitude: 18.52, longitude: 73.85);
      expect(picked.radiusMeters, 500);
      expect(PickedLocation.defaultRadius, 500);
    });

    test('carries the structured reverse-geocoded address', () {
      const picked = PickedLocation(
        latitude: 18.52,
        longitude: 73.85,
        address: '12 MG Road, Pune',
        street: 'MG Road',
        city: 'Pune',
        taluk: 'Pune City',
        district: 'Pune',
        state: 'Maharashtra',
        pincode: '411001',
      );
      expect(picked.address, '12 MG Road, Pune');
      expect(picked.street, 'MG Road');
      expect(picked.city, 'Pune');
      expect(picked.taluk, 'Pune City');
      expect(picked.district, 'Pune');
      expect(picked.state, 'Maharashtra');
      expect(picked.pincode, '411001');
    });
  });

  testWidgets('offers search and current location before anything is picked', (tester) async {
    await pumpPicker(tester);

    expect(find.text('Pick location'), findsOneWidget);
    expect(find.widgetWithText(TextField, ''), findsWidgets);
    expect(find.byIcon(Icons.my_location), findsOneWidget);
    // The prompt names every way in, matching web's helper text.
    expect(
      find.textContaining('Tap the map, search, or use your current location'),
      findsOneWidget,
    );
  });

  testWidgets('cannot save without a location', (tester) async {
    await pumpPicker(tester);
    final save = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Use this location'));
    expect(save.onPressed, isNull);
  });

  testWidgets('shows the coordinates of an existing pin', (tester) async {
    await pumpPicker(tester, initial: const PickedLocation(
      latitude: 18.5204,
      longitude: 73.8567,
      address: 'Shivajinagar, Pune',
    ));

    // Six decimals, as web prints them.
    expect(find.textContaining('Lat 18.520400'), findsOneWidget);
    expect(find.textContaining('Lng 73.856700'), findsOneWidget);
    expect(find.text('Shivajinagar, Pune'), findsOneWidget);
  });

  testWidgets('an existing pin can be saved or cleared', (tester) async {
    await pumpPicker(tester, initial: const PickedLocation(latitude: 18.52, longitude: 73.85));

    final save = tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Use this location'));
    expect(save.onPressed, isNotNull);
    // Clear only appears once something is set.
    expect(find.text('Clear'), findsOneWidget);
  });

  testWidgets('restores the radius it was given', (tester) async {
    await pumpPicker(tester, initial: const PickedLocation(
      latitude: 18.52,
      longitude: 73.85,
      radiusMeters: 1200,
    ));
    expect(find.text('1200 m'), findsOneWidget);
  });

  testWidgets('radius slider spans the same range as web', (tester) async {
    await pumpPicker(tester, initial: const PickedLocation(latitude: 18.52, longitude: 73.85));
    final slider = tester.widget<Slider>(find.byType(Slider));
    expect(slider.min, 50);
    expect(slider.max, 5000);
  });

  testWidgets('shows a fixed radius where only managers may set it', (tester) async {
    await pumpPicker(tester, radiusEditable: false, initial: const PickedLocation(latitude: 18.52, longitude: 73.85, radiusMeters: 100));
    expect(find.byType(Slider), findsNothing);
    expect(find.text('100 m'), findsOneWidget);
    expect(find.text('Set by your company. A manager or admin can widen it.'), findsOneWidget);
  });
}
