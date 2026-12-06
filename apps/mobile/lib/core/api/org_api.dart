import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// The four levels the org hierarchy can have, deepest-first parent chain:
/// Public hierarchy: Headquarter → Route → Area. The legacy `region` wire
/// value remains parseable for one compatibility window only.
enum OrgUnitType {
  hq('hq', 'Headquarter', Icons.apartment_outlined, []),
  zone('zone', 'Route', Icons.alt_route_outlined, ['hq']),
  region('region', 'Legacy level', Icons.location_on_outlined, []),
  area('area', 'Area', Icons.apartment_outlined, ['zone']);

  const OrgUnitType(this.wire, this.label, this.icon, this.parentTypeWires);

  final String wire;
  final String label;
  final IconData icon;

  /// Which types this one may nest under. Empty for `hq` — always root.
  final List<String> parentTypeWires;

  /// Web's per-type name-field placeholder, e.g. "North Zone" for a zone.
  String get namePlaceholder => switch (this) {
        OrgUnitType.hq => 'Headquarter',
        OrgUnitType.zone => 'North Route',
        OrgUnitType.region => 'Legacy level',
        OrgUnitType.area => 'South Area',
      };

  List<OrgUnitType> get parentTypes =>
      values.where((t) => parentTypeWires.contains(t.wire)).toList();

  static OrgUnitType fromWire(String? value) =>
      OrgUnitType.values.firstWhere((t) => t.wire == value, orElse: () => OrgUnitType.area);
}

/// Public sibling/summary-band order.
const orgUnitTypeOrder = [OrgUnitType.hq, OrgUnitType.zone, OrgUnitType.area];

class OrgUnit {
  const OrgUnit({
    required this.id,
    required this.name,
    required this.type,
    required this.parentId,
    required this.headUserId,
    required this.headName,
    required this.memberCount,
  });

  final String id;
  final String name;
  final OrgUnitType type;
  final String? parentId;
  final String? headUserId;
  final String? headName;
  final int memberCount;

  factory OrgUnit.fromJson(Map<String, dynamic> j) => OrgUnit(
        id: j['id'].toString(),
        name: (j['name'] ?? '').toString(),
        type: OrgUnitType.fromWire(j['type']?.toString()),
        parentId: j['parentId']?.toString(),
        headUserId: j['headUserId']?.toString(),
        headName: j['headName']?.toString(),
        memberCount: (j['memberCount'] as num?)?.toInt() ?? 0,
      );
}

/// One row in the flattened, indented tree — web's `flattenTree()`.
class OrgUnitNode {
  const OrgUnitNode({required this.unit, required this.depth});
  final OrgUnit unit;
  final int depth;
}

/// Builds the same tree web renders: DFS from root (`parentId == null`),
/// siblings sorted by [orgUnitTypeOrder] then name, with orphans (parent
/// missing — a cycle, or a deleted parent) appended at depth 0 rather than
/// silently dropped.
List<OrgUnitNode> flattenOrgTree(List<OrgUnit> units) {
  final byParent = <String?, List<OrgUnit>>{};
  for (final u in units) {
    (byParent[u.parentId] ??= []).add(u);
  }
  for (final list in byParent.values) {
    list.sort((a, b) {
      final byType = orgUnitTypeOrder.indexOf(a.type).compareTo(orgUnitTypeOrder.indexOf(b.type));
      return byType != 0 ? byType : a.name.compareTo(b.name);
    });
  }

  final out = <OrgUnitNode>[];
  final visited = <String>{};
  void walkFrom(OrgUnit root) {
    final stack = <({OrgUnit unit, int depth})>[(unit: root, depth: 0)];
    while (stack.isNotEmpty && visited.length <= 10000) {
      final item = stack.removeLast();
      if (!visited.add(item.unit.id)) continue;
      out.add(OrgUnitNode(unit: item.unit, depth: item.depth.clamp(0, 64)));
      if (item.depth >= 64) continue;
      final children = byParent[item.unit.id] ?? const <OrgUnit>[];
      for (final child in children.reversed) {
        stack.add((unit: child, depth: item.depth + 1));
      }
    }
  }

  for (final root in byParent[null] ?? const []) {
    walkFrom(root);
  }
  // Orphans: never visited because their parentId points at a unit that
  // isn't null and isn't in the map as a real parent (missing/cyclic).
  for (final u in units) {
    if (!visited.contains(u.id)) walkFrom(u);
  }
  return out;
}

/// A territory as it hangs off the tree.
class OrgTreeTerritory {
  const OrgTreeTerritory({
    required this.id,
    required this.name,
    required this.city,
    required this.orgUnitId,
    required this.managerName,
    required this.repCount,
  });

  final String id;
  final String name;
  final String city;
  final String? orgUnitId;
  final String? managerName;
  final int repCount;

  factory OrgTreeTerritory.fromJson(Map<String, dynamic> j) => OrgTreeTerritory(
        id: j['id'].toString(),
        name: (j['name'] ?? '').toString(),
        city: (j['city'] ?? '').toString(),
        orgUnitId: j['orgUnitId']?.toString(),
        managerName: j['managerName']?.toString(),
        repCount: (j['repCount'] as num?)?.toInt() ?? 0,
      );
}

