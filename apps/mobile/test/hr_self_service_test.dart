// Employee self-service on the phone (Step 3 part 2): leave, attendance,
// overtime, payslips and incentives, copied from the HRMS mobile specification
// and calling the same API as the web People pages.
//
// What matters most here is what the phone sends: the server counts leave
// days, works out overtime and pay, and decides one approval level at a time,
// so the phone must never send those numbers, and must send the level it
// showed so a second tap cannot also decide the next level.
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/hr_self_api.dart';
import 'package:pharmarep_mobile/core/navigation/app_module.dart';
import 'package:pharmarep_mobile/core/rbac/permissions.dart';
import 'package:pharmarep_mobile/features/access/account_hold_screen.dart';
import 'package:pharmarep_mobile/features/auth/auth_notifier.dart';
import 'package:pharmarep_mobile/features/auth/auth_state.dart';
import 'package:pharmarep_mobile/features/hr_self/hr_self_common.dart';
import 'package:pharmarep_mobile/features/hr_self/my_attendance_screen.dart';
import 'package:pharmarep_mobile/features/hr_self/my_incentives_screen.dart';
import 'package:pharmarep_mobile/features/hr_self/my_leave_screen.dart';
import 'package:pharmarep_mobile/features/hr_self/my_overtime_screen.dart';
import 'package:pharmarep_mobile/features/hr_self/my_payslips_screen.dart';

/// Answers by "METHOD /path" and records every request.
class _Server implements HttpClientAdapter {
  _Server(this.routes);
  final Map<String, Object> routes;
  final calls = <({String method, String path, Map<String, dynamic> query, dynamic body})>[];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? stream, Future<void>? cancel) async {
    calls.add((method: o.method, path: o.path, query: o.queryParameters, body: o.data));
    final answer = routes['${o.method} ${o.path}'] ?? (o.method == 'POST' ? <String, dynamic>{} : null);
    if (answer == null) return _json({'error': 'Not found'}, 404);
    if (answer is (int, Object)) return _json(answer.$2, answer.$1);
    return _json(answer, o.method == 'POST' ? 201 : 200);
  }

  ResponseBody _json(Object body, int status) =>
      ResponseBody.fromString(jsonEncode(body), status, headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});

  Iterable<dynamic> posts(String path) => calls.where((c) => c.method == 'POST' && c.path == path).map((c) => c.body);

  @override
  void close({bool force = false}) {}
}

HrSelfApi _api(_Server s) => HrSelfApi(Dio()..httpClientAdapter = s);

class _Perms extends PermissionsNotifier {
  _Perms(this._s);
  final PermissionState _s;
  @override
  Future<PermissionState> build() async => _s;
  @override
  Future<void> refresh() async {}
}

class _Auth extends AuthNotifier {
  @override
  Future<AuthState> build() async =>
      const AuthState(user: AppUser(id: 'u1', name: 'Neha Shah', email: 'n@example.com', role: 'employee', tenantId: 't1'));
}

const _write = {
  'hr_my_leave': AccessLevel.write,
  'hr_my_attendance': AccessLevel.read,
  'hr_my_overtime': AccessLevel.write,
  'hr_my_payslips': AccessLevel.read,
};

Future<void> _pump(WidgetTester tester, _Server server, Widget screen, {Map<String, AccessLevel> perms = _write}) async {
  // Tall enough that every section of a list is built.
  tester.view.physicalSize = const Size(800, 3000);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ProviderScope(
    overrides: [
      hrSelfApiProvider.overrideWithValue(_api(server)),
      permissionsProvider.overrideWith(() => _Perms(PermissionState(loaded: true, permissions: perms))),
      authNotifierProvider.overrideWith(_Auth.new),
    ],
    child: MaterialApp(home: Scaffold(body: screen)),
  ));
  await tester.pumpAndSettle();
}

Map<String, dynamic> _balance(String type, {bool available = true, bool allowedNow = true, double? remaining = 8}) => {
      'leaveType': type, 'policyName': type, 'available': available, 'allowedNow': allowedNow, 'accrual': 'annual',
      'minDays': 0.5, 'maxDays': null, 'noticeDays': 0, 'entitlement': remaining == null ? null : 12, 'accrued': remaining == null ? null : 12,
      'remaining': remaining, 'pending': 1, 'used': 3, 'adjustment': 0, 'credited': 0,
    };

