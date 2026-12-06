import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/dio_client.dart';
import '../../core/db/app_database.dart';
import '../../core/db/offline_queue.dart';
import '../../core/db/sync_notifier.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/pr_app_bar.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/territory_picker.dart';
import 'client_approval_sheet.dart';

/// Client change requests, from both sides.
///
/// The same screen serves the rep who filed a proposal and the manager who has
/// to decide it, which is why the queue selector is the first control and names
/// whose work each view holds: "My submissions" and "Awaiting my approval" are
/// the same records seen from opposite ends.
class ClientApprovalsScreen extends ConsumerStatefulWidget {
  const ClientApprovalsScreen({this.requestId, this.initialView, this.initialStatus, super.key});
  final String? requestId;
  final String? initialView;
  final String? initialStatus;

  @override
  ConsumerState<ClientApprovalsScreen> createState() => _ClientApprovalsState();
}

class _ClientApprovalsState extends ConsumerState<ClientApprovalsScreen> {
  String _view = 'mine';
  String _type = '';
  String _status = '';
  String? _territory;
  String? _selected;
  String? _error;
  int _page = 1;
  int _total = 0;
  int _pending = 0;
  int _resolution = 0;
  bool _busy = false;
  List<Map<String, dynamic>> _items = [];
  List<Map<String, dynamic>> _receipts = [];
  List<QueuedOp> _queued = [];
  Map<String, dynamic>? _detail;

  static const _labels = {
    'mine': 'My submissions',
    'assigned': 'Awaiting my approval',
    'history': 'History',
    'resolution': 'Admin resolution',
    'pending': 'Awaiting approval',
    'returned': 'Returned for changes',
    'approved': 'Approved',
    'rejected': 'Rejected',
    'withdrawn': 'Withdrawn',
    'approve': 'Approve',
    'reject': 'Reject',
    'return': 'Return for changes',
    'withdraw': 'Withdraw',
    'resubmit': 'Resubmit',
    'escalate': 'Escalate one level',
    'assign': 'Assign reviewer',
    'copy': 'Copy as new submission',
  };

  String _label(String value) =>
      _labels[value] ??
      value
          .replaceAllMapped(RegExp(r'([a-z])([A-Z])'), (m) => '${m[1]} ${m[2]}')
          .replaceFirstMapped(RegExp('^.'), (m) => m[0]!.toUpperCase());

  @override
  void initState() {
    super.initState();
    if (const {'mine','assigned','history','resolution'}.contains(widget.initialView)) _view = widget.initialView!;
    _status = widget.initialStatus ?? '';
    _selected = widget.requestId;
    _load(openSheet: _selected != null);
  }