/// Why the server thinks an unmapped territory belongs to a particular area.
class AreaSuggestion {
  const AreaSuggestion({required this.areaId, required this.basis, required this.reason});

  final String areaId;
  final String basis;
  final String reason;

  /// A short label for the kind of evidence, so the badge is scannable and the
  /// sentence beside it carries the detail.
  String get label => switch (basis) {
        'reps' => 'From the reps',
        'name' => 'Name match',
        _ => 'City match',
      };

  factory AreaSuggestion.fromJson(Map<String, dynamic> j) => AreaSuggestion(
        areaId: j['areaId'].toString(),
        basis: (j['basis'] ?? '').toString(),
        reason: (j['reason'] ?? '').toString(),
      );
}

/// The tree as it is actually used: units, the territories on them, and the
/// territories on nothing.
///
/// [unmapped] is part of the payload rather than something the screen works out,
/// because the failure it represents is a territory being *absent* from the
/// structure — and a tree that renders only what is connected cannot show what
/// is not.
class OrgTree {
  const OrgTree({
    required this.units,
    required this.territoriesByUnit,
    required this.unmapped,
    required this.areas,
    required this.suggestions,
    required this.total,
    required this.mapped,
    required this.emptyAreas,
    this.integrityWarnings = const [],
  });

  final List<OrgUnit> units;
  final Map<String, List<OrgTreeTerritory>> territoriesByUnit;
  final List<OrgTreeTerritory> unmapped;
  final List<OrgUnit> areas;
  final Map<String, AreaSuggestion> suggestions;
  final int total;
  final int mapped;
  final int emptyAreas;
  final List<String> integrityWarnings;

  static const empty = OrgTree(
    units: [],
    territoriesByUnit: {},
    unmapped: [],
    areas: [],
    suggestions: {},
    total: 0,
    mapped: 0,
    emptyAreas: 0,
  );

  int get unmappedCount => unmapped.length;

  /// Territories on this unit and everything beneath it.
  int subtreeTerritories(String unitId) {
    var count = 0;
    final visited = <String>{};
    final stack = <({String id, int depth})>[(id: unitId, depth: 0)];
    while (stack.isNotEmpty && visited.length <= 10000) {
      final item = stack.removeLast();
      if (!visited.add(item.id)) continue;
      count += (territoriesByUnit[item.id] ?? const []).length;
      if (item.depth >= 64) continue;
      for (final child in units.where((u) => u.parentId == item.id)) {
        stack.add((id: child.id, depth: item.depth + 1));
      }
    }
    return count;
  }

  /// The server sends the tree nested; this flattens it back to the shapes the
  /// existing screen already renders, so the tree walk stays in one place.
  factory OrgTree.fromJson(Map<String, dynamic> j) {
    final units = <OrgUnit>[];
    final byUnit = <String, List<OrgTreeTerritory>>{};

    final seen = <String>{};
    void walkRoot(Map<String, dynamic> root) {
      final stack = <({Map<String, dynamic> node, int depth})>[(node: root, depth: 0)];
      while (stack.isNotEmpty && seen.length <= 10000) {
        final item = stack.removeLast();
        final node = item.node;
        final id = node['id']?.toString() ?? '';
        if (id.isEmpty || !seen.add(id)) continue;
        units.add(OrgUnit.fromJson(node));
      final territories = (node['territories'] as List? ?? const [])
          .whereType<Map>()
          .map((t) => OrgTreeTerritory.fromJson(Map<String, dynamic>.from(t)))
          .toList();
      if (territories.isNotEmpty) byUnit[node['id'].toString()] = territories;
        if (item.depth >= 64) continue;
        final children = (node['children'] as List? ?? const []).whereType<Map>().toList();
        for (final child in children.reversed) {
          stack.add((node: Map<String, dynamic>.from(child), depth: item.depth + 1));
        }
      }
    }

    for (final root in j['roots'] as List? ?? const []) {
      if (root is Map) walkRoot(Map<String, dynamic>.from(root));
    }

    final totals = j['totals'] is Map ? Map<String, dynamic>.from(j['totals'] as Map) : const {};
    return OrgTree(
      units: units,
      territoriesByUnit: byUnit,
      unmapped: (j['unmapped'] as List? ?? const [])
          .whereType<Map>()
          .map((t) => OrgTreeTerritory.fromJson(Map<String, dynamic>.from(t)))
          .toList(),
      areas: (j['areas'] as List? ?? const [])
          .whereType<Map>()
          .map((a) => OrgUnit.fromJson({...Map<String, dynamic>.from(a), 'type': 'area'}))
          .toList(),
      suggestions: {
        for (final entry in (j['suggestions'] is Map
                ? Map<String, dynamic>.from(j['suggestions'] as Map)
                : const <String, dynamic>{})
            .entries)
          if (entry.value is Map)
            entry.key: AreaSuggestion.fromJson(Map<String, dynamic>.from(entry.value as Map)),
      },
      total: (totals['territories'] as num?)?.toInt() ?? 0,
      mapped: (totals['mapped'] as num?)?.toInt() ?? 0,
      emptyAreas: (totals['emptyAreas'] as num?)?.toInt() ?? 0,
      integrityWarnings: (j['integrityWarnings'] as List? ?? const []).map((value) => value.toString()).toList(),
    );
  }
}