Map<String, dynamic> _request(String id, String status, {List<Map<String, dynamic>> revocations = const [], String name = 'Neha Shah'}) => {
      'id': id, 'user': {'id': 'u1', 'name': name}, 'leaveType': 'CL', 'startDate': '2026-12-10', 'endDate': '2026-12-11',
      'halfDay': null, 'days': 2, 'reason': 'Family function', 'status': status, 'decisionNote': null,
      'revocations': revocations, 'appliedForThem': false,
    };

Map<String, dynamic> _myLeave({List<Map<String, dynamic>>? requests}) => {
      'today': '2026-12-05', 'year': 2026,
      'balances': [_balance('CL'), _balance('SL', allowedNow: false), _balance('LWP', remaining: null), _balance('ML', available: false)],
      'requests': requests ?? [_request('r1', 'pending'), _request('r2', 'approved')],
      'holidays': [{'id': 'h1', 'date': '2026-12-25', 'name': 'Christmas'}],
    };

Map<String, dynamic> _claim({int level = 2, String status = 'pending'}) => {
      'id': 'o1', 'user': {'id': 'u2', 'name': 'Ravi Kumar', 'employeeCode': 'E2'}, 'workedDate': '2026-12-02', 'totalHours': 11,
      'hoursVerified': false, 'attendanceHours': null, 'thresholdHours': 9, 'overtimeHours': 2, 'rate': 1.5, 'notes': 'Stock count',
      'status': status, 'currentLevel': level, 'waitingFor': {'id': 'm1', 'name': 'Suresh'},
      'steps': [{'level': 1, 'status': 'approved', 'decisionNote': 'Fine by me', 'decidedAt': null, 'approver': 'Asha', 'decidedBy': 'Asha'}],
    };

