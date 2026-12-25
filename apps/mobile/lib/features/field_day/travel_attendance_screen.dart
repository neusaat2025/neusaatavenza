import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';
import 'package:go_router/go_router.dart';
import '../../core/api/dio_client.dart';
import '../../core/api/api_failure.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/unsaved_changes_guard.dart';
import '../../shared/format/work_type.dart';

List<Map<String, dynamic>> _attendanceReviewTimeline(
        Map<String, dynamic> row) =>
    (row['reviewTimeline'] as List? ?? const [])
        .whereType<Map>()
        .map((event) => Map<String, dynamic>.from(event))
        .toList();

String _attendanceReviewEventLabel(Map<String, dynamic> event) {
  final action = '${event['action'] ?? ''}';
  final actor = event['actorName']?.toString() ?? 'System';
  final from = event['fromReviewerName']?.toString();
  final to = event['toReviewerName']?.toString();
  if (action == 'assigned') {
    return to == null ? 'Waiting for reviewer assignment' : 'Assigned to $to';
  }
  if (action == 'reassigned') {
    if (from != null && to != null) return 'Reassigned from $from to $to';
    return to == null ? 'Review reassigned' : 'Reassigned to $to';
  }
  if (action == 'integrity_cleared') {
    return '$actor cleared the visit-integrity issue';
  }
  if (action == 'approved') return '$actor approved the evidence';
  if (action == 'returned') return '$actor returned it for correction';
  if (action == 'rejected') return '$actor rejected the evidence';
  return 'Superseded by newer evidence';
}

String _attendanceReviewEventTime(
    BuildContext context, Map<String, dynamic> event) {
  final instant = DateTime.tryParse('${event['occurredAt'] ?? ''}')?.toLocal();
  if (instant == null) return '';
  final material = MaterialLocalizations.of(context);
  return '${material.formatMediumDate(instant)} - ${material.formatTimeOfDay(TimeOfDay.fromDateTime(instant))}';
}

class TravelAttendanceScreen extends ConsumerStatefulWidget {
  const TravelAttendanceScreen({super.key, this.workdayId, this.reviewId});
  final String? workdayId;
  final String? reviewId;
  @override
  ConsumerState<TravelAttendanceScreen> createState() =>
      _TravelAttendanceState();
}

