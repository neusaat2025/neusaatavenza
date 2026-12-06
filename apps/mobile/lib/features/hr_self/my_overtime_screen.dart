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

/// HRMS overtime (spec 6.14): the person's claims, days they could claim, and
/// claims waiting for their decision. The same API and wording as the web
/// page `people/overtime`. The server works out the overtime hours, the
/// threshold and the rate; the phone sends only the day, and hours when
/// attendance has none.

final myOvertimeProvider = FutureProvider.autoDispose<MyOvertime>((ref) => ref.watch(hrSelfApiProvider).myOvertime());
final overtimeSuggestionsProvider =
    FutureProvider.autoDispose<List<OvertimeSuggestion>>((ref) => ref.watch(hrSelfApiProvider).overtimeSuggestions());
final overtimeApprovalsProvider =
    FutureProvider.autoDispose<List<OvertimeClaim>>((ref) => ref.watch(hrSelfApiProvider).overtimeApprovals());

class MyOvertimeScreen extends ConsumerStatefulWidget {
  const MyOvertimeScreen({super.key});

  @override
  ConsumerState<MyOvertimeScreen> createState() => _MyOvertimeScreenState();
}

class _MyOvertimeScreenState extends ConsumerState<MyOvertimeScreen> {
  Future<void> _refresh() async {
    ref.invalidate(myOvertimeProvider);
    ref.invalidate(overtimeSuggestionsProvider);
    ref.invalidate(overtimeApprovalsProvider);
    ref.invalidate(hrApprovalCountsProvider);
    try {
      await ref.read(myOvertimeProvider.future);
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final canWrite = ref.watch(permissionsProvider).valueOrNull?.can('hr_my_overtime', AccessLevel.write) ?? false;
    final mine = ref.watch(myOvertimeProvider);
    final suggestions =
        canWrite ? ref.watch(overtimeSuggestionsProvider).valueOrNull ?? const <OvertimeSuggestion>[] : const <OvertimeSuggestion>[];
    final waiting = ref.watch(overtimeApprovalsProvider).valueOrNull ?? const <OvertimeClaim>[];
    return Scaffold(
      // The shell already resizes for the keyboard.
      resizeToAvoidBottomInset: false,
      // AppShell draws the title bar for module screens.
      floatingActionButton: canWrite && mine.hasValue
          ? FloatingActionButton.extended(
              onPressed: () => _claim(null),
              icon: const Icon(Icons.add),
              label: const Text('Claim overtime'),
            )
          : null,
      body: HrAsyncBody<MyOvertime>(
        value: mine,
        onRefresh: _refresh,
        builder: (m) => [
          HrMuted('Overtime is the time you work past your shift\'s length. Without a shift, it starts after '
              '${hoursText(m.thresholdHours)} in a day. New claims are at ${_rate(m.rate)} times pay.'),
          if (waiting.isNotEmpty) ...[
            const HrSection('Waiting for your decision'),
            for (final c in waiting) _ClaimCard(c, showName: true, onReview: canWrite ? () => _decide(c) : null),
          ],
          if (suggestions.isNotEmpty) ...[
            const HrSection('You worked past your shift on these days'),
            for (final s in suggestions)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(fmtDay(s.date)),
                subtitle: Text('${hoursText(s.workedHours)} worked, ${hoursText(s.overtimeHours)} overtime'),
                trailing: TextButton(onPressed: () => _claim(s), child: const Text('Claim')),
              ),
          ],
          const HrSection('My claims'),
          if (m.claims.isEmpty) const HrMuted('You have not claimed any overtime yet.'),
          for (final c in m.claims) _ClaimCard(c, showName: false),
        ],
      ),
    );
  }

  Future<void> _claim(OvertimeSuggestion? s) async {
    final sent = await showModalBottomSheet<OvertimeClaim>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      useRootNavigator: true,
      // Drag-to-dismiss would bypass the unsaved-changes guard.
      enableDrag: false,
      builder: (_) => ClaimOvertimeSheet(suggestion: s),
    );
    if (sent != null) {
      if (mounted) showAppSnack(context, '${hoursText(sent.overtimeHours)} overtime sent to ${sent.waitingFor ?? 'HR'}');
      await _refresh();
    }
  }

  Future<void> _decide(OvertimeClaim c) async {
    final d = await askDecision(context,
        title: '${c.user.name}\'s overtime',
        message: '${fmtDay(c.workedDate)}: ${hoursText(c.overtimeHours)} overtime of ${hoursText(c.totalHours)} worked'
            '${c.hoursVerified ? '' : ' (hours entered by them, not from attendance)'}.');
    if (d == null) return;
    try {
      await ref.read(hrSelfApiProvider).decideOvertime(c, approve: d.approve, note: d.note);
      if (mounted) showAppSnack(context, d.approve ? 'Approved' : 'Rejected');
    } catch (e) {
      if (mounted) showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
    }
    await _refresh();
  }
}

