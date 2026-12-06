// The Users module was read-only on mobile — the generic module screen
// listing `/admin/users` with no actions, and `users` sat in
// `modulesNeedingBespokeForms` as "invite flow with role and territory
// assignment". Web's Users page actually has no invite flow at all (its empty
// state points at the Admin page for that); it has exactly two actions:
// assign an application role, and map territories for an MR.
//
// These pin the permission rules and the role list, which are enforced in
// three places at once (web's JSX, the API's guards, and now mobile) and are
// the easiest thing to get subtly wrong.
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/users_api.dart';

void main() {
  UserRow user({
    String id = 'u1',
    String role = 'mr',
    List<Map<String, dynamic>> assignments = const [],
    List<Map<String, dynamic>> managed = const [],
    Map<String, dynamic>? territory,
  }) =>
      UserRow.fromJson({
        'id': id,
        'name': 'Asha Rao',
        'email': 'asha@example.com',
        'role': role,
        'lastCheckInAt': '2026-02-10T00:00:00.000Z',
        'createdAt': '2026-01-01T00:00:00.000Z',
        'territory': territory,
        'territoryAssignments': assignments,
        'managedTerritories': managed,
      });

  group('role model', () {
    test('every wire value round-trips with web\'s label', () {
      expect(AppRole.fromWire('super_admin').label, 'Super Admin');
      expect(AppRole.fromWire('admin').label, 'Admin');
      expect(AppRole.fromWire('manager').label, 'Manager');
      expect(AppRole.fromWire('mr').label, 'MR');
    });

    test('an unknown role falls back rather than throwing', () {
      expect(AppRole.fromWire('wizard'), AppRole.mr);
      expect(AppRole.fromWire(null), AppRole.mr);
    });

    test('carries the descriptions web shows under each option', () {
      expect(AppRole.superAdmin.note, 'Full platform control across every module.');
      expect(AppRole.mr.note, 'Field execution for visits, samples, RCPA, and orders.');
    });
  });

  group('assignable roles', () {
    test('only a super admin can hand out super admin', () {
      expect(assignableRolesFor(AppRole.superAdmin), AppRole.values);
      expect(assignableRolesFor(AppRole.admin), [AppRole.admin, AppRole.manager, AppRole.mr]);
      expect(assignableRolesFor(AppRole.admin), isNot(contains(AppRole.superAdmin)));
    });
  });

  group('canChangeRole', () {
    test('nobody may change their own role, not even a super admin', () {
      // Mirrors the API's own guard: `if (id === sub) return 400`.
      expect(
        canChangeRole(actorRole: AppRole.superAdmin, actorId: 'u1', target: user(id: 'u1')),
        isFalse,
      );
    });

    test('a super admin may change anyone else', () {
      expect(
        canChangeRole(actorRole: AppRole.superAdmin, actorId: 'me', target: user(role: 'super_admin')),
        isTrue,
      );
    });

    test('an admin may not touch a super admin', () {
      // The API returns 403 "Only Super Admin can change a Super Admin user".
      expect(
        canChangeRole(actorRole: AppRole.admin, actorId: 'me', target: user(role: 'super_admin')),
        isFalse,
      );
      expect(
        canChangeRole(actorRole: AppRole.admin, actorId: 'me', target: user(role: 'manager')),
        isTrue,
      );
    });

    test('a manager or MR may never change a role', () {
      for (final actor in [AppRole.manager, AppRole.mr]) {
        expect(canChangeRole(actorRole: actor, actorId: 'me', target: user(role: 'mr')), isFalse);
      }
    });
  });

  group('territory mapping eligibility', () {
    test('MRs and managers can be mapped to operational territories', () {
      expect(user(role: 'mr').canMapTerritories, isTrue);
      expect(user(role: 'manager').canMapTerritories, isTrue);
      for (final role in ['admin', 'super_admin']) {
        expect(user(role: role).canMapTerritories, isFalse, reason: '$role is not mappable');
      }
    });
  });

  group('parsing', () {
    test('reads assignments with their nested territory', () {
      final row = user(assignments: [
        {
          'territoryId': 't1',
          'isPrimary': true,
          'territory': {'id': 't1', 'name': 'North Delhi', 'city': 'Delhi'},
        },
      ]);
      expect(row.territoryAssignments.single.territoryName, 'North Delhi');
      expect(row.territoryAssignments.single.territoryCity, 'Delhi');
      expect(row.territoryAssignments.single.isPrimary, isTrue);
    });

    test('sorts assignments primary-first for the badge row', () {
      final row = user(assignments: [
        {'territoryId': 't1', 'isPrimary': false, 'territory': {'id': 't1', 'name': 'A', 'city': 'X'}},
        {'territoryId': 't2', 'isPrimary': true, 'territory': {'id': 't2', 'name': 'B', 'city': 'Y'}},
      ]);
      expect(row.assignmentsSortedByPrimary.first.territoryId, 't2');
    });

    test('keeps managed territories separate from rep assignments', () {
      // A user can be the *head* of a territory without being a rep in it —
      // web badges those differently ("Head · {name}", warning tone).
      final row = user(managed: [
        {'id': 't9', 'name': 'West Zone'},
      ]);
      expect(row.managedTerritories.single.name, 'West Zone');
      expect(row.territoryAssignments, isEmpty);
    });

    test('exposes the single-FK territory used to seed the picker', () {
      // Reps assigned before the assignment table existed only have the FK,
      // so the mapping sheet merges it with the many-to-many rows.
      final row = user(territory: {'id': 't5', 'name': 'Legacy Zone'});
      expect(row.territoryId, 't5');
      expect(row.territoryName, 'Legacy Zone');
    });

    test('survives a row with no territory data at all', () {
      final row = user();
      expect(row.territoryId, isNull);
      expect(row.territoryAssignments, isEmpty);
      expect(row.managedTerritories, isEmpty);
      expect(row.assignmentsSortedByPrimary, isEmpty);
    });
  });

  group('HRMS managed status', () {
    test('not-configured is the safe default and never claims to be managed', () {
      expect(HrmsManagedStatus.notConfigured.configured, isFalse);
      expect(HrmsManagedStatus.notConfigured.enabled, isFalse);
    });
  });
}
