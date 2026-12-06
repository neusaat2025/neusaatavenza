// The order the drawer lists things in.
//
// The drawer walks `ModuleGroup.values` for its headings, so the *groups* were
// always in the right order. Inside a group it walks `AppModules.all` in
// declaration order — and the four modules added most recently were appended to
// the top of that list rather than into their groups. So Client Approvals sat
// above Doctors, and Warehouse Home and Order Fulfilment sat above the Inventory
// Hub, in a list that otherwise started with Overview.
//
// Declaration order is load-bearing here and nothing said so. This says so.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';

void main() {
  List<String> idsIn(ModuleGroup group) =>
      AppModules.all.where((m) => m.group == group).map((m) => m.id).toList();

  group('within a group, modules follow the order they are declared in', () {
    test('Clients lists the directories first and the approval queue last', () {
      // The queue is about changes to the four directories above it, so it
      // reads as a footer to them rather than as a peer heading the list. Web's
      // sidebar orders it the same way.
      expect(idsIn(ModuleGroup.clients),
          ['doctors', 'chemists', 'stockists', 'farms', 'client_approvals']);
    });

    test('Warehouse matches the order the web sidebar uses', () {
      // Two clients showing the same menu in two different orders is its own
      // small tax on anybody who uses both.
      expect(idsIn(ModuleGroup.inventory), [
        'inventory',
        'warehouse',
        'stock_requests',
        'order_fulfilment',
        'batches',
        'warehouse_reports',
      ]);
    });
  });

  group('the list as a whole', () {
    test('starts with Overview, not with whatever was added last', () {
      // The symptom as it was reported: the menu opened on Warehouse Home and
      // Order Fulfilment. A new module appended to the head of the list lands
      // at the top of its group, which is almost never where it belongs.
      expect(AppModules.all.first.group, ModuleGroup.overview);
    });

    test('never splits a group into two runs', () {
      // The drawer renders one heading per group and then every module in it.
      // A module declared away from its fellows still renders under the right
      // heading, so a split is invisible until somebody reads the order — which
      // is exactly how this shipped.
      final seen = <ModuleGroup>[];
      for (final module in AppModules.all) {
        if (seen.isNotEmpty && seen.last == module.group) continue;
        expect(seen, isNot(contains(module.group)),
            reason: '${module.id} rejoins ${module.group} after it was left');
        seen.add(module.group);
      }
    });

    test('lists its groups in the order the drawer renders them', () {
      // `ModuleGroup.values` drives the headings, so declaration order should
      // agree with it — otherwise reading the file gives the wrong impression
      // of what the menu looks like.
      final declared = <ModuleGroup>[];
      for (final module in AppModules.all) {
        if (declared.isEmpty || declared.last != module.group) declared.add(module.group);
      }
      final expected = ModuleGroup.values.where(declared.contains).toList();
      expect(declared, expected);
    });
  });
}