String _rate(double r) => r == r.roundToDouble() ? r.toInt().toString() : r.toString();

class _ClaimCard extends StatelessWidget {
  const _ClaimCard(this.c, {required this.showName, this.onReview});
  final OvertimeClaim c;
  final bool showName;
  final VoidCallback? onReview;

  @override
  Widget build(BuildContext context) => Card(
        margin: const EdgeInsets.only(bottom: 8),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(
                child: Text(showName ? '${c.user.name}, ${fmtDay(c.workedDate)}' : fmtDay(c.workedDate),
                    style: const TextStyle(fontWeight: FontWeight.w600)),
              ),
              PrBadge(c.status.label, tone: statusTone(c.status)),
            ]),
            const SizedBox(height: 4),
            Text('${hoursText(c.overtimeHours)} overtime at ${_rate(c.rate)} times pay, of ${hoursText(c.totalHours)} worked'),
            HrMuted(c.hoursVerified ? 'Hours from attendance' : 'Hours entered by hand'),
            if (c.notes != null) HrMuted(c.notes!),
            if (c.waitingFor != null) HrMuted('Waiting for ${c.waitingFor}'),
            if (c.lastNote != null) HrMuted(c.lastNote!),
            if (onReview != null)
              Align(alignment: Alignment.centerRight, child: TextButton(onPressed: onReview, child: const Text('Review'))),
          ]),
        ),
      );
}

class ClaimOvertimeSheet extends ConsumerStatefulWidget {
  const ClaimOvertimeSheet({this.suggestion, super.key});

  /// Picked from attendance: the day and hours are already known.
  final OvertimeSuggestion? suggestion;

  @override
  ConsumerState<ClaimOvertimeSheet> createState() => _ClaimOvertimeSheetState();
}

class _ClaimOvertimeSheetState extends ConsumerState<ClaimOvertimeSheet> {
  String? _date;
  final _hours = TextEditingController();
  final _notes = TextEditingController();
  String? _error;
  bool _sending = false;

  @override
  void initState() {
    super.initState();
    _date = widget.suggestion?.date;
  }

  @override
  void dispose() {
    _hours.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final typed = _hours.text.trim();
    final hours = typed.isEmpty ? null : double.tryParse(typed);
    if (typed.isNotEmpty && hours == null) {
      setState(() => _error = 'Enter the hours as a number, for example 10.5.');
      return;
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      final claim = await ref.read(hrSelfApiProvider).claimOvertime(
            workedDate: _date!,
            totalHours: widget.suggestion == null ? hours : null,
            notes: _notes.text.trim().isEmpty ? null : _notes.text.trim(),
          );
      if (mounted) Navigator.pop(context, claim);
    } catch (e) {
      if (mounted) setState(() => _error = ApiFailure.from(e).userMessage);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.suggestion;
    return UnsavedChangesGuard(
        controllers: [_hours, _notes],
        alsoDirty: () => widget.suggestion == null && _date != null,
        child: Padding(
          padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('Claim overtime', style: Theme.of(context).textTheme.titleLarge),
              const HrMuted('A day can be claimed as overtime or comp-off, not both.'),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error)),
                ),
              const SizedBox(height: 12),
              if (s != null)
                Text('${fmtDay(s.date)}, ${hoursText(s.workedHours)} worked according to your attendance.')
              else ...[
                OutlinedButton.icon(
                  icon: const Icon(Icons.event),
                  label: Text(_date == null ? 'Date worked' : fmtDay(_date!)),
                  onPressed: () async {
                    final now = DateTime.now();
                    final picked = await showDatePicker(
                      context: context,
                      initialDate: now,
                      firstDate: DateTime(now.year - 1),
                      lastDate: now,
                      helpText: 'Date worked',
                    );
                    if (picked != null) setState(() => _date = isoDay(picked));
                  },
                ),
                TextField(
                  controller: _hours,
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  decoration: const InputDecoration(
                    labelText: 'All hours worked that day',
                    helperText: 'Used only if your attendance has no hours for that day. Your approver will see that you entered them.',
                    helperMaxLines: 3,
                  ),
                ),
              ],
              TextField(controller: _notes, maxLength: 500, decoration: const InputDecoration(labelText: 'What did you work on?')),
              const SizedBox(height: 12),
              FilledButton(
                onPressed: _date != null && !_sending ? _send : null,
                child: _sending
                    ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Text('Send claim'),
              ),
            ]),
          ),
        ));
  }
}
