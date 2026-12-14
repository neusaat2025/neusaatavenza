import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import 'dio_client.dart';

/// Employee self-service on the phone: the person's own leave, attendance,
/// overtime, payslips and incentives.
///
/// The same API the web app's People pages use (`apps/web/lib/leave.ts`,
/// `attendance.ts`, `shifts.ts`, `payroll.ts`, `incentives.ts`), copied from
/// the HRMS mobile specification (`FLUTTER_MOBILE_SPEC.md` 6.7–6.16). Every
/// number that matters (days used, overtime hours, pay) is worked out by the
/// server; the phone only shows it and sends what the person chose.
///
/// Dates are plain `YYYY-MM-DD` strings, as the API sends them, so a day never
/// moves across midnight in another time zone.

// ---------------------------------------------------------------- shared

String _s(dynamic v) => v?.toString() ?? '';
String? _sn(dynamic v) {
  final s = v?.toString();
  return s == null || s.isEmpty ? null : s;
}

double _d(dynamic v) => v is num ? v.toDouble() : double.tryParse(v?.toString() ?? '') ?? 0;
double? _dn(dynamic v) => v == null ? null : (v is num ? v.toDouble() : double.tryParse(v.toString()));
int _i(dynamic v) => v is num ? v.toInt() : int.tryParse(v?.toString() ?? '') ?? 0;
Map<String, dynamic> _m(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
List<T> _list<T>(dynamic v, T Function(Map<String, dynamic>) f) =>
    (v is List ? v : const []).whereType<Map>().map((e) => f(Map<String, dynamic>.from(e))).toList();

class Named {
  const Named(this.id, this.name);
  final String id;
  final String name;
  factory Named.fromJson(Map<String, dynamic> j) => Named(_s(j['id']), _s(j['name']));
}

/// `pending | approved | rejected | cancelled`, as the leave, comp-off and
/// overtime APIs share it.
enum RequestStatus {
  pending('Waiting'),
  approved('Approved'),
  rejected('Rejected'),
  cancelled('Cancelled');

  const RequestStatus(this.label);
  final String label;

  static RequestStatus from(dynamic v) =>
      RequestStatus.values.firstWhere((s) => s.name == v?.toString(), orElse: () => RequestStatus.pending);
}

// ---------------------------------------------------------------- leave

const leaveLabels = <String, String>{
  'CL': 'Casual leave',
  'SL': 'Sick leave',
  'EL': 'Earned leave',
  'ML': 'Maternity leave',
  'PL': 'Paternity leave',
  'CO': 'Comp-off',
  'LWP': 'Leave without pay',
  'WFH': 'Work from home',
};
String leaveLabel(String type) => leaveLabels[type] ?? type;

class LeaveBalance {
  const LeaveBalance({
    required this.leaveType,
    required this.available,
    required this.allowedNow,
    required this.monthly,
    required this.minDays,
    required this.maxDays,
    required this.noticeDays,
    required this.entitlement,
    required this.accrued,
    required this.remaining,
    required this.pending,
    required this.used,
    required this.adjustment,
    required this.credited,
  });

  final String leaveType;
  /// The company has a policy for this type that applies to the person.
  final bool available;
  /// False during probation for the types the company restricts.
  final bool allowedNow;
  final bool monthly;
  final double minDays;
  final double? maxDays;
  final int noticeDays;
  /// The three below are null for leave without pay, which has no limit.
  final double? entitlement;
  final double? accrued;
  final double? remaining;
  final double pending;
  final double used;
  final double adjustment;
  /// Comp-off earned that year.
  final double credited;

  factory LeaveBalance.fromJson(Map<String, dynamic> j) => LeaveBalance(
        leaveType: _s(j['leaveType']),
        available: j['available'] == true,
        allowedNow: j['allowedNow'] == true,
        monthly: j['accrual'] == 'monthly',
        minDays: _d(j['minDays']),
        maxDays: _dn(j['maxDays']),
        noticeDays: _i(j['noticeDays']),
        entitlement: _dn(j['entitlement']),
        accrued: _dn(j['accrued']),
        remaining: _dn(j['remaining']),
        pending: _d(j['pending']),
        used: _d(j['used']),
        adjustment: _d(j['adjustment']),
        credited: _d(j['credited']),
      );
}

class Revocation {
  const Revocation({required this.id, required this.reason, required this.status, this.decisionNote});
  final String id;
  final String reason;
  final RequestStatus status;
  final String? decisionNote;
  factory Revocation.fromJson(Map<String, dynamic> j) => Revocation(
      id: _s(j['id']), reason: _s(j['reason']), status: RequestStatus.from(j['status']), decisionNote: _sn(j['decisionNote']));
}

class LeaveRequest {
  const LeaveRequest({
    required this.id,
    required this.user,
    required this.leaveType,
    required this.startDate,
    required this.endDate,
    required this.halfDay,
    required this.days,
    required this.reason,
    required this.status,
    required this.decisionNote,
    required this.revocations,
    required this.appliedForThem,
  });

  final String id;
  final Named user;
  final String leaveType;
  final String startDate;
  final String endDate;
  /// `first_half`, `second_half` or null.
  final String? halfDay;
  final double days;
  final String reason;
  final RequestStatus status;
  final String? decisionNote;
  /// Newest first, as the API sends them.
  final List<Revocation> revocations;
  final bool appliedForThem;

  Revocation? get waitingRevocation {
    for (final r in revocations) {
      if (r.status == RequestStatus.pending) return r;
    }
    return null;
  }

  factory LeaveRequest.fromJson(Map<String, dynamic> j) => LeaveRequest(
        id: _s(j['id']),
        user: Named.fromJson(_m(j['user'])),
        leaveType: _s(j['leaveType']),
        startDate: _s(j['startDate']),
        endDate: _s(j['endDate']),
        halfDay: _sn(j['halfDay']),
        days: _d(j['days']),
        reason: _s(j['reason']),
        status: RequestStatus.from(j['status']),
        decisionNote: _sn(j['decisionNote']),
        revocations: _list(j['revocations'], Revocation.fromJson),
        appliedForThem: j['appliedForThem'] == true,
      );
}

class Holiday {
  const Holiday(this.id, this.date, this.name);
  final String id;
  final String date;
  final String name;
  factory Holiday.fromJson(Map<String, dynamic> j) => Holiday(_s(j['id']), _s(j['date']), _s(j['name']));
}

class MyLeave {
  const MyLeave({required this.today, required this.year, required this.balances, required this.requests, required this.holidays});
  final String today;
  final int year;
  final List<LeaveBalance> balances;
  final List<LeaveRequest> requests;
  final List<Holiday> holidays;

  /// The types the person may apply for now.
  List<LeaveBalance> get applicable => balances.where((b) => b.available && b.allowedNow).toList();

  factory MyLeave.fromJson(Map<String, dynamic> j) => MyLeave(
        today: _s(j['today']),
        year: _i(j['year']),
        balances: _list(j['balances'], LeaveBalance.fromJson),
        requests: _list(j['requests'], LeaveRequest.fromJson),
        holidays: _list(j['holidays'], Holiday.fromJson),
      );
}

class CompOff {
  const CompOff({
    required this.id,
    required this.user,
    required this.workedDate,
    required this.hoursWorked,
    required this.days,
    required this.expiresAt,
    required this.notes,
    required this.status,
    required this.decisionNote,
  });
  final String id;
  final Named user;
  final String workedDate;
  final double hoursWorked;
  final double days;
  final String expiresAt;
  final String? notes;
  final RequestStatus status;
  final String? decisionNote;

  factory CompOff.fromJson(Map<String, dynamic> j) => CompOff(
        id: _s(j['id']),
        user: Named.fromJson(_m(j['user'])),
        workedDate: _s(j['workedDate']),
        hoursWorked: _d(j['hoursWorked']),
        days: _d(j['days']),
        expiresAt: _s(j['expiresAt']),
        notes: _sn(j['notes']),
        status: RequestStatus.from(j['status']),
        decisionNote: _sn(j['decisionNote']),
      );
}

class CompOffSuggestion {
  const CompOffSuggestion(this.date, this.workedHours, this.reason);
  final String date;
  final double? workedHours;
  final String reason;
  factory CompOffSuggestion.fromJson(Map<String, dynamic> j) =>
      CompOffSuggestion(_s(j['date']), _dn(j['workedHours']), _s(j['reason']));
}

class LeaveApprovals {
  const LeaveApprovals(this.requests, this.compOffs);
  final List<LeaveRequest> requests;
  final List<CompOff> compOffs;
  int get count => requests.length + compOffs.length;
}

class TeamAway {
  const TeamAway(this.id, this.user, this.startDate, this.endDate, this.halfDay, this.status);
  final String id;
  final Named user;
  final String startDate;
  final String endDate;
  final String? halfDay;
  final RequestStatus status;
  factory TeamAway.fromJson(Map<String, dynamic> j) => TeamAway(_s(j['id']), Named.fromJson(_m(j['user'])), _s(j['startDate']),
      _s(j['endDate']), _sn(j['halfDay']), RequestStatus.from(j['status']));
}

// ---------------------------------------------------------------- attendance

const attendanceLabels = <String, String>{
  'present': 'Present',
  'absent': 'Absent',
  'half_day': 'Half day',
  'on_leave': 'On leave',
  'holiday': 'Holiday',
};

class AttendanceRecord {
  const AttendanceRecord({
    required this.status,
    required this.checkIn,
    required this.checkOut,
    required this.workedHours,
    required this.source,
    required this.notes,
    required this.shiftName,
    required this.lateMinutes,
    required this.isLessHours,
    required this.beyondShiftHours,
  });
  final String status;
  /// `HH:mm`, in the company's time.
  final String? checkIn;
  final String? checkOut;
  final double? workedHours;
  /// `manual`, `excel_upload`, `biometric` or `field`.
  final String source;
  final String? notes;
  final String? shiftName;
  final int lateMinutes;
  final bool isLessHours;
  final double beyondShiftHours;

  factory AttendanceRecord.fromJson(Map<String, dynamic> j) => AttendanceRecord(
        status: _s(j['status']),
        checkIn: _sn(j['checkIn']),
        checkOut: _sn(j['checkOut']),
        workedHours: _dn(j['workedHours']),
        source: _s(j['source']),
        notes: _sn(j['notes']),
        shiftName: j['shift'] is Map ? _sn(j['shift']['name']) : null,
        lateMinutes: _i(j['lateMinutes']),
        isLessHours: j['isLessHours'] == true,
        beyondShiftHours: _d(j['beyondShiftHours']),
      );
}

class AttendanceDay {
  const AttendanceDay({required this.date, required this.record, required this.expected, required this.offDayWork});
  final String date;
  final AttendanceRecord? record;
  /// What the calendar expected when nothing is marked: a holiday, approved
  /// leave or a weekly off. Null for an ordinary working day.
  final String? expected;
  /// Worked on a weekly off or holiday: can be claimed as comp-off.
  final bool offDayWork;

  factory AttendanceDay.fromJson(Map<String, dynamic> j) {
    final e = j['expected'];
    String? expected;
    if (e is Map) {
      expected = switch (e['kind']) {
        'holiday' => 'Holiday: ${_s(e['name'])}',
        'leave' => e['halfDay'] == true ? 'Approved half-day leave' : 'On approved leave',
        'weekly_off' => 'Weekly off',
        _ => null,
      };
    }
    return AttendanceDay(
      date: _s(j['date']),
      record: j['record'] is Map ? AttendanceRecord.fromJson(_m(j['record'])) : null,
      expected: expected,
      offDayWork: j['offDayWork'] == true,
    );
  }
}

class AttendanceMonth {
  const AttendanceMonth({
    required this.month,
    required this.today,
    required this.joiningDate,
    required this.present,
    required this.halfDays,
    required this.absent,
    required this.onLeave,
    required this.hours,
    required this.days,
  });
  /// `YYYY-MM`.
  final String month;
  final String today;
  final String joiningDate;
  final int present;
  final int halfDays;
  final int absent;
  final int onLeave;
  final double hours;
  final List<AttendanceDay> days;

  bool get canGoBack => month.compareTo(joiningDate.length >= 7 ? joiningDate.substring(0, 7) : '') > 0;
  bool get canGoForward => today.length >= 7 && month.compareTo(today.substring(0, 7)) < 0;

  factory AttendanceMonth.fromJson(Map<String, dynamic> j) {
    final s = _m(j['summary']);
    return AttendanceMonth(
      month: _s(j['month']),
      today: _s(j['today']),
      joiningDate: _s(j['joiningDate']),
      present: _i(s['present']),
      halfDays: _i(s['halfDays']),
      absent: _i(s['absent']),
      onLeave: _i(s['onLeave']),
      hours: _d(s['hours']),
      days: _list(j['days'], AttendanceDay.fromJson),
    );
  }
}

// ---------------------------------------------------------------- overtime

class OvertimeClaim {
  const OvertimeClaim({
    required this.id,
    required this.user,
    required this.workedDate,
    required this.totalHours,
    required this.hoursVerified,
    required this.overtimeHours,
    required this.rate,
    required this.notes,
    required this.status,
    required this.currentLevel,
    required this.waitingFor,
    required this.lastNote,
  });
  final String id;
  final Named user;
  final String workedDate;
  final double totalHours;
  /// The hours came from attendance, not from what the person typed.
  final bool hoursVerified;
  final double overtimeHours;
  final double rate;
  final String? notes;
  final RequestStatus status;
  /// The level waiting for a decision; sent back with a decision so a second
  /// tap cannot also decide the next level.
  final int currentLevel;
  final String? waitingFor;
  /// The latest approver's note, if any.
  final String? lastNote;

  factory OvertimeClaim.fromJson(Map<String, dynamic> j) {
    final steps = _list(j['steps'], (s) => s);
    String? note;
    for (final s in steps.reversed) {
      final n = _sn(s['decisionNote']);
      if (n != null) {
        note = n;
        break;
      }
    }
    return OvertimeClaim(
      id: _s(j['id']),
      user: Named.fromJson(_m(j['user'])),
      workedDate: _s(j['workedDate']),
      totalHours: _d(j['totalHours']),
      hoursVerified: j['hoursVerified'] == true,
      overtimeHours: _d(j['overtimeHours']),
      rate: _d(j['rate']),
      notes: _sn(j['notes']),
      status: RequestStatus.from(j['status']),
      currentLevel: _i(j['currentLevel']),
      waitingFor: j['waitingFor'] is Map ? _sn(j['waitingFor']['name']) : null,
      lastNote: note,
    );
  }
}

class OvertimeSuggestion {
  const OvertimeSuggestion(this.date, this.workedHours, this.overtimeHours);
  final String date;
  final double workedHours;
  final double overtimeHours;
  factory OvertimeSuggestion.fromJson(Map<String, dynamic> j) =>
      OvertimeSuggestion(_s(j['date']), _d(j['workedHours']), _d(j['overtimeHours']));
}

class MyOvertime {
  const MyOvertime(this.claims, this.thresholdHours, this.rate);
  final List<OvertimeClaim> claims;
  final double thresholdHours;
  final double rate;
}

// ---------------------------------------------------------------- payslips

const monthNames = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

class PayslipRow {
  const PayslipRow({
    required this.id,
    required this.month,
    required this.year,
    required this.netSalary,
    required this.paymentDate,
    required this.daysWorked,
    required this.totalWorkingDays,
  });
  final String id;
  final int month;
  final int year;
  final double netSalary;
  final String paymentDate;
  final double daysWorked;
  final double totalWorkingDays;

  String get title => '${monthNames[(month - 1).clamp(0, 11)]} $year';

  factory PayslipRow.fromJson(Map<String, dynamic> j) => PayslipRow(
        id: _s(j['id']),
        month: _i(j['month']),
        year: _i(j['year']),
        netSalary: _d(j['netSalary']),
        paymentDate: _s(j['paymentDate']),
        daysWorked: _d(j['daysWorked']),
        totalWorkingDays: _d(j['totalWorkingDays']),
      );
}

class PayslipList {
  const PayslipList(this.items, this.years);
  final List<PayslipRow> items;
  final List<int> years;
}

class PayslipLine {
  const PayslipLine(this.label, this.amount);
  final String label;
  final double amount;
  factory PayslipLine.fromJson(Map<String, dynamic> j) => PayslipLine(_s(j['label']), _d(j['amount']));
}

class Payslip {
  const Payslip({
    required this.id,
    required this.monthName,
    required this.year,
    required this.periodStart,
    required this.periodEnd,
    required this.paymentDate,
    required this.employeeName,
    required this.employeeCode,
    required this.designation,
    required this.earnings,
    required this.totalEarnings,
    required this.deductions,
    required this.totalDeductions,
    required this.netSalary,
    required this.netInWords,
    required this.employerPf,
    required this.employerEsi,
    required this.daysTotal,
    required this.daysPaid,
    required this.daysUnpaid,
    required this.compOffDays,
  });
  final String id;
  final String monthName;
  final int year;
  final String periodStart;
  final String periodEnd;
  final String paymentDate;
  final String employeeName;
  final String? employeeCode;
  final String? designation;
  final List<PayslipLine> earnings;
  final double totalEarnings;
  final List<PayslipLine> deductions;
  final double totalDeductions;
  final double netSalary;
  final String netInWords;
  final double employerPf;
  final double employerEsi;
  final double daysTotal;
  final double daysPaid;
  final double daysUnpaid;
  final double compOffDays;

  factory Payslip.fromJson(Map<String, dynamic> j) {
    final e = _m(j['employee']);
    final er = _m(j['employer']);
    final d = _m(j['days']);
    return Payslip(
      id: _s(j['id']),
      monthName: _s(j['monthName']),
      year: _i(j['year']),
      periodStart: _s(j['periodStart']),
      periodEnd: _s(j['periodEnd']),
      paymentDate: _s(j['paymentDate']),
      employeeName: _s(e['name']),
      employeeCode: _sn(e['employeeCode']),
      designation: _sn(e['designation']),
      earnings: _list(j['earnings'], PayslipLine.fromJson),
      totalEarnings: _d(j['totalEarnings']),
      deductions: _list(j['deductions'], PayslipLine.fromJson),
      totalDeductions: _d(j['totalDeductions']),
      netSalary: _d(j['netSalary']),
      netInWords: _s(j['netInWords']),
      employerPf: _d(er['pf']),
      employerEsi: _d(er['esi']),
      daysTotal: _d(d['total']),
      daysPaid: _d(d['paid']),
      daysUnpaid: _d(d['unpaid']),
      compOffDays: _d(d['compOff']),
    );
  }
}

// ---------------------------------------------------------------- incentives

class IncentivePart {
  const IncentivePart(this.label, this.basis, this.payout);
  final String label;
  final String basis;
  final double payout;
  factory IncentivePart.fromJson(Map<String, dynamic> j) => IncentivePart(_s(j['label']), _s(j['basis']), _d(j['payout']));
}

/// A running scheme: what the person would earn on today's numbers.
class IncentiveEstimate {
  const IncentiveEstimate({
    required this.schemeName,
    required this.periodKey,
    required this.periodEnd,
    required this.target,
    required this.sales,
    required this.completedVisits,
    required this.achievementPct,
    required this.qualified,
    required this.reason,
    required this.parts,
    required this.gross,
    required this.capped,
  });
  final String schemeName;
  final String periodKey;
  final String periodEnd;
  final double target;
  final double sales;
  final int completedVisits;
  final double? achievementPct;
  final bool qualified;
  final String? reason;
  final List<IncentivePart> parts;
  final double gross;
  final bool capped;

  factory IncentiveEstimate.fromJson(Map<String, dynamic> j) {
    final scheme = _m(j['scheme']);
    final m = _m(j['measures']);
    final r = _m(j['result']);
    return IncentiveEstimate(
      schemeName: _s(scheme['name']),
      periodKey: _s(scheme['periodKey']),
      periodEnd: _s(scheme['periodEnd']),
      target: _d(m['target']),
      sales: _d(m['sales']),
      completedVisits: _i(m['completedVisits']),
      achievementPct: _dn(r['achievementPct']),
      qualified: r['qualified'] == true,
      reason: _sn(r['reason']),
      parts: _list(r['components'], IncentivePart.fromJson),
      gross: _d(r['gross']),
      capped: r['capped'] == true,
    );
  }
}

/// An approved or paid payout. Waiting and rejected ones are not shown to the
/// rep, as on the web.
class IncentivePayout {
  const IncentivePayout({
    required this.id,
    required this.schemeName,
    required this.periodKey,
    required this.net,
    required this.paid,
    required this.paidReference,
    required this.adjustment,
    required this.adjustmentNote,
    required this.parts,
    this.paymentLabel,
  });
  final String id;
  final String schemeName;
  final String periodKey;
  final double net;
  final bool paid;
  final String? paidReference;
  final double adjustment;
  final String? adjustmentNote;
  final List<IncentivePart> parts;

  /// Where the company pays it through payroll: "To be paid in the December 2026 payslip".
  final String? paymentLabel;

  /// The paid reference as shown: payroll writes a whole sentence, a person a reference.
  String? get paidText {
    final r = paidReference;
    if (r == null) return null;
    return r.startsWith('Paid in') ? r : 'Ref. $r';
  }

  factory IncentivePayout.fromJson(Map<String, dynamic> j) {
    final scheme = _m(j['scheme']);
    return IncentivePayout(
      id: _s(j['id']),
      schemeName: _s(scheme['name']),
      periodKey: _s(scheme['periodKey']),
      net: _d(j['net']),
      paid: j['status'] == 'paid',
      paidReference: _sn(j['paidReference']),
      adjustment: _d(j['adjustment']),
      adjustmentNote: _sn(j['adjustmentNote']),
      parts: _list(j['components'], IncentivePart.fromJson),
      paymentLabel: _sn(_m(j['payment'])['label']),
    );
  }
}

class MyIncentives {
  const MyIncentives(this.estimates, this.payouts);
  final List<IncentiveEstimate> estimates;
  final List<IncentivePayout> payouts;
}

// ---------------------------------------------------------------- client

class HrSelfApi {
  HrSelfApi(this._dio);
  final Dio _dio;

  Future<Map<String, dynamic>> _get(String path, [Map<String, dynamic>? query]) async {
    final r = await _dio.get<dynamic>(path, queryParameters: query?..removeWhere((_, v) => v == null));
    return _m(r.data);
  }

  Future<Map<String, dynamic>> _post(String path, [Map<String, dynamic> body = const {}]) async {
    final r = await _dio.post<dynamic>(path, data: body);
    return _m(r.data);
  }

  // Leave. A 404 from `myLeave` means the person has no employee record yet.
  Future<MyLeave> myLeave({int? year}) async => MyLeave.fromJson(await _get('/hr-my-leave', {'year': year}));

  Future<double> previewLeave({required String startDate, required String endDate, String? halfDay}) async =>
      _d((await _get('/hr-my-leave/preview', {'startDate': startDate, 'endDate': endDate, 'halfDay': halfDay}))['days']);

  /// The number of days is never sent: the server counts them.
  Future<void> applyLeave({
    required String leaveType,
    required String startDate,
    required String endDate,
    String? halfDay,
    required String reason,
  }) =>
      _post('/hr-my-leave/requests', {
        'leaveType': leaveType,
        'startDate': startDate,
        'endDate': endDate,
        'halfDay': halfDay,
        'reason': reason,
      });

  Future<void> cancelLeave(String id) => _post('/hr-my-leave/requests/$id/cancel');

  Future<void> takeBackLeave(String id, String reason) => _post('/hr-my-leave/requests/$id/revocation', {'reason': reason});

  Future<List<CompOff>> myCompOffs() async => _list((await _get('/hr-my-leave/comp-off'))['items'], CompOff.fromJson);

  Future<List<CompOffSuggestion>> compOffSuggestions() async =>
      _list((await _get('/hr-my-leave/comp-off/suggestions'))['items'], CompOffSuggestion.fromJson);

  Future<CompOff> claimCompOff({required String workedDate, required double hoursWorked, String? notes}) async =>
      CompOff.fromJson(_m((await _post('/hr-my-leave/comp-off', {
        'workedDate': workedDate,
        'hoursWorked': hoursWorked,
        'notes': notes,
      }))['compOff']));

  Future<LeaveApprovals> leaveApprovals() async {
    final j = await _get('/hr-my-leave/approvals');
    return LeaveApprovals(_list(j['items'], LeaveRequest.fromJson), _list(j['compOffs'], CompOff.fromJson));
  }

  /// Approve or reject new leave, or a request to take approved leave back.
  /// A rejection needs a reason of at least three characters.
  Future<void> decideLeave(LeaveRequest r, {required bool approve, String? note}) {
    final body = {'decision': approve ? 'approved' : 'rejected', if (note != null && note.trim().isNotEmpty) 'note': note.trim()};
    final takeBack = r.waitingRevocation;
    return _post(
        takeBack != null ? '/hr-my-leave/approvals/revocations/${takeBack.id}/decision' : '/hr-my-leave/approvals/${r.id}/decision',
        body);
  }

  Future<void> decideCompOff(String id, {required bool approve, String? note}) => _post(
      '/hr-my-leave/approvals/comp-off/$id/decision',
      {'decision': approve ? 'approved' : 'rejected', if (note != null && note.trim().isNotEmpty) 'note': note.trim()});

  Future<List<TeamAway>> teamAway(String from, String to) async =>
      _list((await _get('/hr-my-leave/team', {'from': from, 'to': to}))['items'], TeamAway.fromJson);

  // Attendance. A 404 means no employee record.
  Future<AttendanceMonth> myAttendance({String? month}) async =>
      AttendanceMonth.fromJson(await _get('/hr-my-attendance', {'month': month}));

  // Overtime.
  Future<MyOvertime> myOvertime() async {
    final j = await _get('/hr-my-overtime');
    final rules = _m(j['rules']);
    return MyOvertime(_list(j['items'], OvertimeClaim.fromJson), _d(rules['thresholdHours']), _d(rules['rate']));
  }

  Future<List<OvertimeSuggestion>> overtimeSuggestions() async =>
      _list((await _get('/hr-my-overtime/suggestions'))['items'], OvertimeSuggestion.fromJson);

  Future<List<OvertimeClaim>> overtimeApprovals() async =>
      _list((await _get('/hr-my-overtime/approvals'))['items'], OvertimeClaim.fromJson);

  /// `totalHours` only when attendance has no hours for the day; the server
  /// works out the overtime, threshold and rate.
  Future<OvertimeClaim> claimOvertime({required String workedDate, double? totalHours, String? notes}) async =>
      OvertimeClaim.fromJson(_m((await _post('/hr-my-overtime', {
        'workedDate': workedDate,
        'totalHours': totalHours,
        'notes': notes,
      }))['claim']));

  Future<void> decideOvertime(OvertimeClaim c, {required bool approve, String? note}) => _post('/hr-my-overtime/${c.id}/decision', {
        'decision': approve ? 'approved' : 'rejected',
        'level': c.currentLevel,
        if (note != null && note.trim().isNotEmpty) 'note': note.trim(),
      });

  // Payslips: only paid ones, once they are paid.
  Future<PayslipList> myPayslips({int? year}) async {
    final j = await _get('/hr-my-payslips', {'year': year});
    return PayslipList(_list(j['items'], PayslipRow.fromJson),
        (j['years'] is List ? j['years'] as List : const []).map(_i).toList());
  }

  Future<Payslip> payslip(String id) async => Payslip.fromJson(await _get('/hr-my-payslips/$id'));

  /// Saves the PDF to the app's temp folder and opens the share sheet: on a
  /// phone, "download" means share or save to Files.
  Future<void> sharePayslipPdf(PayslipRow p) async {
    final r = await _dio.get<List<int>>('/hr-my-payslips/${p.id}/pdf', options: Options(responseType: ResponseType.bytes));
    final bytes = r.data;
    if (bytes == null || bytes.isEmpty) throw StateError('The payslip came back empty.');
    final dir = await getTemporaryDirectory();
    final file = File('${dir.path}/${payslipFileName(p)}');
    await file.writeAsBytes(bytes, flush: true);
    await SharePlus.instance.share(ShareParams(files: [XFile(file.path, mimeType: 'application/pdf')], subject: 'Payslip ${p.title}'));
  }

  // Incentives.
  Future<MyIncentives> myIncentives() async {
    final j = await _get('/incentives/mine');
    return MyIncentives(_list(j['estimates'], IncentiveEstimate.fromJson), _list(j['payouts'], IncentivePayout.fromJson));
  }
}

/// The same name the web app gives the file.
String payslipFileName(PayslipRow p) => 'Payslip_${monthNames[(p.month - 1).clamp(0, 11)]}_${p.year}.pdf';

final hrSelfApiProvider = Provider<HrSelfApi>((ref) => HrSelfApi(ref.watch(apiClientProvider)));
