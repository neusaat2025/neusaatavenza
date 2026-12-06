import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/field_day_api.dart';
import 'package:pharmarep_mobile/features/live/live_screen.dart';
import 'package:pharmarep_mobile/features/live/my_day_route_section.dart';

void main() {
  test('client identity wins when route order differs from session order', () {
    const visible = LiveStop(
      id: 'doctor-b',
      name: 'Doctor B',
      lat: 12.9,
      lng: 77.6,
      order: 0,
      type: 'doctor',
    );
    const fieldStops = [
      FieldDayStopModel(
        id: 'checkpoint-a',
        entityId: 'doctor-a',
        name: 'Doctor A',
        order: 0,
        status: 'planned',
        entityType: 'doctor',
      ),
      FieldDayStopModel(
        id: 'checkpoint-b',
        entityId: 'doctor-b',
        name: 'Doctor B',
        order: 1,
        status: 'planned',
        entityType: 'doctor',
      ),
    ];

    expect(fieldStopForRouteStop(visible, fieldStops)?.id, 'checkpoint-b');
  });

  test('order fallback is limited to checkpoints without identity', () {
    const visible = LiveStop(
      id: 'doctor-b',
      name: 'Doctor B',
      lat: 12.9,
      lng: 77.6,
      order: 0,
      type: 'doctor',
    );
    const identifiedWrongStop = FieldDayStopModel(
      id: 'checkpoint-a',
      entityId: 'doctor-a',
      name: 'Doctor A',
      order: 0,
      status: 'planned',
      entityType: 'doctor',
    );
    const legacyStop = FieldDayStopModel(
      id: 'legacy-checkpoint',
      name: 'Legacy stop',
      order: 0,
      status: 'planned',
      entityType: 'doctor',
    );

    expect(fieldStopForRouteStop(visible, [identifiedWrongStop]), isNull);
    expect(
        fieldStopForRouteStop(visible, [legacyStop])?.id, 'legacy-checkpoint');
  });

  test('legacy source identity survives a multi-stop route reorder', () {
    const visible = LiveStop(
      id: 'doctor-b',
      name: 'Doctor B',
      lat: 12.9,
      lng: 77.6,
      order: 0,
      type: 'doctor',
    );
    const fieldStops = [
      FieldDayStopModel(
        id: 'checkpoint-a',
        sourceStopId: 'doctor:doctor-a',
        name: 'Doctor A',
        order: 0,
        status: 'planned',
        entityType: 'doctor',
      ),
      FieldDayStopModel(
        id: 'checkpoint-b',
        sourceStopId: 'doctor:doctor-b',
        name: 'Doctor B',
        order: 1,
        status: 'planned',
        entityType: 'doctor',
      ),
    ];

    // The visible order is now 0, but its original checkpoint is still B.
    // Source identity must win over the row-order fallback to A.
    expect(fieldStopForRouteStop(visible, fieldStops)?.id, 'checkpoint-b');
  });
}
