import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/hr_self_api.dart';
import '../../core/rbac/permissions.dart';
import '../../shared/widgets/pr_badge.dart';
import 'hr_self_common.dart';

/// HRMS attendance calendar (spec 6.7), for the person's own days only.
/// Marking is HR's job, so there is no form here: the web page says the same,
/// "Ask HR if something is wrong".

final myAttendanceProvider =
    FutureProvider.autoDispose.family<AttendanceMonth, String?>((ref, month) => ref.watch(hrSelfApiProvider).myAttendance(month: month));

String monthTitle(String month) {
  final d = DateTime.tryParse('$month-01');
  return d == null ? month : DateFormat('MMMM yyyy').format(d);
}

String shiftMonth(String month, int by) {
  final d = DateTime.parse('$month-01');
  return DateFormat('yyyy-MM').format(DateTime(d.year, d.month + by));
}

PrBadgeTone attendanceTone(String status) => switch (status) {
      'present' => PrBadgeTone.success,
      'absent' => PrBadgeTone.danger,
      'half_day' => PrBadgeTone.warning,
      'on_leave' => PrBadgeTone.info,
      _ => PrBadgeTone.neutral,
    };

const _sources = {'biometric': 'From device', 'field': 'From field day'};

class MyAttendanceScreen extends ConsumerStatefulWidget {
  const MyAttendanceScreen({super.key});

  @override
  ConsumerState<MyAttendanceScreen> createState() => _MyAttendanceScreenState();
}

class _MyAttendanceScreenState extends ConsumerState<MyAttendanceScreen> {
  String? _month;

  Future<void> _refresh() async {
    ref.invalidate(myAttendanceProvider(_month));
    try {
      await ref.read(myAttendanceProvider(_month).future);
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final value = ref.watch(myAttendanceProvider(_month));
    final canLeave = ref.watch(permissionsProvider).valueOrNull?.can('hr_my_leave', AccessLevel.write) ?? false;
    return Scaffold(
      // AppShell draws the title bar for module screens.
      body: HrAsyncBody<AttendanceMonth>(
        value: value,
        onRefresh: _refresh,
        builder: (m) => [
          const HrMuted('Your days as marked by your manager or HR, or recorded by a device or a field day. Ask HR if something is wrong.'),
          const SizedBox(height: 8),
          Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            IconButton(
              tooltip: 'Month before',
              onPressed: m.canGoBack ? () => setState(() => _month = shiftMonth(m.month, -1)) : null,
              icon: const Icon(Icons.chevron_left),
            ),
            SizedBox(
                width: 160, child: Text(monthTitle(m.month), textAlign: TextAlign.center, style: Theme.of(context).textTheme.titleMedium)),
            IconButton(
              tooltip: 'Next month',
              onPressed: m.canGoForward ? () => setState(() => _month = shiftMonth(m.month, 1)) : null,
              icon: const Icon(Icons.chevron_right),
            ),
          ]),
          Wrap(spacing: 8, runSpacing: 8, children: [
            _Total('Present', '${m.present}'),
            _Total('Half days', '${m.halfDays}'),
            _Total('Absent', '${m.absent}'),
            _Total('On leave', '${m.onLeave}'),
            _Total('Hours', hoursText(m.hours)),
          ]),
          const SizedBox(height: 12),
          if (m.days.isEmpty) const HrMuted('Nothing to show for this month yet.'),
          for (final d in m.days) _DayTile(d, canLeave: canLeave),
        ],
      ),
    );
  }
}

class _Total extends StatelessWidget {
  const _Total(this.label, this.value);
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Container(
        width: 100,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          border: Border.all(color: Theme.of(context).dividerColor),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          HrMuted(label),
          Text(value, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
        ]),
      );
}

String _late(int m) => m < 60 ? '$m min' : '${m ~/ 60} h${m % 60 > 0 ? ' ${m % 60} min' : ''}';

class _DayTile extends StatelessWidget {
  const _DayTile(this.d, {required this.canLeave});
  final AttendanceDay d;
  final bool canLeave;

  @override
  Widget build(BuildContext context) {
    final r = d.record;
    final notes = <String>[
      if (r != null && (r.checkIn != null || r.checkOut != null)) '${r.checkIn ?? '—'} to ${r.checkOut ?? '—'}',
      if (r?.workedHours != null) hoursText(r!.workedHours),
      if (r != null && _sources[r.source] != null) _sources[r.source]!,
      if (r?.shiftName != null) '${r!.shiftName} shift',
      if (r != null && r.lateMinutes > 0) 'Late ${_late(r.lateMinutes)}',
      if (r != null && r.isLessHours) 'Short hours',
      if (r != null && r.beyondShiftHours > 0) 'Beyond shift ${hoursText(r.beyondShiftHours)}',
      if (d.offDayWork) 'Worked on a ${d.expected?.startsWith('Holiday') == true ? 'holiday' : 'weekly off'}',
      // Unmarked: what the calendar expected. Marked: only approved leave.
      if (d.expected != null && (r == null || (!d.offDayWork && d.expected!.contains('leave')))) d.expected!,
      if (r?.notes != null) r!.notes!,
    ];
    return Card(
      margin: const EdgeInsets.only(bottom: 6),
      child: ListTile(
        dense: true,
        title: Text('${fmtDay(d.date)}  ${weekday(d.date)}'),
        subtitle: notes.isEmpty && !d.offDayWork
            ? null
            : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (notes.isNotEmpty) Text(notes.join(' · ')),
                if (d.offDayWork && canLeave)
                  GestureDetector(
                    onTap: () => context.push('/my-leave'),
                    child: Text('Claim comp-off',
                        style: TextStyle(decoration: TextDecoration.underline, color: Theme.of(context).colorScheme.primary)),
                  ),
              ]),
        trailing: r == null
            ? (d.expected == null ? const PrBadge('Not marked', tone: PrBadgeTone.warning) : null)
            : PrBadge(attendanceLabels[r.status] ?? r.status, tone: attendanceTone(r.status)),
      ),
    );
  }
}
