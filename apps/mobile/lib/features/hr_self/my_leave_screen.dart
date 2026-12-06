import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/hr_self_api.dart';
import '../../core/rbac/permissions.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/unsaved_changes_guard.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_badge.dart';
import 'hr_self_common.dart';
import 'hr_approval_counts.dart';

/// HRMS "My Leave" (spec 6.9–6.12): balance, requests, comp-off, holidays,
/// and what is waiting for the person's decision when people report to them.
/// The same API and wording as the web page `people/leave`.

final myLeaveProvider = FutureProvider.autoDispose.family<MyLeave, int?>((ref, year) => ref.watch(hrSelfApiProvider).myLeave(year: year));
final leaveApprovalsProvider = FutureProvider.autoDispose<LeaveApprovals>((ref) => ref.watch(hrSelfApiProvider).leaveApprovals());
final myCompOffsProvider = FutureProvider.autoDispose<List<CompOff>>((ref) => ref.watch(hrSelfApiProvider).myCompOffs());
final compOffSuggestionsProvider =
    FutureProvider.autoDispose<List<CompOffSuggestion>>((ref) => ref.watch(hrSelfApiProvider).compOffSuggestions());
final teamAwayProvider = FutureProvider.autoDispose.family<List<TeamAway>, String>((ref, today) {
  final to = isoDay(DateTime.parse(today).add(const Duration(days: 30)));
  return ref.watch(hrSelfApiProvider).teamAway(today, to);
});

class MyLeaveScreen extends ConsumerStatefulWidget {
  const MyLeaveScreen({super.key});

  @override
  ConsumerState<MyLeaveScreen> createState() => _MyLeaveScreenState();
}

class _MyLeaveScreenState extends ConsumerState<MyLeaveScreen> {
  int? _year;

  Future<void> _refresh() async {
    ref.invalidate(myLeaveProvider);
    ref.invalidate(leaveApprovalsProvider);
    ref.invalidate(hrApprovalCountsProvider);
    ref.invalidate(myCompOffsProvider);
    ref.invalidate(compOffSuggestionsProvider);
    ref.invalidate(teamAwayProvider);
    try {
      await ref.read(myLeaveProvider(_year).future);
    } catch (_) {}
  }

  Future<void> _run(Future<void> Function() action, String done) async {
    try {
      await action();
      if (mounted) showAppSnack(context, done);
    } catch (e) {
      if (mounted) showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
    }
    await _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final canWrite = ref.watch(permissionsProvider).valueOrNull?.can('hr_my_leave', AccessLevel.write) ?? false;
    final leave = ref.watch(myLeaveProvider(_year));
    final data = leave.valueOrNull;
    return Scaffold(
      // The shell already resizes for the keyboard.
      resizeToAvoidBottomInset: false,
      // AppShell draws the title bar for module screens.
      floatingActionButton: canWrite && data != null
          ? FloatingActionButton.extended(
              onPressed: () => _apply(data),
              icon: const Icon(Icons.add),
              label: const Text('Apply for leave'),
            )
          : null,
      body: HrAsyncBody<MyLeave>(
        value: leave,
        onRefresh: _refresh,
        noRecordText: 'Ask your HR team to add your employee record before you apply for leave.',
        builder: (d) => [
          const HrMuted('Days are held as soon as you apply, and returned if the request is rejected or cancelled.'),
          _Approvals(canWrite: canWrite, run: _run),
          HrSection('Balance', trailing: _yearPicker(d)),
          for (final b in d.balances) _BalanceTile(b, year: d.year),
          const HrSection('My requests'),
          if (d.requests.isEmpty) HrMuted('No leave requests in ${d.year}.'),
          for (final r in d.requests) _RequestTile(r, canWrite: canWrite, run: _run),
          _CompOffSection(canWrite: canWrite, run: _run),
          HrSection('Holidays in ${d.year}'),
          if (d.holidays.isEmpty) const HrMuted('No holidays added yet.'),
          for (final h in d.holidays)
            ListTile(dense: true, contentPadding: EdgeInsets.zero, title: Text(h.name), trailing: Text(fmtDay(h.date))),
          if (d.today.isNotEmpty) _TeamAway(today: d.today),
        ],
      ),
    );
  }

