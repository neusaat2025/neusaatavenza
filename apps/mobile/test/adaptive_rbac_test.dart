import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/shared/widgets/app_shell.dart';

void main() {
  test('layout breakpoints match compact, medium, and expanded contract', () {
    expect(layoutClassFor(390), AppLayoutClass.compact);
    expect(layoutClassFor(599), AppLayoutClass.compact);
    expect(layoutClassFor(600), AppLayoutClass.medium);
    expect(layoutClassFor(839), AppLayoutClass.medium);
    expect(layoutClassFor(840), AppLayoutClass.expanded);
    expect(layoutClassFor(1280), AppLayoutClass.expanded);
  });

  test('permission levels are ordered and fail closed', () {
    const state = PermissionState(
      loaded: true,
      permissions: {'doctors': AccessLevel.write, 'reports': AccessLevel.read, 'users': AccessLevel.none},
    );
    expect(state.can('doctors'), isTrue);
    expect(state.can('doctors', AccessLevel.write), isTrue);
    expect(state.can('doctors', AccessLevel.full), isFalse);
    expect(state.can('reports', AccessLevel.write), isFalse);
    expect(state.can('users'), isFalse);
    expect(state.can('unknown'), isFalse);
    expect(const PermissionState().can('dashboard'), isFalse);
  });

  test('mobile module registry contains operational parity but no tenant settings', () {
    final paths = AppModules.all.map((module) => module.path).toSet();
    // '/analytics' was removed: its trend duplicated the dashboard's own
    // sparklines and its leaderboard duplicated the Leaderboard module, while
    // the endpoint behind it served managers tenant-wide figures.
    expect(paths, containsAll(['/dashboard', '/visits', '/stockists', '/farms', '/orders', '/elearning', '/inventory', '/org', '/reports', '/travel-attendance', '/payroll-status']));
    expect(paths.contains('/analytics'), isFalse);
    expect(paths.any((path) => path.startsWith('/settings')), isFalse);
    expect(paths.contains('/rbac'), isFalse);
  });

  test('travel and payroll status are adjacent Insights modules', () {
    final insights = AppModules.all
        .where((module) => module.group == ModuleGroup.insights)
        .toList();
    final travel =
        insights.indexWhere((module) => module.id == 'travel_attendance');
    final payroll =
        insights.indexWhere((module) => module.id == 'payroll_status');
    expect(travel, greaterThanOrEqualTo(0));
    expect(payroll, travel + 1);
  });
}