class _TravelAttendanceState extends ConsumerState<TravelAttendanceScreen> {
  late DateTimeRange _range;
  List<Map<String, dynamic>> _rows = [];
  bool _loading = true;
  String? _error;
  String? _refreshMessage;
  bool _openedDeepLink = false;
  String _scope = 'mine';
  Map<String, int> _queueCounts = const {'mine': 0, 'assigned': 0, 'team': 0};
  String _date(DateTime date) =>
      '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';
  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _range = DateTimeRange(start: DateTime(now.year, now.month), end: now);
    Future.microtask(_load);
  }

  Future<void> _load() async {
    if (!mounted) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final response = await ref
          .read(apiClientProvider)
          .get<dynamic>('/payroll-integration/workdays', queryParameters: {
        'from': _date(_range.start),
        'to': _date(_range.end),
        'scope': _scope,
      });
      final data = response.data;
      if (data is! Map || data['items'] is! List) {
        throw StateError('Invalid report');
      }
      if (mounted) {
        setState(() {
          _rows = (data['items'] as List)
              .map((i) => Map<String, dynamic>.from(i as Map))
              .toList();
          _queueCounts = Map<String, dynamic>.from(
                  data['queueCounts'] as Map? ?? const {})
              .map((key, value) => MapEntry(key, (value as num? ?? 0).toInt()));
        });
        if (!_openedDeepLink &&
            (widget.workdayId != null || widget.reviewId != null)) {
          _openedDeepLink = true;
          Map<String, dynamic>? exact;
          for (final row in _rows) {
            final review = row['attendanceReview'];
            if (row['id'] == widget.workdayId ||
                (review is Map && review['id'] == widget.reviewId)) {
              exact = row;
              break;
            }
          }
          if (exact == null && widget.workdayId != null) {
            try {
              final linked = await ref.read(apiClientProvider).get<dynamic>(
                  '/payroll-integration/workdays/${widget.workdayId}');
              if (linked.data is Map && (linked.data as Map)['item'] is Map) {
                exact = Map<String, dynamic>.from(
                    (linked.data as Map)['item'] as Map);
              }
            } catch (_) {
              // The regular list remains usable. An unavailable or no-longer
              // authorized notification target must not blank the whole page.
            }
          }
          if (exact != null) {
            final selected = exact;
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (mounted) _reviewAttendance(selected);
            });
          }
        }
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _error =
              'Could not refresh the report. Connect to the internet and retry.';
        });
      }
    } finally {
      if (mounted) {
        setState(() {
          _loading = false;
        });
      }
    }
  }

  Future<void> _pickRange() async {
    final picked = await showDateRangePicker(
        context: context,
        firstDate: DateTime(2026),
        lastDate: DateTime.now(),
        initialDateRange: _range);
    if (picked == null || !mounted) return;
    if (picked.duration.inDays > 93) {
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('Select up to 93 days.')));
      return;
    }
    setState(() {
      _range = picked;
    });
    await _load();
  }

  Future<void> _refreshEvidence() async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _refreshMessage = null;
    });
    try {
      final response = await ref
          .read(apiClientProvider)
          .post<dynamic>('/payroll-integration/workdays/refresh', data: {
        'from': _date(_range.start),
        'to': _date(_range.end),
      });
      final result = Map<String, dynamic>.from(response.data as Map);
      if (mounted) {
        setState(() {
          _refreshMessage =
              '${result['successful']} workdays checked. ${result['failed']} need retry.'
              '${result['truncated'] == true ? ' Select a smaller date range for remaining records.' : ''}';
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _refreshMessage =
              'Could not recalculate evidence. Showing previously calculated values.';
        });
      }
    }
    await _load();
  }

  Future<void> _confirmActivity(Map<String, dynamic> row) async {
    final accepted = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (_) => _ActivityConfirmationDialog(
            row: row,
            submit: (payload) async {
              await ref.read(apiClientProvider).post<dynamic>(
                  '/payroll-integration/workdays/${row['sessionId']}/confirm-activity',
                  data: payload);
            }));
    if (accepted == true && mounted) await _load();
  }

  Future<void> _reviewAttendance(Map<String, dynamic> row) async {
    final review = row['attendanceReview'] as Map? ??
        {'status': 'superseded', 'allowedActions': <String>[]};
    final changed = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (_) => _AttendanceReviewDialog(
            row: row,
            review: Map<String, dynamic>.from(review),
            reassign: review['canReassign'] == true
                ? () =>
                    _reassignAttendance(row, Map<String, dynamic>.from(review))
                : null,
            submit: (action, comment, mutationId) async {
              await ref.read(apiClientProvider).post<dynamic>(
                  '/payroll-integration/workdays/${row['id']}/review',
                  data: {
                    'action': action,
                    'comment': comment,
                    'mutationId': mutationId,
                  });
            }));
    if (changed == true && mounted) await _load();
  }

  Future<bool> _reassignAttendance(
      Map<String, dynamic> row, Map<String, dynamic> review) async {
    try {
      final response = await ref.read(apiClientProvider).get<dynamic>(
          '/payroll-integration/workdays/${row['id']}/review/reviewers');
      final reviewers = (response.data['items'] as List? ?? const [])
          .whereType<Map>()
          .toList();
      if (!mounted || reviewers.isEmpty) {
        throw StateError('No eligible replacement reviewer is available.');
      }
      String? reviewerId;
      final reason = TextEditingController();
      final form = GlobalKey<FormState>();
      final accepted = await showDialog<bool>(
          context: context,
          builder: (context) => StatefulBuilder(
              builder: (context, update) => AlertDialog(
                      title: const Text('Reassign attendance review'),
                      content: Form(
                          key: form,
                          child:
                              Column(mainAxisSize: MainAxisSize.min, children: [
                            DropdownButtonFormField<String>(
                                initialValue: reviewerId,
                                isExpanded: true,
                                decoration: const InputDecoration(
                                    labelText: 'Replacement reviewer'),
                                items: reviewers
                                    .map((item) => DropdownMenuItem(
                                        value: '${item['id']}',
                                        child: Text(
                                            '${item['name']} · ${_reason(item['designation'] ?? item['role'])}',
                                            overflow: TextOverflow.ellipsis)))
                                    .toList(),
                                onChanged: (value) =>
                                    update(() => reviewerId = value),
                                validator: (value) =>
                                    value == null ? 'Choose a reviewer' : null),
                            TextFormField(
                                controller: reason,
                                maxLength: 1000,
                                maxLines: 3,
                                decoration: const InputDecoration(
                                    labelText: 'Reason for reassignment'),
                                validator: (value) =>
                                    (value?.trim().length ?? 0) < 5
                                        ? 'Enter at least 5 characters'
                                        : null),
                          ])),
                      actions: [
                        TextButton(
                            onPressed: () => Navigator.pop(context, false),
                            child: const Text('Cancel')),
                        FilledButton(
                            onPressed: () {
                              if (form.currentState!.validate()) {
                                Navigator.pop(context, true);
                              }
                            },
                            child: const Text('Reassign')),
                      ])));
      final comment = reason.text.trim();
      reason.dispose();
      if (accepted != true || !mounted) return false;
      await ref.read(apiClientProvider).post<dynamic>(
          '/payroll-integration/workdays/${row['id']}/review/reassign',
          data: {
            'reviewerId': reviewerId,
            'reason': comment,
            'expectedUpdatedAt': review['updatedAt'],
          });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Attendance review reassigned.')));
      }
      return true;
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text(ApiFailure.from(error).userMessage)));
      }
      return false;
    }
  }

  void _back() {
    final router = GoRouter.maybeOf(context);
    if (router?.canPop() == true) {
      router!.pop();
    } else {
      router?.go('/dashboard');
    }
  }

  String _reason(dynamic value) => value
      .toString()
      .replaceAll('_', ' ')
      .split(' ')
      .map((word) =>
          word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}')
      .join(' ');

  Widget _metric(
          BuildContext context, String value, String label, IconData icon) =>
      Container(
        padding: const EdgeInsets.all(AppSpacing.md),
        decoration: BoxDecoration(
          color: Theme.of(context)
              .colorScheme
              .primaryContainer
              .withValues(alpha: .35),
          borderRadius: BorderRadius.circular(AppRadius.md),
        ),
        child: Row(children: [
          Icon(icon, size: 20, color: Theme.of(context).colorScheme.primary),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                Text(value,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.headingSm),
                Text(label,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.labelSm.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant)),
              ])),
        ]),
      );

  Widget _attendanceSummary(BuildContext context, int completed,
          int reviewRequired, double kilometres, double? hours) =>
      LayoutBuilder(builder: (context, constraints) {
        final width = (constraints.maxWidth - AppSpacing.sm) / 2;
        final items = [
          _metric(context, '$completed', 'Evidence complete',
              Icons.check_circle_outline),
          _metric(context, '$reviewRequired', 'Needs review',
              Icons.fact_check_outlined),
          _metric(context, '${kilometres.toStringAsFixed(1)} km',
              'Verified travel', Icons.route_outlined),
          _metric(
              context,
              hours == null ? 'Not finalized' : '${hours.toStringAsFixed(1)} h',
              'Checked-in time',
              Icons.schedule_outlined),
        ];
        return Wrap(
            spacing: AppSpacing.sm,
            runSpacing: AppSpacing.sm,
            children: items
                .map((item) => SizedBox(width: width, child: item))
                .toList());
      });

  Widget _dayCard(BuildContext context, Map<String, dynamic> row) {
    final review = row['attendanceReview'] as Map?;
    final reasons = row['reasons'] as List? ?? const [];
    final assignedActions = review?['allowedActions'] as List? ?? const [];
    final eligible = row['attendanceStatus'] == 'eligible';
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final owner = row['currentOwner']?.toString();
    final timeline = _attendanceReviewTimeline(row);
    final currentRevision = (row['revision'] as num? ?? 0).toInt();
    Map<String, dynamic>? previousDecision;
    for (final event in timeline.reversed) {
      if ((event['revision'] as num? ?? 0).toInt() < currentRevision &&
          const ['approved', 'returned', 'rejected', 'superseded']
              .contains(event['action'])) {
        previousDecision = event;
        break;
      }
    }
    final statusText = row['attendanceLabel']?.toString() ??
        (eligible
            ? 'Evidence complete · Awaiting HR'
            : review != null
                ? 'Review ${_reason(review['status'])} · ${owner == null ? 'Awaiting assignment' : 'With $owner'}'
                : 'Review required · Awaiting assignment');
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: PrCard(
        accentColor: eligible ? AppColors.success : AppColors.warning,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                  Text('${row['workDate']}'.split('T').first,
                      style: AppTextStyles.headingSm),
                  const SizedBox(height: 2),
                  Text('${row['repName'] ?? 'Employee'}',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                ])),
            PrBadge(workTypeDisplayLabel(row['workType']?.toString()),
                tone: PrBadgeTone.brand),
          ]),
          const SizedBox(height: AppSpacing.md),
          Row(children: [
            Expanded(
                child: _evidenceValue(
                    context,
                    Icons.route_outlined,
                    '${((row['verifiedMetres'] as num? ?? 0) / 1000).toStringAsFixed(2)} km',
                    'Verified travel')),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
                child: _evidenceValue(
                    context,
                    Icons.schedule_outlined,
                    row['durationFinalized'] == false
                        ? 'Not finalized'
                        : '${((row['actualMinutes'] as num? ?? 0) / 60).toStringAsFixed(1)} h',
                    'Checked-in time')),
          ]),
          const SizedBox(height: AppSpacing.md),
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(
                eligible
                    ? Icons.check_circle_outline
                    : Icons.pending_actions_outlined,
                size: 17,
                color: eligible ? AppColors.success : AppColors.warning),
            const SizedBox(width: 6),
            Expanded(child: Text(statusText, style: AppTextStyles.labelMd)),
          ]),
          if (row['attendancePolicyVersion'] == 1)
            const Padding(
                padding: EdgeInsets.only(top: AppSpacing.sm),
                child: Text(
                    'Attendance is evaluated automatically. No separate attendance approval is required.')),
          if ((row['technicalDiagnostics'] as List? ?? const []).isNotEmpty)
            ExpansionTile(title: const Text('Technical alerts'), children: [
              const Text('Diagnostic information; no approval is required.'),
              ...(row['technicalDiagnostics'] as List)
                  .map((code) => ListTile(title: Text(_reason(code)))),
            ]),
          if (reasons.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child: Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: reasons
                      .map((reason) =>
                          PrBadge(_reason(reason), tone: PrBadgeTone.warning))
                      .toList()),
            ),
          if (row['activityConfirmed'] == true)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child: Text(
                  eligible || row['attendancePolicyVersion'] == 1
                      ? 'Completed outcome submitted'
                      : 'Outcome submitted · Awaiting review by ${owner ?? 'the assigned manager'}',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
            ),
          if (row['attendancePolicyVersion'] == 1 && row['workType'] == 'field')
            TextButton(
                onPressed: () => context.push(row['dcrId'] == null
                    ? '/dcr'
                    : '/dcr?report=${Uri.encodeComponent(row['dcrId'].toString())}'),
                child: const Text('View daily DCR')),
          if (previousDecision != null)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child: Text(
                  'Previous revision: ${_attendanceReviewEventLabel(previousDecision)}',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
            ),
          if (row['canSubmitOutcome'] == true ||
              row['canConfirmActivity'] == true) ...[
            const SizedBox(height: AppSpacing.md),
            SizedBox(
                width: double.infinity,
                child: FilledButton.tonalIcon(
                    onPressed: () => _confirmActivity(row),
                    icon: const Icon(Icons.task_alt_outlined),
                    label: const Text('Submit completed outcome'))),
          ],
          if (review != null || timeline.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.sm),
            SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                    onPressed: () => _reviewAttendance(row),
                    icon: const Icon(Icons.fact_check_outlined),
                    label: Text(assignedActions.isNotEmpty
                        ? 'Review assigned evidence'
                        : 'View review status'))),
          ],
        ]),
      ),
    );
  }

  Widget _evidenceValue(
          BuildContext context, IconData icon, String value, String label) =>
      Row(children: [
        Icon(icon, size: 18, color: Theme.of(context).colorScheme.primary),
        const SizedBox(width: 6),
        Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(value,
              style:
                  AppTextStyles.labelMd.copyWith(fontWeight: FontWeight.w700)),
          Text(label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTextStyles.labelSm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ])),
      ]);

  @override
  Widget build(BuildContext context) {
    final completed =
        _rows.where((row) => row['attendanceStatus'] == 'eligible').length;
    final reviewRequired = _rows
        .where(
            (row) => (row['attendanceReview'] as Map?)?['status'] == 'pending')
        .length;
    final kilometres = _rows.fold<double>(
            0,
            (sum, row) =>
                sum + (row['verifiedMetres'] as num? ?? 0).toDouble()) /
        1000;
    final hours = _rows.any((row) => row['durationFinalized'] == false)
        ? null
        : _rows.fold<double>(
                0,
                (sum, row) =>
                    sum + (row['actualMinutes'] as num? ?? 0).toDouble()) /
            60;
    final canPayroll =
        ref.watch(permissionsProvider).valueOrNull?.can('payroll_status') ??
            false;
    return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _back();
        },
        child: Scaffold(
          body: RefreshIndicator(
              onRefresh: _refreshEvidence,
              child: ListView(
                  padding: const EdgeInsets.all(16),
                  physics: const AlwaysScrollableScrollPhysics(),
                  children: [
                    Row(children: [
                      Expanded(
                          child: Text(
                              '${_date(_range.start)} — ${_date(_range.end)}',
                              style: Theme.of(context).textTheme.titleMedium)),
                      IconButton(
                          tooltip: 'Choose dates',
                          onPressed: _loading ? null : _pickRange,
                          icon: const Icon(Icons.date_range_outlined)),
                      IconButton(
                          tooltip: 'Refresh evidence',
                          onPressed: _loading ? null : _refreshEvidence,
                          icon: const Icon(Icons.refresh)),
                      if (canPayroll)
                        IconButton(
                            tooltip: 'My payroll payments',
                            onPressed: () => context.push('/payroll-status'),
                            icon: const Icon(Icons.receipt_long_outlined)),
                    ]),
                    if (_refreshMessage != null) Text(_refreshMessage!),
                    const SizedBox(height: 8),
                    Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: {
                          'mine': 'My attendance',
                          'assigned': 'Needs my review',
                          'team': 'Team'
                        }
                            .entries
                            .map((entry) => ChoiceChip(
                                label: Text(
                                    '${entry.value} (${_queueCounts[entry.key] ?? 0})'),
                                selected: _scope == entry.key,
                                onSelected: (_) {
                                  setState(() => _scope = entry.key);
                                  _load();
                                }))
                            .toList()),
                    const SizedBox(height: 12),
                    _attendanceSummary(
                        context, completed, reviewRequired, kilometres, hours),
                    const SizedBox(height: AppSpacing.sm),
                    const Card(
                        child: ExpansionTile(
                            title: Text('How attendance evidence works'),
                            leading: Icon(Icons.info_outline),
                            childrenPadding: EdgeInsets.fromLTRB(16, 0, 16, 16),
                            children: [
                          Text(
                              'These are calculated evidence snapshots, not live GPS totals. Submitting a non-field outcome records only what the employee completed. Integrity or attendance exceptions remain assigned to the named reviewer. Accepted evidence counts toward the day in attendance, and HR makes the final decision.')
                        ])),
                    if (_loading) const LinearProgressIndicator(),
                    if (_error != null)
                      Padding(
                          padding: const EdgeInsets.all(16),
                          child: Text(_error!)),
                    if (!_loading && _error == null && _rows.isEmpty)
                      const Padding(
                          padding: EdgeInsets.all(16),
                          child: Text(
                              'No verified workdays in this range. Ask your administrator about enrollment. Missing records do not mean absent or zero travel.')),
                    if (!_loading && _error == null)
                      ..._rows.map((row) => _dayCard(context, row)),
                  ])),
        ));
  }
}