  Widget _yearPicker(MyLeave d) {
    final thisYear = int.tryParse(d.today.length >= 4 ? d.today.substring(0, 4) : '') ?? d.year;
    return DropdownButton<int>(
      value: d.year,
      underline: const SizedBox.shrink(),
      items: [
        for (final y in {thisYear - 1, thisYear, thisYear + 1, d.year}) DropdownMenuItem(value: y, child: Text('$y'))
      ],
      onChanged: (y) => setState(() => _year = y),
    );
  }

  Future<void> _apply(MyLeave current) async {
    final sent = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      useRootNavigator: true,
      // Drag-to-dismiss would bypass the unsaved-changes guard.
      enableDrag: false,
      builder: (_) => ApplyLeaveSheet(today: current.today),
    );
    if (sent == true) {
      if (mounted) showAppSnack(context, 'Leave request sent');
      await _refresh();
    }
  }
}

class _BalanceTile extends StatelessWidget {
  const _BalanceTile(this.b, {required this.year});
  final LeaveBalance b;
  final int year;

  @override
  Widget build(BuildContext context) {
    final left = b.remaining == null ? 'No limit' : '${_n(b.remaining!)} left';
    final notes = [
      if (b.entitlement != null) '${_n(b.entitlement!)} for the year',
      if (b.monthly && b.accrued != null) '${_n(b.accrued!)} available so far',
      if (b.credited > 0) '${_n(b.credited)} comp-off earned',
      if (b.adjustment != 0) 'adjusted ${b.adjustment > 0 ? '+' : ''}${_n(b.adjustment)}',
      if (b.pending > 0) '${_n(b.pending)} waiting',
      if (b.used > 0) '${_n(b.used)} approved',
    ];
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        title: Text(leaveLabel(b.leaveType)),
        subtitle: Text([
          if (notes.isNotEmpty) notes.join(' · '),
          if (!b.allowedNow) 'Not available during probation',
          if (!b.available) 'Not in your leave policy',
        ].join('\n')),
        trailing: Text(left, style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700)),
      ),
    );
  }

  static String _n(double n) => n == n.roundToDouble() ? n.toInt().toString() : n.toString();
}

class _RequestTile extends StatelessWidget {
  const _RequestTile(this.r, {required this.canWrite, required this.run});
  final LeaveRequest r;
  final bool canWrite;
  final Future<void> Function(Future<void> Function(), String) run;

  @override
  Widget build(BuildContext context) {
    final latest = r.revocations.isEmpty ? null : r.revocations.first;
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(child: Text('${leaveLabel(r.leaveType)}, ${dayCount(r.days)}', style: const TextStyle(fontWeight: FontWeight.w600))),
            PrBadge(r.status.label, tone: statusTone(r.status)),
          ]),
          const SizedBox(height: 4),
          Text(leaveDates(startDate: r.startDate, endDate: r.endDate, halfDay: r.halfDay)),
          HrMuted(r.reason),
          if (r.appliedForThem) const HrMuted('Applied for you'),
          if (r.decisionNote != null) HrMuted(r.decisionNote!),
          if (latest?.status == RequestStatus.pending) const HrMuted('Asked to take this back'),
          if (latest?.status == RequestStatus.rejected) HrMuted('Take-back rejected: ${latest!.decisionNote ?? ''}'),
          if (canWrite && (r.status == RequestStatus.pending || (r.status == RequestStatus.approved && r.waitingRevocation == null)))
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: () => r.status == RequestStatus.pending ? _cancel(context) : _takeBack(context),
                child: Text(r.status == RequestStatus.pending ? 'Cancel' : 'Take back'),
              ),
            ),
        ]),
      ),
    );
  }

  Future<void> _cancel(BuildContext context) async {
    final api = ProviderScope.containerOf(context).read(hrSelfApiProvider);
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Cancel this request?'),
        content: Text('${leaveDates(startDate: r.startDate, endDate: r.endDate, halfDay: r.halfDay)}. The days go back to your balance.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Keep it')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Cancel request')),
        ],
      ),
    );
    if (ok == true) await run(() => api.cancelLeave(r.id), 'Request cancelled');
  }

  Future<void> _takeBack(BuildContext context) async {
    final api = ProviderScope.containerOf(context).read(hrSelfApiProvider);
    final reason = await askReason(
      context,
      title: 'Take back this leave?',
      message: '${leaveDates(startDate: r.startDate, endDate: r.endDate, halfDay: r.halfDay)}. '
          'Your manager or an admin must agree. The leave stands until they do.',
      confirm: 'Send',
    );
    if (reason != null) await run(() => api.takeBackLeave(r.id, reason), 'Sent for a decision');
  }
}

