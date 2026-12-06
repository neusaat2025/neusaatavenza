// One module id used to gate two entirely different screens. `/live` switched
// on role: managers got the team map, everyone else got `LiveScreen` — the
// rep's own route panel, which owns the whole per-stop workflow (arrive →
// check-in → complete → skip).
//
// But `mr` holds `live: none` in the server default matrix, and the mobile
// menu is built from `AppModules.all.where((m) => permissions.can(m.id))`, so
// that branch was unreachable: no MR could open it, and the rep-facing stop
// actions had no shipped entry point at all. A `_PriorityRow` on the MR
// dashboard even pushed `/live` un-gated, landing every rep on Access Denied.
//
// `my_day` splits the two so a rep can be given their own route without also
// being given everyone else's live position.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/router/app_router.dart';

void main() {
  group('my_day module', () {
    test('is registered and resolves from its path', () {
      final module = AppModules.byPath(AppRoutes.myDay);
      expect(module, isNotNull);
      expect(module!.id, 'my_day');
      expect(module.label, 'My Day');
    });

    test('is a distinct id from the manager team map', () {
      // The whole point of the split: two ids, two permissions, two screens.
      final live = AppModules.byPath(AppRoutes.live);
      final myDay = AppModules.byPath(AppRoutes.myDay);
      expect(live!.id, 'live');
      expect(myDay!.id, isNot(live.id));
    });

    test('the route guard resolves through the module registry', () {
      // `_permissionForPath` looks the path up via `AppModules.forPath`, so a
      // path that does not resolve would silently become an unguarded route.
      expect(AppModules.forPath(AppRoutes.myDay)?.id, 'my_day');
      expect(AppModules.forPath('${AppRoutes.myDay}/anything')?.id, 'my_day');
    });

    test('live tracking still resolves to its own module', () {
      expect(AppModules.forPath(AppRoutes.live)?.id, 'live');
    });
  });
}