class _AttendanceReviewDialog extends StatefulWidget {
  const _AttendanceReviewDialog(
      {required this.row,
      required this.review,
      required this.submit,
      this.reassign});
  final Map<String, dynamic> row;
  final Map<String, dynamic> review;
  final Future<void> Function(String action, String comment, String mutationId)
      submit;
  final Future<bool> Function()? reassign;
  @override
  State<_AttendanceReviewDialog> createState() =>
      _AttendanceReviewDialogState();
}

class _AttendanceReviewDialogState extends State<_AttendanceReviewDialog> {
  final _comment = TextEditingController();
  final _mutationId = const Uuid().v4();
  bool _saving = false;
  String? _error;

  /// Back and Close ask before throwing away a typed comment; nothing closes
  /// while a decision is being sent.
  Future<void> _leave(bool didPop) async {
    if (didPop || _saving) return;
    final navigator = Navigator.of(context);
    if (_comment.text.trim().isEmpty ||
        await confirmDiscard(context,
            title: 'Discard your review comment?',
            message: 'The comment you typed has not been submitted.')) {
      navigator.pop(false);
    }
  }

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  Future<void> _submit(String action) async {
    if (_saving) return;
    if (_comment.text.trim().length < 5) {
      setState(
          () => _error = 'Enter a review comment of at least 5 characters.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.submit(action, _comment.text.trim(), _mutationId);
      if (mounted) Navigator.pop(context, true);
    } catch (error) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = ApiFailure.from(error).userMessage;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final allowed = (widget.review['allowedActions'] as List? ?? const [])
        .map((value) => value.toString())
        .toSet();
    final reasons = widget.row['reasons'] as List? ?? const [];
    final timeline = _attendanceReviewTimeline(widget.row);
    final reviewerName = widget.review['reviewerName']?.toString();
    return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) => _leave(didPop),
        child: AlertDialog(
          title: const Text('Attendance evidence review'),
          content: SingleChildScrollView(
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                Text(
                    '${widget.row['repName'] ?? 'Employee'} · ${widget.row['workDate'].toString().split('T').first}',
                    style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                Text(
                    '${((widget.row['verifiedMetres'] as num) / 1000).toStringAsFixed(2)} km verified · ${widget.row['durationFinalized'] == false ? 'Not finalized' : '${((widget.row['actualMinutes'] as num) / 60).toStringAsFixed(1)} hours'}'),
                const SizedBox(height: 12),
                for (final reason in reasons)
                  Padding(
                      padding: const EdgeInsets.only(bottom: 6),
                      child:
                          Text('• ${reason.toString().replaceAll('_', ' ')}')),
                if (widget.review['reviewerName'] != null)
                  Container(
                      width: double.infinity,
                      margin: const EdgeInsets.only(top: 8),
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                          color: Theme.of(context)
                              .colorScheme
                              .secondaryContainer
                              .withValues(alpha: .45),
                          borderRadius: BorderRadius.circular(AppRadius.md)),
                      child: Text('Current step - Awaiting $reviewerName',
                          style: AppTextStyles.labelMd)),
                const SizedBox(height: 16),
                const Text('Approval history', style: AppTextStyles.headingSm),
                const SizedBox(height: 4),
                Text(
                    'Every evidence revision, reviewer hand-off, decision and comment is retained.',
                    style: Theme.of(context).textTheme.bodySmall),
                const SizedBox(height: 10),
                if (timeline.isEmpty)
                  Text('No recorded review events yet.',
                      style: Theme.of(context).textTheme.bodySmall)
                else
                  for (final event in timeline)
                    Container(
                        width: double.infinity,
                        margin: const EdgeInsets.only(bottom: 8),
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                            border: Border.all(
                                color: Theme.of(context)
                                    .colorScheme
                                    .outlineVariant),
                            borderRadius: BorderRadius.circular(AppRadius.md)),
                        child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(_attendanceReviewEventLabel(event),
                                  style: AppTextStyles.labelMd),
                              const SizedBox(height: 2),
                              Text(
                                  'Revision ${event['revision']} - ${_attendanceReviewEventTime(context, event)}',
                                  style: Theme.of(context).textTheme.bodySmall),
                              if (event['comment'] != null &&
                                  '${event['comment']}'.trim().isNotEmpty) ...[
                                const SizedBox(height: 6),
                                Text('${event['comment']}'),
                              ],
                            ])),
                Text(
                    'This history is for attendance evidence. Account-access cases use the separate Compliance Review flow.',
                    style: Theme.of(context).textTheme.bodySmall),
                if (allowed.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  TextField(
                      controller: _comment,
                      enabled: !_saving,
                      minLines: 2,
                      maxLines: 4,
                      maxLength: 1000,
                      decoration: const InputDecoration(
                          labelText: 'Review comment *',
                          hintText:
                              'Explain the evidence checked and your decision')),
                ],
                if (_error != null)
                  Text(_error!,
                      style: TextStyle(
                          color: Theme.of(context).colorScheme.error)),
              ])),
          actions: [
            TextButton(
                onPressed: _saving ? null : () => Navigator.maybePop(context),
                child: const Text('Close')),
            if (widget.reassign != null)
              TextButton.icon(
                  onPressed: _saving
                      ? null
                      : () async {
                          final changed = await widget.reassign!();
                          if (changed && context.mounted) {
                            Navigator.pop(context, true);
                          }
                        },
                  icon: const Icon(Icons.person_add_alt_1_outlined),
                  label: const Text('Reassign')),
            if (allowed.contains('reject'))
              TextButton(
                  onPressed: _saving ? null : () => _submit('reject'),
                  child: const Text('Reject')),
            if (allowed.contains('return'))
              OutlinedButton(
                  onPressed: _saving ? null : () => _submit('return'),
                  child: const Text('Return')),
            if (allowed.contains('approve'))
              FilledButton(
                  onPressed: _saving ? null : () => _submit('approve'),
                  child: Text(_saving ? 'Saving…' : 'Approve')),
          ],
        ));
  }
}