class _Approvals extends ConsumerWidget {
  const _Approvals({required this.canWrite, required this.run});
  final bool canWrite;
  final Future<void> Function(Future<void> Function(), String) run;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final a = ref.watch(leaveApprovalsProvider).valueOrNull;
    if (a == null || a.count == 0) return const SizedBox.shrink();
    final api = ref.read(hrSelfApiProvider);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      HrSection('Waiting for your decision (${a.count})'),
      for (final r in a.requests)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            title: Text(r.user.name),
            subtitle: Text('${leaveLabel(r.leaveType)}, ${dayCount(r.days)}\n'
                '${leaveDates(startDate: r.startDate, endDate: r.endDate, halfDay: r.halfDay)}\n'
                '${r.waitingRevocation != null ? 'Take back approved leave: ${r.waitingRevocation!.reason}' : r.reason}'),
            isThreeLine: true,
            trailing: canWrite
                ? TextButton(
                    onPressed: () async {
                      final takeBack = r.waitingRevocation != null;
                      final d = await askDecision(context,
                          title: takeBack ? 'Take back ${r.user.name}\'s leave?' : '${r.user.name}\'s leave request',
                          message: takeBack ? 'Approving cancels the leave and returns the days.' : null);
                      if (d != null) {
                        await run(() => api.decideLeave(r, approve: d.approve, note: d.note), d.approve ? 'Approved' : 'Rejected');
                      }
                    },
                    child: const Text('Review'),
                  )
                : null,
          ),
        ),
      for (final c in a.compOffs)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            title: Text(c.user.name),
            subtitle: Text('Comp-off, ${dayCount(c.days)} for ${fmtDay(c.workedDate)} (${hoursText(c.hoursWorked)})'
                '${c.notes == null ? '' : '\n${c.notes}'}'),
            trailing: canWrite
                ? TextButton(
                    onPressed: () async {
                      final d = await askDecision(context, title: '${c.user.name}\'s comp-off');
                      if (d != null) {
                        await run(() => api.decideCompOff(c.id, approve: d.approve, note: d.note), d.approve ? 'Approved' : 'Rejected');
                      }
                    },
                    child: const Text('Review'),
                  )
                : null,
          ),
        ),
    ]);
  }
}

class _CompOffSection extends ConsumerWidget {
  const _CompOffSection({required this.canWrite, required this.run});
  final bool canWrite;
  final Future<void> Function(Future<void> Function(), String) run;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mine = ref.watch(myCompOffsProvider).valueOrNull ?? const <CompOff>[];
    final suggestions =
        canWrite ? ref.watch(compOffSuggestionsProvider).valueOrNull ?? const <CompOffSuggestion>[] : const <CompOffSuggestion>[];
    if (mine.isEmpty && suggestions.isEmpty) return const SizedBox.shrink();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const HrSection('Comp-off'),
      if (suggestions.isNotEmpty) const HrMuted('You worked on these days off. Claim them as comp-off.'),
      for (final s in suggestions)
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(fmtDay(s.date)),
          subtitle:
              Text([if (s.workedHours != null) '${hoursText(s.workedHours)} worked', s.reason].where((t) => t.isNotEmpty).join(' · ')),
          trailing: TextButton(onPressed: () => _claim(context, ref, s), child: const Text('Claim')),
        ),
      for (final c in mine)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            title: Text('${dayCount(c.days)} for ${fmtDay(c.workedDate)}'),
            subtitle: Text([
              '${hoursText(c.hoursWorked)} worked',
              if (c.status == RequestStatus.approved) 'use by ${fmtDay(c.expiresAt)}',
              if (c.decisionNote != null) c.decisionNote!,
            ].join(' · ')),
            trailing: PrBadge(c.status.label, tone: statusTone(c.status)),
          ),
        ),
    ]);
  }

  Future<void> _claim(BuildContext context, WidgetRef ref, CompOffSuggestion s) async {
    final api = ref.read(hrSelfApiProvider);
    final hours = TextEditingController(text: s.workedHours == null ? '' : _quarter(s.workedHours!).toString());
    final notes = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Claim comp-off for ${fmtDay(s.date)}'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          const HrMuted('A day can be claimed as overtime or comp-off, not both.'),
          TextField(
            controller: hours,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(labelText: 'Hours worked', helperText: 'Quarter hours, for example 4.5'),
          ),
          TextField(controller: notes, maxLength: 500, decoration: const InputDecoration(labelText: 'Notes (optional)')),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Back')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Send claim')),
        ],
      ),
    );
    if (ok != true) return;
    final h = double.tryParse(hours.text.trim());
    if (h == null) {
      if (context.mounted) showAppSnack(context, 'Enter the hours you worked.', error: true);
      return;
    }
    await run(() => api.claimCompOff(workedDate: s.date, hoursWorked: h, notes: notes.text.trim().isEmpty ? null : notes.text.trim()),
        'Comp-off claim sent');
  }
}

