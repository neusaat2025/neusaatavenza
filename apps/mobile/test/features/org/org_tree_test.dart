// The tree arrives nested and has to flatten back without losing anything.
//
// The screen renders an indented list, so the nested payload is folded into the
// flat `OrgUnit` shape the existing walk already understands. The risk in that
// fold is silent loss: a territory dropped here is exactly the failure the whole
// change addresses, since an unmapped territory shows on no screen and quietly
// returns zero rows for any report scoped to a zone or region head.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/org_api.dart';

Map<String, dynamic> unit(
  String id,
  String type,
  String? parentId, {
  String? name,
  List<Map<String, dynamic>> territories = const [],
  List<Map<String, dynamic>> children = const [],
}) =>
    {
      'id': id,
      'name': name ?? id,
      'type': type,
      'parentId': parentId,
      'headUserId': null,
      'headName': null,
      'memberCount': 0,
      'territories': territories,
      'children': children,
      'territoryCount': 0,
      'depth': 0,
    };

Map<String, dynamic> ter(String id, String? orgUnitId, {String city = 'Chennai', int reps = 0}) => {
      'id': id,
      'name': id,
      'city': city,
      'orgUnitId': orgUnitId,
      'managerId': null,
      'managerName': null,
      'repCount': reps,
    };

/// HQ → zone → region → two areas, one territory on the first area.
Map<String, dynamic> payload({
  List<Map<String, dynamic>> unmapped = const [],
  Map<String, dynamic> suggestions = const {},
}) =>
    {
      'roots': [
        unit('hq', 'hq', null, name: 'Head Office', children: [
          unit('z1', 'zone', 'hq', name: 'South Zone', children: [
            unit('r1', 'region', 'z1', name: 'Chennai Region', children: [
              unit('a1', 'area', 'r1', name: 'Chennai North Area',
                  territories: [ter('t1', 'a1', reps: 2)]),
              unit('a2', 'area', 'r1', name: 'Chennai South Area'),
            ]),
          ]),
        ]),
      ],
      'unmapped': unmapped,
      'areas': [
        {'id': 'a1', 'name': 'Chennai North Area'},
        {'id': 'a2', 'name': 'Chennai South Area'},
      ],
      'suggestions': suggestions,
      'totals': {
        'units': 5,
        'territories': 1 + unmapped.length,
        'mapped': 1,
        'unmapped': unmapped.length,
        'emptyAreas': 1,
      },
    };

void main() {
  group('OrgTree.fromJson', () {
    test('flattens every level of the nested payload', () {
      final tree = OrgTree.fromJson(payload());

      expect(tree.units.map((u) => u.id), ['hq', 'z1', 'r1', 'a1', 'a2']);
      // Parent links survive the fold, which is what the indented walk uses.
      expect(tree.units.firstWhere((u) => u.id == 'a1').parentId, 'r1');
      expect(tree.units.first.type, OrgUnitType.hq);
    });

    test('keeps territories against their area', () {
      final tree = OrgTree.fromJson(payload());

      expect(tree.territoriesByUnit['a1']!.single.id, 't1');
      expect(tree.territoriesByUnit['a1']!.single.repCount, 2);
      // An area with none is absent from the map rather than holding an empty
      // list, so `barren` reads the same either way.
      expect(tree.territoriesByUnit.containsKey('a2'), isFalse);
    });

    test('rolls the subtree count up through every level', () {
      final tree = OrgTree.fromJson(payload());

      expect(tree.subtreeTerritories('a1'), 1);
      expect(tree.subtreeTerritories('a2'), 0);
      expect(tree.subtreeTerritories('r1'), 1);
      expect(tree.subtreeTerritories('hq'), 1);
    });

    test('surfaces the unmapped ones with their totals', () {
      final tree = OrgTree.fromJson(
        payload(unmapped: [ter('t-x', null, city: 'Erode')]),
      );

      expect(tree.unmapped.single.id, 't-x');
      expect(tree.unmappedCount, 1);
      expect(tree.mapped, 1);
      expect(tree.total, 2);
      // And it is nowhere in the tree, which is exactly why it is listed apart.
      expect(tree.subtreeTerritories('hq'), 1);
    });

    test('reads a suggestion and labels the evidence', () {
      final tree = OrgTree.fromJson(payload(
        unmapped: [ter('t-x', null)],
        suggestions: {
          't-x': {
            'areaId': 'a2',
            'basis': 'reps',
            'reason': '3 reps working this territory already sit in Chennai South Area',
          },
        },
      ));

      final suggestion = tree.suggestions['t-x']!;
      expect(suggestion.areaId, 'a2');
      expect(suggestion.label, 'From the reps');
      expect(suggestion.reason, contains('Chennai South Area'));
    });

    test('labels the weaker bases distinctly, so a guess reads as a guess', () {
      expect(
        AreaSuggestion.fromJson({'areaId': 'a1', 'basis': 'name', 'reason': 'x'}).label,
        'Name match',
      );
      expect(
        AreaSuggestion.fromJson({'areaId': 'a1', 'basis': 'city', 'reason': 'x'}).label,
        'City match',
      );
    });

    test('offers the areas a territory may be mapped to', () {
      final tree = OrgTree.fromJson(payload());
      expect(tree.areas.map((a) => a.id), ['a1', 'a2']);
      expect(tree.areas.every((a) => a.type == OrgUnitType.area), isTrue);
    });

    test('survives a tenant with no tree but stray territories', () {
      // The state every tenant is in today: territories exist, nothing links
      // them. The screen must still render the problem.
      final tree = OrgTree.fromJson({
        'roots': const [],
        'unmapped': [ter('t1', null), ter('t2', null)],
        'areas': const [],
        'suggestions': const {},
        'totals': {'units': 0, 'territories': 2, 'mapped': 0, 'unmapped': 2, 'emptyAreas': 0},
      });

      expect(tree.units, isEmpty);
      expect(tree.unmappedCount, 2);
      expect(tree.total, 2);
      expect(tree.areas, isEmpty);
    });

    test('tolerates a payload missing the optional parts', () {
      // A server that has not been redeployed yet must not crash the screen.
      final tree = OrgTree.fromJson({'roots': const []});
      expect(tree.units, isEmpty);
      expect(tree.unmapped, isEmpty);
      expect(tree.suggestions, isEmpty);
      expect(tree.total, 0);
    });
  });

  group('flattenOrgTree still holds', () {
    test('indents the folded units the way the screen renders them', () {
      final tree = OrgTree.fromJson(payload());
      final rows = flattenOrgTree(tree.units);

      expect(rows.map((r) => r.unit.id), ['hq', 'z1', 'r1', 'a1', 'a2']);
      expect(rows.map((r) => r.depth), [0, 1, 2, 3, 3]);
    });
  });
}
