import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';

void main() {
  test('AI needs both RBAC and an unexpired tenant authorization lease', () {
    final future = DateTime.now().add(const Duration(minutes: 15));
    expect(PermissionState(
      loaded: true,
      permissions: const {'ai_agent': AccessLevel.write},
      aiEnabled: true,
      aiLeaseExpiresAt: future,
    ).canAi(AccessLevel.write), isTrue);
    expect(PermissionState(
      loaded: true,
      permissions: const {'ai_agent': AccessLevel.full},
      aiEnabled: false,
      aiLeaseExpiresAt: future,
    ).canAi(), isFalse);
    expect(PermissionState(
      loaded: true,
      permissions: const {'ai_agent': AccessLevel.full},
      aiEnabled: true,
      aiLeaseExpiresAt: DateTime.now().subtract(const Duration(seconds: 1)),
    ).canAi(), isFalse);
  });

  // Insights and Predictions are AI features too: with AI off they are hidden
  // even when the role can read them (AI not offered, 2026-12-06).
  test('AI modules need AI to be on; other modules follow the role', () {
    const off = PermissionState(loaded: true, permissions: {'insights': AccessLevel.full, 'ai_agent': AccessLevel.full, 'visits': AccessLevel.read});
    expect(off.canModule('insights'), isFalse);
    expect(off.canModule('ai_agent'), isFalse);
    expect(off.canModule('visits'), isTrue);
    final on = PermissionState(
      loaded: true,
      permissions: const {'insights': AccessLevel.read, 'ai_agent': AccessLevel.read},
      aiEnabled: true,
      aiLeaseExpiresAt: DateTime.now().add(const Duration(minutes: 15)),
    );
    expect(on.canModule('insights'), isTrue);
  });
}