/// Claims use quarter hours, from half an hour, rounded down, so nothing is
/// claimed that was not worked. The same rule as the web.
double _quarter(double h) => (h * 4).floor() / 4 < 0.5 ? 0.5 : (h * 4).floor() / 4;

class _TeamAway extends ConsumerWidget {
  const _TeamAway({required this.today});
  final String today;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final items = ref.watch(teamAwayProvider(today)).valueOrNull ?? const <TeamAway>[];
    if (items.isEmpty) return const SizedBox.shrink();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const HrSection('Your team, next 30 days'),
      for (final t in items)
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(t.user.name),
          subtitle: Text(leaveDates(startDate: t.startDate, endDate: t.endDate, halfDay: t.halfDay)),
          trailing: PrBadge(t.status.label, tone: statusTone(t.status)),
        ),
    ]);
  }
}

/// Apply for leave. Days are counted by the server, which leaves out weekly
/// offs and holidays; the form shows its count before sending.
class ApplyLeaveSheet extends ConsumerStatefulWidget {
  const ApplyLeaveSheet({required this.today, super.key});
  final String today;

  @override
  ConsumerState<ApplyLeaveSheet> createState() => _ApplyLeaveSheetState();
}

class _ApplyLeaveSheetState extends ConsumerState<ApplyLeaveSheet> {
  String? _start;
  String? _end;
  String? _halfDay;
  String? _type;
  final _reason = TextEditingController();
  double? _days;
  String? _previewError;
  String? _error;
  bool _sending = false;