void main() {
  group('what the phone sends', () {
    test('a leave request never carries the number of days', () async {
      final s = _Server({});
      await _api(s).applyLeave(leaveType: 'CL', startDate: '2026-12-10', endDate: '2026-12-10', halfDay: 'first_half', reason: 'Doctor visit');
      final body = s.posts('/hr-my-leave/requests').single as Map;
      expect(body, {'leaveType': 'CL', 'startDate': '2026-12-10', 'endDate': '2026-12-10', 'halfDay': 'first_half', 'reason': 'Doctor visit'});
      expect(body.containsKey('days'), isFalse);
      expect(body.containsKey('userId'), isFalse, reason: 'left out means the person themself');
    });

    test('a decision on a take-back goes to the take-back, not the leave', () async {
      final s = _Server({});
      final takeBack = LeaveRequest.fromJson(_request('r9', 'approved', revocations: [
        {'id': 'v1', 'reason': 'Plans changed', 'status': 'pending', 'decisionNote': null},
      ]));
      await _api(s).decideLeave(takeBack, approve: false, note: 'Busy week');
      expect(s.posts('/hr-my-leave/approvals/revocations/v1/decision').single, {'decision': 'rejected', 'note': 'Busy week'});

      await _api(s).decideLeave(LeaveRequest.fromJson(_request('r1', 'pending')), approve: true);
      expect(s.posts('/hr-my-leave/approvals/r1/decision').single, {'decision': 'approved'});
    });

    test('an overtime decision names the level on screen', () async {
      final s = _Server({});
      await _api(s).decideOvertime(OvertimeClaim.fromJson(_claim(level: 2)), approve: true);
      expect(s.posts('/hr-my-overtime/o1/decision').single, {'decision': 'approved', 'level': 2});
    });

    test('an overtime claim sends the day and, only without attendance, the hours', () async {
      final s = _Server({'POST /hr-my-overtime': {'claim': _claim()}});
      await _api(s).claimOvertime(workedDate: '2026-12-02', totalHours: 10.5, notes: 'Audit');
      expect(s.posts('/hr-my-overtime').single, {'workedDate': '2026-12-02', 'totalHours': 10.5, 'notes': 'Audit'});
    });

    test('a comp-off claim sends the day and hours worked, not the days earned', () async {
      final s = _Server({'POST /hr-my-leave/comp-off': {'compOff': {}}});
      await _api(s).claimCompOff(workedDate: '2026-11-30', hoursWorked: 4.5);
      expect(s.posts('/hr-my-leave/comp-off').single, {'workedDate': '2026-11-30', 'hoursWorked': 4.5, 'notes': null});
    });
  });

  group('what the phone reads', () {
    test('only types allowed now are offered when applying', () {
      final leave = MyLeave.fromJson(_myLeave());
      expect(leave.applicable.map((b) => b.leaveType), ['CL', 'LWP']);
      expect(leave.balances.firstWhere((b) => b.leaveType == 'LWP').remaining, isNull, reason: 'no limit');
    });

    test('a day nobody marked shows what the calendar expected', () {
      AttendanceDay day(Object? expected) => AttendanceDay.fromJson({'date': '2026-12-01', 'record': null, 'expected': expected, 'offDayWork': false});
      expect(day({'kind': 'holiday', 'name': 'Diwali'}).expected, 'Holiday: Diwali');
      expect(day({'kind': 'leave', 'halfDay': true}).expected, 'Approved half-day leave');
      expect(day({'kind': 'weekly_off'}).expected, 'Weekly off');
      expect(day(null).expected, isNull);
    });

    test('rupees use Indian grouping, and the payslip file is named as on the web', () {
      expect(money(123456.5), '₹1,23,456.50');
      expect(payslipFileName(const PayslipRow(id: 'p', month: 11, year: 2026, netSalary: 0, paymentDate: '', daysWorked: 0, totalWorkingDays: 0)),
          'Payslip_November_2026.pdf');
    });
  });

  group('screens', () {
    testWidgets('leave: balance, requests, and a cancel that asks first', (tester) async {
      final s = _Server({'GET /hr-my-leave': _myLeave(), 'GET /hr-my-leave/approvals': {'items': [], 'compOffs': []}});
      await _pump(tester, s, const MyLeaveScreen());
      expect(find.text('Casual leave'), findsWidgets);
      expect(find.text('8 left'), findsWidgets);
      expect(find.text('No limit'), findsOneWidget);
      expect(find.textContaining('Not available during probation'), findsOneWidget);
      expect(find.text('Apply for leave'), findsOneWidget);
      expect(find.text('Take back'), findsOneWidget);

      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(find.text('Cancel this request?'), findsOneWidget);
      await tester.tap(find.text('Cancel request'));
      await tester.pumpAndSettle();
      expect(s.posts('/hr-my-leave/requests/r1/cancel'), hasLength(1));
    });

    testWidgets('leave: read-only access shows no apply, cancel or take back', (tester) async {
      final s = _Server({'GET /hr-my-leave': _myLeave(), 'GET /hr-my-leave/approvals': {'items': [], 'compOffs': []}});
      await _pump(tester, s, const MyLeaveScreen(), perms: const {'hr_my_leave': AccessLevel.read});
      expect(find.text('Apply for leave'), findsNothing);
      expect(find.text('Cancel'), findsNothing);
      expect(find.text('Take back'), findsNothing);
    });

    testWidgets('leave: no employee record is said plainly', (tester) async {
      final s = _Server({'GET /hr-my-leave/approvals': {'items': [], 'compOffs': []}});
      await _pump(tester, s, const MyLeaveScreen());
      expect(find.text('No employee record yet'), findsOneWidget);
      expect(find.text('Apply for leave'), findsNothing);
    });

    testWidgets('leave: a manager sees requests waiting for them, and a rejection needs a reason', (tester) async {
      final s = _Server({
        'GET /hr-my-leave': _myLeave(requests: []),
        'GET /hr-my-leave/approvals': {'items': [_request('r5', 'pending', name: 'Ravi Kumar')], 'compOffs': []},
      });
      await _pump(tester, s, const MyLeaveScreen());
      expect(find.text('Waiting for your decision (1)'), findsOneWidget);
      await tester.tap(find.text('Review'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Reject'));
      await tester.pumpAndSettle();
      final send = find.widgetWithText(FilledButton, 'Reject');
      expect(tester.widget<FilledButton>(send).onPressed, isNull, reason: 'no reason yet');
      await tester.enterText(find.byType(TextField), 'Audit week');
      await tester.pump();
      await tester.tap(send);
      await tester.pumpAndSettle();
      expect(s.posts('/hr-my-leave/approvals/r5/decision').single, {'decision': 'rejected', 'note': 'Audit week'});
    });

    testWidgets('attendance: month totals and an unmarked day', (tester) async {
      final s = _Server({
        'GET /hr-my-attendance': {
          'month': '2026-12', 'today': '2026-12-05', 'joiningDate': '2025-04-01',
          'summary': {'present': 3, 'halfDays': 1, 'absent': 0, 'onLeave': 0, 'holidays': 0, 'hours': 30.5, 'notMarked': 1},
          'days': [
            {'date': '2026-12-02', 'record': {'status': 'present', 'checkIn': '09:30', 'checkOut': '18:30', 'workedHours': 9, 'source': 'field', 'notes': null,
              'shift': {'id': 's', 'code': 'G', 'name': 'General'}, 'lateMinutes': 15, 'isLessHours': false, 'beyondShiftHours': 0}, 'expected': null, 'offDayWork': false},
            {'date': '2026-12-03', 'record': null, 'expected': null, 'offDayWork': false},
          ],
        },
      });
      await _pump(tester, s, const MyAttendanceScreen());
      expect(find.text('December 2026'), findsOneWidget);
      expect(find.text('30.5 h'), findsOneWidget);
      expect(find.text('Not marked'), findsOneWidget);
      expect(find.textContaining('From field day'), findsOneWidget);
      expect(find.textContaining('Late 15 min'), findsOneWidget);
      // Nothing after the current month.
      expect(tester.widget<IconButton>(find.widgetWithIcon(IconButton, Icons.chevron_right)).onPressed, isNull);
    });

    testWidgets('overtime: a decision is sent with the level on screen', (tester) async {
      final s = _Server({
        'GET /hr-my-overtime': {'items': [], 'rules': {'thresholdHours': 9, 'rate': 1.5}},
        'GET /hr-my-overtime/suggestions': {'items': []},
        'GET /hr-my-overtime/approvals': {'items': [_claim(level: 2)]},
      });
      await _pump(tester, s, const MyOvertimeScreen());
      expect(find.textContaining('1.5 times pay'), findsWidgets);
      expect(find.text('Hours entered by hand'), findsOneWidget);
      await tester.tap(find.text('Review'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Approve'));
      await tester.pumpAndSettle();
      expect(s.posts('/hr-my-overtime/o1/decision').single, {'decision': 'approved', 'level': 2});
    });

    testWidgets('overtime: a day picked from attendance sends no typed hours', (tester) async {
      final s = _Server({
        'GET /hr-my-overtime': {'items': [], 'rules': {'thresholdHours': 9, 'rate': 2}},
        'GET /hr-my-overtime/suggestions': {'items': [{'date': '2026-12-01', 'workedHours': 11.5, 'overtimeHours': 2.5}]},
        'GET /hr-my-overtime/approvals': {'items': []},
        'POST /hr-my-overtime': {'claim': _claim()},
      });
      await _pump(tester, s, const MyOvertimeScreen());
      await tester.tap(find.text('Claim'));
      await tester.pumpAndSettle();
      expect(find.textContaining('11.5 h worked according to your attendance'), findsOneWidget);
      await tester.tap(find.text('Send claim'));
      await tester.pumpAndSettle();
      expect(s.posts('/hr-my-overtime').single, {'workedDate': '2026-12-01', 'totalHours': null, 'notes': null});
    });

    testWidgets('payslips: the latest salary paid, and an empty year said plainly', (tester) async {
      final s = _Server({
        'GET /hr-my-payslips': {
          'items': [{'id': 'p1', 'month': 11, 'year': 2026, 'netSalary': 45230.5, 'paymentDate': '2026-11-30', 'daysWorked': 28, 'totalWorkingDays': 30}],
          'years': [2026],
        },
      });
      await _pump(tester, s, const MyPayslipsScreen());
      expect(find.text('Latest salary paid, November 2026'), findsOneWidget);
      expect(find.text('₹45,230.50'), findsWidgets);
      expect(find.textContaining('28 of 30 days paid'), findsWidgets);

      final empty = _Server({'GET /hr-my-payslips': {'items': [], 'years': []}});
      await _pump(tester, empty, const MyPayslipsScreen());
      expect(find.text('No payslips yet'), findsOneWidget);
    });

    testWidgets('incentives: an estimate, and why it does not qualify', (tester) async {
      final s = _Server({
        'GET /incentives/mine': {
          'estimates': [{
            'scheme': {'id': 's1', 'name': 'December push', 'periodKey': '2026-12', 'periodEnd': '2027-01-01'},
            'measures': {'target': 100000, 'sales': 40000, 'orders': 3, 'completedVisits': 12},
            'result': {'achievementPct': 40, 'qualified': false, 'reason': 'Below 80% of target', 'components': [], 'gross': 0, 'capped': false},
          }],
          'payouts': [{'id': 'x', 'status': 'paid', 'net': 5000, 'adjustment': 0, 'adjustmentNote': null, 'paidReference': 'UTR1', 'components': [],
            'scheme': {'name': 'November push', 'periodKey': '2026-11'}}],
        },
      });
      await _pump(tester, s, const MyIncentivesScreen());
      expect(find.text('Estimate, 2026-12'), findsOneWidget);
      expect(find.textContaining('40% of target'), findsOneWidget);
      expect(find.text('Below 80% of target'), findsOneWidget);
      expect(find.text('Paid'), findsOneWidget);
      expect(find.textContaining('Ref. UTR1'), findsOneWidget);
    });
  });

  group('navigation', () {
    test('each screen is gated by the API module of the same name', () {
      expect({for (final p in ['/my-leave', '/my-attendance', '/my-overtime', '/my-payslips', '/my-incentives']) p: AppModules.forPath(p)?.id}, {
        '/my-leave': 'hr_my_leave',
        '/my-attendance': 'hr_my_attendance',
        '/my-overtime': 'hr_my_overtime',
        '/my-payslips': 'hr_my_payslips',
        '/my-incentives': 'targets',
      });
      // My Day stays its own module.
      expect(AppModules.forPath('/my-day')?.id, 'my_day');
    });

    test('a field rep without payroll in the plan does not see payslips', () {
      final visible = AppModules.forWorkspace(false, const PermissionState(loaded: true, permissions: {'hr_my_leave': AccessLevel.write}).can);
      expect(visible.map((m) => m.path), contains('/my-leave'));
      expect(visible.map((m) => m.path), isNot(contains('/my-payslips')));
    });

    test('a storekeeper keeps their own self-service in the warehouse workspace', () {
      final visible = AppModules.forWorkspace(true, const PermissionState(loaded: true, workspace: 'warehouse', permissions: _write).can);
      expect(visible.where((m) => m.path.startsWith('/my-')).map((m) => m.group).toSet(), {ModuleGroup.personal});
      expect(visible.map((m) => m.path), containsAll(AppModules.selfServicePaths));
    });

    testWidgets('office staff see the self-service their plan includes', (tester) async {
      await tester.pumpWidget(ProviderScope(
        overrides: [
          permissionsProvider.overrideWith(() => _Perms(const PermissionState(loaded: true, role: 'employee', permissions: {
                'hr_my_leave': AccessLevel.write,
                'hr_my_attendance': AccessLevel.read,
              }))),
          authNotifierProvider.overrideWith(_Auth.new),
        ],
        child: const MaterialApp(home: OfficeStaffScreen()),
      ));
      await tester.pumpAndSettle();
      expect(find.text('My Leave'), findsOneWidget);
      expect(find.text('My Attendance'), findsOneWidget);
      expect(find.text('My Payslips'), findsNothing, reason: 'payroll is not in this plan');
      expect(find.textContaining('Your own self-service is below'), findsOneWidget);
    });
  });
}