  @override
  void didUpdateWidget(covariant ClientApprovalsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.requestId != oldWidget.requestId) {
      _selected = widget.requestId;
      _load(openSheet: _selected != null);
    }
  }

  Future<void> _load({bool openSheet = false}) async {
    if (!mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final q = await ref.read(offlineQueueProvider.future);
      final queued = (await q.peek(includeFailed: true, limit: 1000))
          .where((op) =>
              RegExp(r'^/(doctors|chemists|stockists|farms)(/|$)').hasMatch(op.endpoint))
          .toList();
      final db = await ref.read(appDatabaseProvider.future);
      final rows = await db.db
          .query('client_submission_receipts', orderBy: 'created_at DESC', limit: 100);
      if (mounted) {
        setState(() {
          _queued = queued;
          _receipts = rows
              .map((r) =>
                  Map<String, dynamic>.from(jsonDecode(r['payload'] as String) as Map))
              .toList();
        });
      }

      final dio = ref.read(apiClientProvider);
      final response = await dio.get<dynamic>('/client-change-requests', queryParameters: {
        'view': _view,
        'page': _page,
        if (_type.isNotEmpty) 'type': _type,
        if (_status.isNotEmpty) 'status': _status,
        if (_territory != null) 'territoryId': _territory,
      });
      final data = Map<String, dynamic>.from(response.data as Map);

      Map<String, dynamic>? detail;
      if (_selected != null) {
        final res = await dio
            .get<dynamic>('/client-change-requests/${Uri.encodeComponent(_selected!)}');
        detail = Map<String, dynamic>.from(res.data as Map);
      }

      if (!mounted) return;
      setState(() {
        _items = (data['items'] as List)
            .map((r) => Map<String, dynamic>.from(r as Map))
            .toList();
        _total = data['total'] as int;
        _pending = data['pendingCount'] as int;
        _resolution = data['resolutionCount'] as int;
        _detail = detail;
      });
      if (openSheet && detail != null) _openSheet();
    } catch (error) {
      if (mounted) {
        setState(() {
          _error = ApiFailure.from(error).userMessage;
          _detail = null;
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Fetch one request and open it for review.
  Future<void> _open(String id) async {
    setState(() {
      _selected = id;
      _error = null;
    });
    await showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _ClientApprovalLoader(
        requestId: id,
        onLoaded: (detail) {
          if (mounted) setState(() => _detail = detail);
        },
        onAct: _act,
      ),
    );
  }

  void _openSheet() {
    final detail = _detail;
    if (detail == null || !mounted) return;
    ClientApprovalSheet.show(context, request: detail, onAct: _act);
  }

  /// Send one decision.
  ///
  /// The review sheet awaits this and shows its own progress, so a failure has
  /// to surface here rather than be swallowed — otherwise the sheet clears its
  /// spinner with nothing to show for it.
  Future<void> _act(
    String action,
    Map<String, dynamic> draft,
    String comment,
    String? approverId,
  ) async {
    // No confirmation dialog here. `ClientDecisionSheet` is the confirmation:
    // it names the consequence before the button is pressed and takes the
    // reason in the same step, so asking again would be a second prompt for a
    // decision already made.
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final response = await ref.read(apiClientProvider).post<dynamic>(
        '/client-change-requests/${Uri.encodeComponent(_selected!)}/$action',
        data: {
          'revision': _detail!['revision'],
          'comment': comment,
          'proposed': draft,
          if (approverId != null) 'approverId': approverId,
        },
      );
      if (response.data is Map && response.data['requestId'] != null) {
        _selected = response.data['requestId'].toString();
      }
      await ref.read(syncNotifierProvider.notifier).sync();
      await _load();
      if (mounted) showAppSnack(context, '${_label(action)} recorded.');
    } catch (error) {
      if (mounted) {
        final message = ApiFailure.from(error).userMessage;
        setState(() => _error = message);
        showAppSnack(context, message, error: true);
      }
      // Rethrown so the sheet knows the decision did not land and stays open
      // with its buttons live. Swallowing it here would close the sheet on a
      // failure and look like success.
      rethrow;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  PrBadgeTone _tone(String status) => switch (status) {
        'approved' => PrBadgeTone.success,
        'rejected' => PrBadgeTone.danger,
        'returned' => PrBadgeTone.warning,
        'withdrawn' => PrBadgeTone.neutral,
        _ => PrBadgeTone.info,
      };

  IconData _icon(String clientType) => switch (clientType) {
        'doctor' => Icons.medical_services_outlined,
        'chemist' => Icons.local_pharmacy_outlined,
        'stockist' => Icons.store_outlined,
        'farm' => Icons.agriculture_outlined,
        _ => Icons.badge_outlined,
      };

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);

    return Scaffold(
      appBar: PrAppBar(
        title: 'Client approvals',
        subtitle: _view == 'assigned' && _pending > 0
            ? '$_pending waiting on you'
            : 'Proposals stay private until approved',
        actions: [
          IconButton(
            onPressed: _busy ? null : () => _load(),
            icon: const Icon(Icons.refresh),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(
              AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.xxxl),
          children: [
            // Whose queue this is, first: the same records read differently
            // depending on which end of them you stand at.
            SizedBox(
              height: 40,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: [
                  for (final v in ['mine', 'assigned', 'history', 'resolution'])
                    Padding(
                      padding: const EdgeInsets.only(right: AppSpacing.sm),
                      child: ChoiceChip(
                        label: Text(_label(v) +
                            (v == 'assigned' && _pending > 0
                                ? ' ($_pending)'
                                : v == 'resolution' && _resolution > 0
                                    ? ' ($_resolution)'
                                    : '')),
                        selected: _view == v,
                        onSelected: _busy
                            ? null
                            : (_) {
                                setState(() {
                                  _view = v;
                                  _page = 1;
                                });
                                _load();
                              },
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: _type,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Type', isDense: true),
                    items: [
                      for (final v in ['', 'doctor', 'chemist', 'stockist', 'farm'])
                        DropdownMenuItem(
                          value: v,
                          child: Text(v.isEmpty ? 'All types' : _label(v)),
                        ),
                    ],
                    onChanged: (v) {
                      setState(() {
                        _type = v!;
                        _page = 1;
                      });
                      _load();
                    },
                  ),
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: DropdownButtonFormField<String>(
                    initialValue: _status,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Status', isDense: true),
                    items: [
                      for (final v in [
                        '',
                        'pending',
                        'approved',
                        'returned',
                        'rejected',
                        'withdrawn',
                      ])
                        DropdownMenuItem(
                          value: v,
                          child: Text(v.isEmpty ? 'All statuses' : _label(v),
                              overflow: TextOverflow.ellipsis),
                        ),
                    ],
                    onChanged: (v) {
                      setState(() {
                        _status = v!;
                        _page = 1;
                      });
                      _load();
                    },
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.md),
            TerritoryPicker(
              value: _territory,
              onChanged: (v) {
                setState(() {
                  _territory = v;
                  _page = 1;
                });
                _load();
              },
            ),
            if (_territory != null)
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: () {
                    setState(() => _territory = null);
                    _load();
                  },
                  child: const Text('Clear Headquarter filter'),
                ),
              ),
            if (_busy)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: AppSpacing.sm),
                child: LinearProgressIndicator(),
              ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.md),
                child: Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
              ),

            // Work this device has accepted but not yet sent. Only ever on the
            // rep's own queue, because it is only ever their own.
            if (_view == 'mine')
              for (final op in _queued) _pendingSyncTile(theme, op),
            if (_view == 'mine' && _error != null)
              for (final receipt in _receipts)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.receipt_long_outlined),
                  title: Text(receipt['reference'].toString()),
                  subtitle: const Text(
                      'Accepted for approval. Connect to refresh the current status.'),
                  onTap: () => _open(receipt['requestId'].toString()),
                ),

            for (final row in _items) _requestCard(theme, row),

            if (!_busy && _items.isEmpty && _error == null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.xxl),
                child: Column(
                  children: [
                    Icon(Icons.fact_check_outlined,
                        size: 44, color: theme.colorScheme.onSurfaceVariant),
                    const SizedBox(height: AppSpacing.md),
                    Text(
                      switch (_view) {
                        'assigned' => 'Nothing waiting on you',
                        'mine' => 'You have not submitted any changes',
                        _ => 'Nothing in this view',
                      },
                      style: AppTextStyles.headingSm,
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      switch (_view) {
                        'assigned' =>
                          'New clients and edits your team submits appear here for review.',
                        'mine' =>
                          'Add or edit a doctor, chemist, stockist or farm and it waits here until it is approved.',
                        _ => 'Try a different queue, or clear the filters.',
                      },
                      style: AppTextStyles.bodySm
                          .copyWith(color: theme.colorScheme.onSurfaceVariant),
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              ),

            if (_total > 30)
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.md),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    TextButton(
                      onPressed: _page > 1 && !_busy
                          ? () {
                              setState(() => _page--);
                              _load();
                            }
                          : null,
                      child: const Text('Previous'),
                    ),
                    Text('Page $_page · $_total requests', style: AppTextStyles.bodySm),
                    TextButton(
                      onPressed: _page * 30 < _total && !_busy
                          ? () {
                              setState(() => _page++);
                              _load();
                            }
                          : null,
                      child: const Text('Next'),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _pendingSyncTile(ThemeData theme, QueuedOp op) => Card(
        margin: const EdgeInsets.only(bottom: AppSpacing.sm),
        child: ListTile(
          leading: const Icon(Icons.cloud_upload_outlined),
          title: Text(op.payload['name']?.toString() ?? 'Client change'),
          subtitle: Text(
            op.status == 'pending' || op.status == 'retrying'
                ? 'Waiting to sync'
                : op.lastError ?? op.status,
            style: AppTextStyles.bodySm
                .copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
        ),
      );

  /// One request in the queue.
  ///
  /// Leads with the client's name, because that is what somebody scans for; the
  /// reference is for quoting afterwards and sits underneath. Only the other
  /// party is named — on your own queue you know you are the submitter, and on
  /// the approval queue you know you are the reviewer.
  Widget _requestCard(ThemeData theme, Map<String, dynamic> row) {
    final proposed = Map<String, dynamic>.from(row['proposed'] as Map? ?? {});
    final status = row['status'].toString();
    final submitted = DateTime.tryParse(row['submittedAt']?.toString() ?? '');
    final workflow = row['workflow'] is Map ? Map<String, dynamic>.from(row['workflow'] as Map) : const <String, dynamic>{};
    final holder = workflow['holder'] is Map ? Map<String, dynamic>.from(workflow['holder'] as Map)['name']?.toString() : null;
    final counterparty = _view == 'mine'
        ? (holder ?? row['approverName']?.toString() ?? 'Completed')
        : row['submitterName']?.toString() ?? '';

    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: InkWell(
        onTap: _busy ? null : () => _open(row['id'].toString()),
        borderRadius: BorderRadius.circular(AppRadius.lg),
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.md),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(_icon(row['clientType'].toString()),
                  color: theme.colorScheme.onSurfaceVariant),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      proposed['name']?.toString() ?? row['clientType'].toString(),
                      style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${row['operation'] == 'create' ? 'New' : 'Edit'} · '
                      '${_label(row['clientType'].toString())}'
                      '${proposed['territory'] == null ? '' : ' · ${proposed['territory']}'}',
                      style: AppTextStyles.bodySm
                          .copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      [
                        if (counterparty.isNotEmpty)
                          _view == 'mine' ? 'With $counterparty' : 'From $counterparty',
                        if (submitted != null)
                          DateFormat.yMMMd().format(submitted.toLocal()),
                      ].join(' · '),
                      style: AppTextStyles.bodySm
                          .copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              PrBadge(_label(status), tone: _tone(status)),
            ],
          ),
        ),
      ),
    );
  }
}

class _ClientApprovalLoader extends ConsumerStatefulWidget {
  const _ClientApprovalLoader({required this.requestId, required this.onLoaded, required this.onAct});
  final String requestId;
  final ValueChanged<Map<String, dynamic>> onLoaded;
  final Future<void> Function(String, Map<String, dynamic>, String, String?) onAct;

  @override
  ConsumerState<_ClientApprovalLoader> createState() => _ClientApprovalLoaderState();
}

class _ClientApprovalLoaderState extends ConsumerState<_ClientApprovalLoader> {
  late Future<Map<String, dynamic>> _future = _load();

  Future<Map<String, dynamic>> _load() async {
    final response = await ref.read(apiClientProvider).get<dynamic>(
        '/client-change-requests/${Uri.encodeComponent(widget.requestId)}');
    final detail = Map<String, dynamic>.from(response.data as Map);
    widget.onLoaded(detail);
    return detail;
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Map<String, dynamic>>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.hasData) {
            return ClientApprovalSheet(request: snapshot.data!, onAct: widget.onAct);
          }
          final theme = Theme.of(context);
          return Material(
            color: theme.colorScheme.surface,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
            child: SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(AppSpacing.xl),
                child: snapshot.hasError
                    ? Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.error_outline, color: theme.colorScheme.error),
                          const SizedBox(height: AppSpacing.sm),
                          Text(ApiFailure.from(snapshot.error!).userMessage, textAlign: TextAlign.center),
                          const SizedBox(height: AppSpacing.md),
                          Row(children: [
                            Expanded(child: OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Close'))),
                            const SizedBox(width: AppSpacing.sm),
                            Expanded(child: FilledButton(onPressed: () => setState(() => _future = _load()), child: const Text('Retry'))),
                          ]),
                        ],
                      )
                    : const Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [CircularProgressIndicator(), SizedBox(height: AppSpacing.md), Text('Loading approval…')],
                      ),
              ),
            ),
          );
        },
      );
}