class _ActivityConfirmationDialog extends StatefulWidget {
  const _ActivityConfirmationDialog({required this.row, required this.submit});
  final Map<String, dynamic> row;
  final Future<void> Function(Map<String, dynamic>) submit;
  @override
  State<_ActivityConfirmationDialog> createState() =>
      _ActivityConfirmationDialogState();
}

class _ActivityConfirmationDialogState
    extends State<_ActivityConfirmationDialog> {
  final _summary = TextEditingController();
  final _key = const Uuid().v4();
  bool _saving = false;
  String? _error;

  /// Back and Cancel ask before throwing away a typed summary; nothing closes
  /// while the outcome is being sent.
  Future<void> _leave(bool didPop) async {
    if (didPop || _saving) return;
    final navigator = Navigator.of(context);
    if (_summary.text.trim().isEmpty ||
        await confirmDiscard(context,
            title: 'Discard your activity summary?',
            message: 'The summary you typed has not been submitted.')) {
      navigator.pop(false);
    }
  }
  @override
  void dispose() {
    _summary.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_saving) return;
    if (_summary.text.trim().length < 5) {
      setState(() =>
          _error = 'Briefly describe the activity (at least 5 characters).');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.submit({
        'clientMutationId': _key,
        'approvedRevisionId': widget.row['approvedRevisionId'],
        'segmentHash': widget.row['segmentHash'],
        'confirmed': true,
        'summary': _summary.text.trim(),
      });
      if (mounted) Navigator.pop(context, true);
    } catch (error) {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = ApiFailure.from(error).userMessage;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) => _leave(didPop),
      child: AlertDialog(
        title: const Text('Submit completed outcome'),
        content: SingleChildScrollView(
            child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
              Text(
                  '${workTypeDisplayLabel(widget.row['workType']?.toString())} · ${widget.row['workDate']}'
                      .split('T')
                      .first),
              const SizedBox(height: 12),
              const Text(
                  'Describe what you completed for this approved non-field day. This records your work outcome only; it does not approve attendance, integrity exceptions, or payroll.'),
              const SizedBox(height: 12),
              TextField(
                  controller: _summary,
                  enabled: !_saving,
                  minLines: 2,
                  maxLines: 4,
                  maxLength: 1000,
                  decoration:
                      const InputDecoration(labelText: 'Activity summary')),
              if (_error != null)
                Text(_error!,
                    style:
                        TextStyle(color: Theme.of(context).colorScheme.error)),
            ])),
        actions: [
          TextButton(
              onPressed: _saving ? null : () => Navigator.maybePop(context),
              child: const Text('Cancel')),
          FilledButton(
              onPressed: _saving ? null : _submit,
              child: Text(_saving ? 'Submitting…' : 'Submit outcome')),
        ],
      ));
}