class OrgRollup {
  const OrgRollup({
    required this.unitIds,
    required this.territories,
    required this.reps,
    required this.visits,
    required this.dcrs,
    required this.primarySales,
    required this.secondarySales,
  });

  final int unitIds;
  final int territories;
  final int reps;
  final int visits;
  final int dcrs;
  final double primarySales;
  final double secondarySales;

  factory OrgRollup.fromJson(Map<String, dynamic> j) => OrgRollup(
        unitIds: (j['unitIds'] as num?)?.toInt() ?? 0,
        territories: (j['territories'] as num?)?.toInt() ?? 0,
        reps: (j['reps'] as num?)?.toInt() ?? 0,
        visits: (j['visits'] as num?)?.toInt() ?? 0,
        dcrs: (j['dcrs'] as num?)?.toInt() ?? 0,
        primarySales: (j['primarySales'] as num?)?.toDouble() ?? 0,
        secondarySales: (j['secondarySales'] as num?)?.toDouble() ?? 0,
      );
}

class OrgApi {
  OrgApi(this._dio);
  final Dio _dio;

  Future<List<OrgUnit>> list() async {
    final r = await _dio.get<dynamic>('/org');
    final raw = r.data is Map ? r.data['items'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((row) => OrgUnit.fromJson(Map<String, dynamic>.from(row))).toList();
  }

  Future<List<OrgUnit>> placementOptions({
    required String territoryId,
    required String level,
    String? routeId,
    String? query,
  }) async {
    final response = await _dio.get<dynamic>('/org/placement-options', queryParameters: {
      'territoryId': territoryId,
      'level': level,
      if (routeId != null) 'routeId': routeId,
      if (query != null && query.trim().isNotEmpty) 'q': query.trim(),
    });
    final raw = response.data is Map ? response.data['items'] : null;
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((row) => OrgUnit.fromJson({
      ...Map<String, dynamic>.from(row),
      'headUserId': null,
      'headName': null,
      'memberCount': 0,
    })).toList();
  }

  Future<OrgUnit?> create({required String name, required OrgUnitType type, String? parentId}) async {
    final r = await _dio.post<dynamic>('/org', data: {
      'name': name,
      'type': type.wire,
      'parentId': parentId,
    });
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return OrgUnit.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  Future<OrgUnit?> update(String id, {String? name, OrgUnitType? type, String? Function()? parentId}) async {
    final r = await _dio.patch<dynamic>('/org/$id', data: {
      if (name != null) 'name': name,
      if (type != null) 'type': type.wire,
      if (parentId != null) 'parentId': parentId(),
    });
    if ((r.statusCode ?? 0) < 300 && r.data is Map) {
      return OrgUnit.fromJson(Map<String, dynamic>.from(r.data as Map));
    }
    return null;
  }

  /// The API 409s with `{ error, message }` when the unit still has children
  /// or members — surface `message` verbatim, matching web's toast passthrough
  /// rather than inventing our own wording.
  Future<void> delete(String id) async {
    await _dio.delete<dynamic>('/org/$id');
  }

  Future<OrgTree> tree() async {
    final r = await _dio.get<dynamic>('/org/tree');
    if (r.data is! Map) return OrgTree.empty;
    return OrgTree.fromJson(Map<String, dynamic>.from(r.data as Map));
  }

  /// Map territories onto an area, or lift them off one with a null [orgUnitId].
  ///
  /// A list rather than one id: "every territory must be mapped" is a bulk
  /// problem, and one call that maps them all or maps none is easier to reason
  /// about than a handful that half-succeed.
  Future<int> assignTerritories({
    required List<String> territoryIds,
    required String? orgUnitId,
  }) async {
    final r = await _dio.post<dynamic>('/org/territories/assign', data: {
      'territoryIds': territoryIds,
      'orgUnitId': orgUnitId,
    });
    return r.data is Map ? ((r.data['updated'] as num?)?.toInt() ?? 0) : 0;
  }

  Future<OrgRollup> rollup(String id) async {
    final r = await _dio.get<dynamic>('/org/$id/rollup');
    return OrgRollup.fromJson(Map<String, dynamic>.from(r.data as Map));
  }
}

final orgApiProvider = Provider<OrgApi>((ref) => OrgApi(ref.watch(apiClientProvider)));

final orgUnitsProvider = FutureProvider<List<OrgUnit>>((ref) => ref.watch(orgApiProvider).list());

final orgTreeProvider = FutureProvider<OrgTree>((ref) => ref.watch(orgApiProvider).tree());

final orgRollupProvider = FutureProvider.family<OrgRollup, String>(
  (ref, unitId) => ref.watch(orgApiProvider).rollup(unitId),
);