  int get _thisYear => int.tryParse(widget.today.length >= 4 ? widget.today.substring(0, 4) : '') ?? DateTime.now().year;
  int get _year => _start == null ? _thisYear : int.parse(_start!.substring(0, 4));
  bool get _usable => _year == _thisYear || _year == _thisYear + 1;
  bool get _oneDay => _start != null && (_end == null || _end == _start);

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  Future<void> _pick(bool first) async {
    final today = DateTime.tryParse(widget.today) ?? DateTime.now();
    final initial = DateTime.tryParse((first ? _start : _end ?? _start) ?? '') ?? today;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: DateTime(today.year - 1),
      lastDate: DateTime(today.year + 1, 12, 31),
      helpText: first ? 'First day' : 'Last day',
    );
    if (picked == null) return;
    setState(() {
      if (first) {
        final yearChanged = _start != null && _start!.substring(0, 4) != isoDay(picked).substring(0, 4);
        _start = isoDay(picked);
        if (_end != null && _end!.compareTo(_start!) < 0) _end = null;
        if (yearChanged) _type = null;
      } else {
        _end = isoDay(picked);
      }
      if (!_oneDay) _halfDay = null;
    });
    await _preview();
  }

  Future<void> _preview() async {
    setState(() {
      _days = null;
      _previewError = null;
    });
    if (_start == null || !_usable) return;
    try {
      final days =
          await ref.read(hrSelfApiProvider).previewLeave(startDate: _start!, endDate: _end ?? _start!, halfDay: _oneDay ? _halfDay : null);
      if (mounted) setState(() => _days = days);
    } catch (e) {
      if (mounted) setState(() => _previewError = ApiFailure.from(e).userMessage);
    }
  }

  Future<void> _send() async {
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await ref.read(hrSelfApiProvider).applyLeave(
            leaveType: _type!,
            startDate: _start!,
            endDate: _end ?? _start!,
            halfDay: _oneDay ? _halfDay : null,
            reason: _reason.text.trim(),
          );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => _error = ApiFailure.from(e).userMessage);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final sheet = _usable ? ref.watch(myLeaveProvider(_year)) : null;
    final types = sheet?.valueOrNull?.applicable ?? const <LeaveBalance>[];
    LeaveBalance? chosen;
    for (final b in types) {
      if (b.leaveType == _type) chosen = b;
    }
    final rules = chosen == null
        ? null
        : [
            if (chosen.remaining != null) '${dayCount(chosen.remaining!)} left in $_year',
            if (chosen.minDays > 0.5) 'at least ${dayCount(chosen.minDays)}',
            if (chosen.maxDays != null) 'up to ${dayCount(chosen.maxDays!)} at a time',
            if (chosen.noticeDays > 0) 'apply ${dayCount(chosen.noticeDays.toDouble())} before',
          ].join(', ');
    final ready = _start != null && _usable && _type != null && _reason.text.trim().length >= 3 && !_sending;
    String? status;
    if (_start != null) {
      status = !_usable
          ? 'You can apply for this year or next year.'
          : _previewError ?? (_days == null ? null : 'This uses ${dayCount(_days!)}. Weekly offs and holidays are not counted.');
    }

    return UnsavedChangesGuard(
        controllers: [_reason],
        alsoDirty: () => _start != null || _type != null,
        child: Padding(
          padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('Apply for leave', style: Theme.of(context).textTheme.titleLarge),
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ],
              const SizedBox(height: 12),
              Row(children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () => _pick(true),
                    icon: const Icon(Icons.event),
                    label: Text(_start == null ? 'First day' : fmtDay(_start!)),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: _start == null ? null : () => _pick(false),
                    icon: const Icon(Icons.event),
                    label: Text(_end == null ? 'Last day' : fmtDay(_end!)),
                  ),
                ),
              ]),
              const HrMuted('Leave the last day empty for one day.'),
              if (_oneDay)
                DropdownButtonFormField<String?>(
                  initialValue: _halfDay,
                  decoration: const InputDecoration(labelText: 'Length'),
                  items: const [
                    DropdownMenuItem(value: null, child: Text('Full day')),
                    DropdownMenuItem(value: 'first_half', child: Text('First half')),
                    DropdownMenuItem(value: 'second_half', child: Text('Second half')),
                  ],
                  onChanged: (v) {
                    setState(() => _halfDay = v);
                    _preview();
                  },
                ),
              DropdownButtonFormField<String>(
                key: ValueKey('type-$_year'),
                initialValue: _type,
                decoration: InputDecoration(labelText: 'Type of leave', helperText: rules, helperMaxLines: 2),
                items: [for (final b in types) DropdownMenuItem(value: b.leaveType, child: Text(leaveLabel(b.leaveType)))],
                onChanged: (v) => setState(() => _type = v),
              ),
              if (sheet != null && sheet.hasError && !sheet.hasValue)
                Text(ApiFailure.from(sheet.error!).userMessage, style: TextStyle(color: Theme.of(context).colorScheme.error)),
              TextField(
                controller: _reason,
                maxLength: 1000,
                minLines: 1,
                maxLines: 4,
                decoration: const InputDecoration(
                  labelText: 'Reason',
                  helperText: 'Only you, your manager and company admins can read this.',
                ),
                onChanged: (_) => setState(() {}),
              ),
              if (status != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(status)),
              const SizedBox(height: 16),
              FilledButton(
                onPressed: ready ? _send : null,
                child: _sending
                    ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Text('Send request'),
              ),
            ]),
          ),
        ));
  }
}
