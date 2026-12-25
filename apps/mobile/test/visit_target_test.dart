// Mobile could only log doctor visits: the payload hard-coded `doctorId` and
// the picker searched doctors only. `POST /visits` has always accepted four
// visit types, and web offers all four — so a rep standing in a chemist's shop
// or at a farm had no way to record being there.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/visits_api.dart';

void main() {
  test('every visit type maps to the id field the API expects', () {
    expect(VisitTargetType.doctor.idField, 'doctorId');
    expect(VisitTargetType.chemist.idField, 'chemistId');
    expect(VisitTargetType.stockist.idField, 'stockistId');
    expect(VisitTargetType.farm.idField, 'farmId');
  });

  test('wire values match the API enum', () {
    // visits.ts: z.enum(["doctor", "chemist", "stockist", "farm"])
    expect(VisitTargetType.values.map((t) => t.wire).toList(),
        ['doctor', 'chemist', 'stockist', 'farm']);
  });

  test('each type searches its own endpoint', () {
    expect(VisitTargetType.chemist.endpoint, '/chemists');
    expect(VisitTargetType.stockist.endpoint, '/stockists');
    expect(VisitTargetType.farm.endpoint, '/farms');
  });

  group('VisitTarget.fromJson', () {
    test('reads a doctor', () {
      final t = VisitTarget.fromJson(VisitTargetType.doctor, {
        'id': 'd1',
        'name': 'Dr Rao',
        'specialty': 'Cardiology',
        'city': 'Pune',
        'latitude': 18.52,
        'longitude': 73.85,
      });
      expect(t.id, 'd1');
      expect(t.name, 'Dr Rao');
      // City is only a fallback now; the second part is the headquarter path.
      expect(t.subtitle, 'Cardiology');
      expect(t.latitude, 18.52);
    });

    test('falls back through the naming each entity actually uses', () {
      // Chemists carry ownerName, farms carry farmName — a single `name` key
      // assumption would show "Unnamed" for half the directory.
      final chemist = VisitTarget.fromJson(VisitTargetType.chemist, {
        'id': 'c1', 'name': 'Sunrise Medicals', 'ownerName': 'A. Kulkarni', 'city': 'Pune',
      });
      expect(chemist.subtitle, 'A. Kulkarni');

      final cityOnly = VisitTarget.fromJson(VisitTargetType.chemist, {'id': 'c2', 'name': 'X', 'city': 'Pune'});
      expect(cityOnly.subtitle, 'Pune');

      final placed = VisitTarget.fromJson(VisitTargetType.chemist, {
        'id': 'c3', 'name': 'Y', 'ownerName': 'B. Joshi',
        'headquarter': {'name': 'Pune HQ'},
        'orgPlacement': {'route': {'name': 'Route 4'}, 'area': {'name': 'Kothrud'}},
      });
      expect(placed.subtitle, 'B. Joshi · Pune HQ · Route 4 · Kothrud');

      final farm = VisitTarget.fromJson(VisitTargetType.farm, {'id': 'f1', 'farmName': 'Green Acres'});
      expect(farm.name, 'Green Acres');
    });

    test('omits the subtitle rather than rendering an empty line', () {
      final t = VisitTarget.fromJson(VisitTargetType.stockist, {'id': 's1', 'name': 'Metro'});
      expect(t.subtitle, isNull);
    });

    test('survives a row with no usable name', () {
      final t = VisitTarget.fromJson(VisitTargetType.farm, {'id': 'f2'});
      expect(t.name, 'Unnamed');
    });
  });

  test('query identity keys the provider cache per type', () {
    // Without value equality, switching type would reuse the previous type's
    // results.
    expect(const VisitTargetQuery(VisitTargetType.chemist, 'sun'),
        const VisitTargetQuery(VisitTargetType.chemist, 'sun'));
    expect(const VisitTargetQuery(VisitTargetType.chemist, 'sun'),
        isNot(const VisitTargetQuery(VisitTargetType.farm, 'sun')));
  });
}
