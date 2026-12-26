import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';
import '../../core/api/dio_client.dart';
import '../../core/api/travel_claims_api.dart';
import '../../core/rbac/permissions.dart';
import '../auth/auth_notifier.dart';
import 'expense_claim_sheet.dart';
import 'route_days_list.dart';

typedef ClaimMap = Map<String, dynamic>;
List<ClaimMap> _rows(dynamic value) => (value as List? ?? [])
    .map((v) => Map<String, dynamic>.from(v as Map))
    .toList();
String _label(dynamic value) => '${value ?? ''}'.replaceAll('_', ' ');

class TravelClaimsScreen extends ConsumerStatefulWidget {
  const TravelClaimsScreen(
      {super.key, this.claimId, this.embedded = false, this.newClaim = false});
  final String? claimId;
  final bool embedded, newClaim;
  @override
  ConsumerState<TravelClaimsScreen> createState() => _TravelClaimsScreenState();
}

class _TravelClaimsScreenState extends ConsumerState<TravelClaimsScreen> {
  List<ClaimMap> _claims = [], _periods = [], _days = [], _routeDays = [];
  ClaimMap? _claim, _pricing;

  /// How an approved built-in claim is paid (payslip month, date, or held).
  Map? get _payment {
    final claim = _claim;
    final payment = claim == null ? null : claim['payment'];
    return payment is Map ? payment : null;
  }

  /// Claims paid by Avenza's own payroll, not sent to an external HRMS.
  bool get _builtin => _claim != null
      ? _claim!.containsKey('connectionId') && _claim!['connectionId'] == null
      : _periods.any((p) => '${p['id']}'.startsWith('builtin-'));
  String? _claimId, _selectedPeriod;
  ClaimMap _draft = {'note': '', 'adjustments': [], 'expenses': []};
  bool _busy = false, _team = false, _dirty = false, _enabled = false;
  bool _showUpcoming = false;
  int _page = 1, _total = 0;
  String? _error;
  String? _periodMessage;
  final _comment = TextEditingController();
  final _draftForm = GlobalKey<FormState>();

  // Display filtering only. HRMS remains authoritative for submission dates.
  bool _upcoming(ClaimMap period) =>
      (period['start'] as String).compareTo(
          DateTime.now().toIso8601String().substring(0, 10)) > 0;
  @override
  void initState() {
    super.initState();
    _claimId = widget.claimId;
    Future.microtask(_load);
  }

  @override
  void didUpdateWidget(covariant TravelClaimsScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.claimId != widget.claimId) {
      _claimId = widget.claimId;
      Future.microtask(_load);
    }
  }

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  bool get _managerReviewer => const ['manager','admin','super_admin'].contains(ref.read(authNotifierProvider).valueOrNull?.user?.role);
  bool get _reviewer => _managerReviewer || (ref
          .read(permissionsProvider)
          .valueOrNull
          ?.can('travel_claim_approvals', AccessLevel.full) ??
      false);
  bool get _canDecideCurrent {
    if (!_reviewer) return false;
    final id = ref.read(authNotifierProvider).valueOrNull?.user?.id;
    if (_claim?['state'] == 'additional_review') return _claim?['additionalApproverId'] == id;
    if (_claim?['state'] == 'final_review') {
      final reviewer = _claim!['finalApproverId'] == _claim!['employeeId']
          ? _claim!['alternateId'] : _claim!['finalApproverId'];
      return reviewer == id;
    }
    return _claim?['managerId'] == id || (ref.read(permissionsProvider).valueOrNull?.can('travel_claim_approvals', AccessLevel.full)??false);
  }
  bool get _owner =>
      _claim?['employeeId'] ==
      ref.read(authNotifierProvider).valueOrNull?.user?.id;
  bool get _editable =>
      _owner &&
      ['draft', 'returned', 'rejected', 'withdrawn'].contains(_claim?['state']);
  bool get _pending =>
      ['manager_review', 'additional_review', 'final_review'].contains(_claim?['state']);
  bool get _byRoute => _draft['method'] == 'route';
  Future<void> _fetchRouteDays() async {
    if (_claim!['state'] == 'approved') {
      final revisions = _rows(_claim!['revisions']);
      _routeDays = revisions.isEmpty
          ? [] : _rows(revisions.first['snapshot']?['routeDays']);
      return;
    }
    final result = await ref
        .read(apiClientProvider)
        .get('/travel-claims/$_claimId/route-days');
    if (mounted) _routeDays = _rows(result.data['routeDays']);
  }

  void _chooseMethod(String method) {
    _draft['method'] = method;
    _changed();
    if (_byRoute) _run(_fetchRouteDays);
  }

  Widget _methodChoice(bool enabled) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('How should this claim be paid?',
              style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          SegmentedButton<String>(
            segments: [
              const ButtonSegment(value: 'km', label: Text('Travelled km')),
              ButtonSegment(
                  value: 'route',
                  label: const Text('Route fare'),
                  enabled: enabled),
            ],
            selected: {_byRoute ? 'route' : 'km'},
            onSelectionChanged: !_editable || _busy
                ? null
                : (value) => _chooseMethod(value.first),
          ),
          const SizedBox(height: 8),
          Text(_byRoute
              ? 'A fixed amount for the Route you worked each day. Days without a fare are paid by kilometres. This applies to the whole claim.'
              : 'Verified kilometres for each day at your kilometre rate. This applies to the whole claim.'),
          if (_editable && _byRoute && !enabled)
            Text('Route fares are switched off. Choose travelled km to submit this claim.',
                style: TextStyle(color: Theme.of(context).colorScheme.error)),
          const SizedBox(height: 16),
        ],
      );

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } catch (e) {
      if (mounted) setState(() => _error = travelClaimError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _load() => _run(_fetch);
  Future<void> _fetch() async {
    final api = ref.read(apiClientProvider);
    _enabled = await ref.read(travelClaimsAvailableProvider.future);
    if (!mounted) return;
    if (!_enabled) return;
    final access = await ref.read(permissionsProvider.future);
    if (!mounted) return;
    if (!access.can('expenses') && _managerReviewer) _team = true;
    if (_claimId != null) {
      final permissions = await ref.read(permissionsProvider.future);
      if (!mounted) return;
      final reviewAccess = permissions.can('travel_claim_approvals') || _managerReviewer;
      final result = await api
          .get('/travel-claims/$_claimId${reviewAccess ? '/review' : ''}');
      if (!mounted) return;
      _claim = Map<String, dynamic>.from(
          reviewAccess ? result.data : result.data['claim']);
      _draft = jsonDecode(jsonEncode(_claim!['draft'])) as ClaimMap;
      _days =
          reviewAccess ? _rows(_claim!['days']) : _rows(result.data['days']);
      _dirty = false;
      _pricing = null;
      _routeDays = [];
      if (_byRoute) await _fetchRouteDays();
    } else {
      if (widget.newClaim) {
        final periods = await api.get('/travel-claims/periods');
        if (mounted) {
          _periods = _rows(periods.data['periods']);
          _periodMessage = periods.data['diagnostic']?['message'] as String?;
        }
        return;
      }
      final result = await api.get(
          _team ? '/travel-claims/team' : '/travel-claims',
          queryParameters: {'page': _page});
      if (!mounted) return;
      _claims = _rows(result.data['claims']);
      _total = (result.data['total'] as num?)?.toInt() ?? _claims.length;
      if (!_team) {
        final periods = await api.get('/travel-claims/periods');
        if (!mounted) return;
        _periods = _rows(periods.data['periods']);
        _periodMessage = periods.data['diagnostic']?['message'] as String?;
      }
    }
  }

  Future<void> _openClaim({String? id}) async {
    await showExpenseClaimSheet<void>(
        context: context,
        builder: (_) => TravelClaimsScreen(claimId: id, newClaim: id == null));
    if (mounted) await _load();
  }

  Future<void> _createDraft() => _run(() async {
        if (_selectedPeriod == null) return;
        final result = await ref
            .read(apiClientProvider)
            .post('/travel-claims', data: {'periodId': _selectedPeriod});
        _claimId = result.data['id'] as String;
        await _fetch();
      });

  void _changed() => setState(() {
        _dirty = true;
        _pricing = null;
      });
  Future<void> _save() async {
    if (!(_draftForm.currentState?.validate() ?? false)) return;
    await _run(() async {
        await ref
            .read(apiClientProvider)
            .put('/travel-claims/$_claimId', data: {
          'expectedVersion': _claim!['version'],
          'mutationId': const Uuid().v4(),
          'draft': _draft
        });
        await _fetch();
      });
  }
  Future<void> _quote() => _run(() async {
        final result = await ref
            .read(apiClientProvider)
            .post('/travel-claims/$_claimId/quote');
        if (!mounted) return;
        _pricing = Map<String, dynamic>.from(result.data);
        _days = _rows(result.data['days']);
        if (_byRoute) _routeDays = _rows(result.data['routeDays']);
      });
  Future<void> _decide(String action) => _run(() async {
        await ref
            .read(apiClientProvider)
            .post('/travel-claims/$_claimId/decision', data: {
          'expectedVersion': _claim!['version'],
          'mutationId': const Uuid().v4(),
          'action': action,
          'comment': _comment.text,
          if (_pricing != null) 'quoteHash': _pricing!['quote']['quoteHash'],
        });
        _comment.clear();
        await _fetch();
      });
  Future<void> _correct() => _run(() async {
        await ref
            .read(apiClientProvider)
            .post('/travel-claims/$_claimId/correction', data: {
          'expectedVersion': _claim!['version'],
          'mutationId': const Uuid().v4(),
          'reason': _comment.text,
        });
        _comment.clear();
        await _fetch();
      });
  Future<bool> _discard() async {
    if (!_dirty) return true;
    return await showDialog<bool>(
            context: context,
            builder: (context) => AlertDialog(
                    title: const Text('Discard unsaved changes?'),
                    actions: [
                      TextButton(
                          onPressed: () => Navigator.pop(context, false),
                          child: const Text('Keep editing')),
                      TextButton(
                          onPressed: () => Navigator.pop(context, true),
                          child: const Text('Discard'))
                    ])) ??
        false;
  }

  Widget _kilometreEditor(ClaimMap line) {
    return Card(
      key: ValueKey(line['id']),
      margin: const EdgeInsets.only(top: 12, bottom: 12),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Travel date *'),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              icon: const Icon(Icons.calendar_today_outlined),
              label: Text('${line['date']}'),
              onPressed: !_editable || _busy ? null : () async {
                final period = _claim!['periodSnapshot'];
                final date = await showDatePicker(
                  context: context,
                  initialDate: DateTime.parse(line['date']),
                  firstDate: DateTime.parse(period['start']),
                  lastDate: DateTime.parse(period['end']),
                );
                if (date != null && mounted) {
                  line['date'] = date.toIso8601String().substring(0, 10);
                  _changed();
                }
              },
            ),
            const SizedBox(height: 20),
            const Text('Additional kilometres *'),
            const SizedBox(height: 8),
            TextFormField(
              initialValue: (line['metres'] as num) > 0
                  ? ((line['metres'] as num) / 1000).toString() : '',
              enabled: _editable && !_busy,
              decoration: const InputDecoration(
                hintText: 'Enter additional distance',
                suffixText: 'km',
                contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 20),
                errorMaxLines: 3,
              ),
              keyboardType: const TextInputType.numberWithOptions(decimal: true),
              autovalidateMode: AutovalidateMode.onUserInteraction,
              validator: (value) {
                final km = double.tryParse(value?.trim() ?? '');
                if (km == null || !km.isFinite || km < 0.001 || km > 2000) {
                  return 'Enter a distance from 0.001 to 2,000 km.';
                }
                return null;
              },
              onChanged: (value) {
                final km = double.tryParse(value.trim());
                line['metres'] = km != null && km.isFinite && km >= 0.001 && km <= 2000
                    ? (km * 1000).round() : 0;
                _changed();
              },
            ),
            const SizedBox(height: 24),
            const Text('Explanation *'),
            const SizedBox(height: 8),
            TextFormField(
              initialValue: line['reason'] as String,
              enabled: _editable && !_busy,
              maxLength: 2000,
              minLines: 4,
              maxLines: 8,
              decoration: const InputDecoration(
                hintText: 'Explain why these kilometres need to be added',
                helperText: 'Required: at least 10 characters.',
                helperMaxLines: 2,
                errorMaxLines: 3,
                contentPadding: EdgeInsets.all(16),
              ),
              autovalidateMode: AutovalidateMode.onUserInteraction,
              validator: (value) => (value?.trim().length ?? 0) < 10
                  ? 'Enter an explanation of at least 10 characters.' : null,
              onChanged: (value) {
                line['reason'] = value;
                _changed();
              },
            ),
            if (_editable) ...[
              const SizedBox(height: 8),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton.icon(
                  icon: const Icon(Icons.delete_outline),
                  label: const Text('Remove kilometres'),
                  onPressed: _busy ? null : () {
                    (_draft['adjustments'] as List).removeWhere((v) => v['id'] == line['id']);
                    _changed();
                  },
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final routeFares = _editable && ref.watch(routeFaresEnabledProvider).valueOrNull == true;
    final quote = _pricing?['quote'] as Map?;
    final blockers = _rows(quote?['blockers']);
    final ready = quote?['submissionEnabled'] == true &&
        _pricing?['version'] == _claim?['version'] &&
        blockers
            .where((b) =>
                _editable ||
                !['submission_not_open', 'submission_deadline_expired']
                    .contains(b['code']))
            .isEmpty;
    final permissions = ref.watch(permissionsProvider).valueOrNull;
    return PopScope(
        canPop: widget.embedded || (!_dirty && !_busy),
        onPopInvokedWithResult: (didPop, result) async {
          if (!didPop && !_busy && await _discard() && context.mounted) {
            setState(() => _dirty = false);
            if (context.mounted) Navigator.of(context).pop();
          }
        },
        child: Scaffold(
          appBar: widget.embedded
              ? null
              : AppBar(
                  title: Text(widget.newClaim && _claimId == null
                      ? 'New travel claim'
                      : 'Travel claim'),
                  leading: CloseButton(
                      onPressed: () => Navigator.of(context).maybePop()),
                  actions: [
                      IconButton(
                          tooltip: 'Refresh',
                          onPressed: _busy
                              ? null
                              : () async {
                                  if (await _discard()) _load();
                                },
                          icon: const Icon(Icons.refresh))
                    ]),
          floatingActionButton:
              _enabled && !widget.newClaim && _claimId == null && !_team && (permissions?.can('expenses',AccessLevel.write)??false)
                  ? FloatingActionButton.extended(
                      onPressed: _busy ? null : () => _openClaim(),
                      icon: const Icon(Icons.add),
                      label: const Text('New claim'))
                  : null,
          body: RefreshIndicator(
              onRefresh: () async {
                if (await _discard()) {
                  ref.invalidate(travelClaimsAvailableProvider);
                  await _load();
                }
              },
              child: Form(
                key: _draftForm,
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 100),
                  children: [
                    if (_busy) const LinearProgressIndicator(),
                    if (_error != null)
                      Padding(
                          padding: const EdgeInsets.symmetric(vertical: 12),
                          child: Text(_error!,
                              style: TextStyle(
                                  color: Theme.of(context).colorScheme.error))),
                    if (!_busy && !_enabled && _error == null)
                      const Text(
                          'Travel claims are not enabled for this organization.'),
                    if (_enabled && widget.newClaim && _claimId == null) ...[
                      Text('Choose your travel period',
                          style: Theme.of(context).textTheme.titleLarge),
                      const SizedBox(height: 8),
                      const Text(
                          'Choose a current or past payroll period to review daily kilometres.'),
                      const SizedBox(height: 16),
                      if (_periods.any(_upcoming))
                        SwitchListTile.adaptive(
                            contentPadding: EdgeInsets.zero,
                            title: const Text('Show upcoming periods'),
                            subtitle: const Text('Optional early drafts; submission opens on the HRMS date.'),
                            value: _showUpcoming,
                            onChanged: _busy ? null : (value) => setState(() {
                              _showUpcoming = value;
                              if (!value && _periods.any((p) =>
                                  p['id'] == _selectedPeriod && _upcoming(p))) {
                                _selectedPeriod = null;
                              }
                            })),
                      DropdownButtonFormField<String>(
                          key: ValueKey('periods:$_showUpcoming'),
                          initialValue: _selectedPeriod,
                          isExpanded: true,
                          decoration: InputDecoration(
                              labelText: _builtin ? 'Payroll period *' : 'HRMS payroll period *'),
                          items: _periods
                              .where((p) => _showUpcoming || !_upcoming(p))
                              .map((p) => DropdownMenuItem<String>(
                                  value: p['id'] as String,
                                  child: Text("${p['start']} to ${p['end']}${_upcoming(p) ? ' (Upcoming)' : ''}",
                                      overflow: TextOverflow.ellipsis)))
                              .toList(),
                          onChanged: _busy
                              ? null
                              : (value) =>
                                  setState(() => _selectedPeriod = value)),
                      if (_periods.isEmpty && !_busy)
                        Padding(
                            padding: const EdgeInsets.symmetric(vertical: 16),
                            child: Text(
                                _periodMessage ?? 'Payroll periods are being prepared. Contact your administrator if this continues.')),
                      if (!_busy && !_showUpcoming && _periods.isNotEmpty && _periods.every(_upcoming))
                        const Padding(
                            padding: EdgeInsets.symmetric(vertical: 12),
                            child: Text('Only upcoming periods are available. Turn on Show upcoming periods to prepare an early draft.')),
                      for (final period in _periods.where((p) => p['id'] == _selectedPeriod))
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: Text('Travel: ${period['start']} to ${period['end']}\n'
                              'Submissions open: ${period['opensOn']}\n'
                              'Deadline: ${period['closesOn'] ?? 'No expiry'}\n'
                              '${period['submissionEnabled'] == false ? 'Submissions are currently disabled. ' : ''}You can save a draft anytime.'),
                        ),
                      const SizedBox(height: 24),
                      FilledButton.icon(
                          onPressed: _selectedPeriod == null || _busy
                              ? null
                              : _createDraft,
                          icon: const Icon(Icons.edit_note),
                          label: const Text('Open or create draft')),
                    ],
                    if (_enabled && !widget.newClaim && _claimId == null) ...[
                      if (!_builtin) const Padding(
                        padding: EdgeInsets.symmetric(vertical: 12),
                        child: Text(
                            'HRMS determines whether approval sends a shadow preview or schedules payroll. Payroll inclusion is separate from payment.'),
                      ),
                      if (_managerReviewer || (permissions?.can('travel_claim_approvals') ?? false))
                        SwitchListTile(
                            title: const Text('Team and approvals'),
                            value: _team,
                            onChanged: _busy
                                ? null
                                : (value) {
                                    setState(() {
                                      _team = value;
                                      _page = 1;
                                    });
                                    _load();
                                  }),
                      const SizedBox(height: 12),
                      ..._claims.map((c) => Card(
                          child: ListTile(
                              title: Text(
                                  '${c['periodSnapshot']['start']} – ${c['periodSnapshot']['end']}'),
                              subtitle: Text(
                                  '${c['employee']?['name'] ?? 'My travel'} · ${_label(c['state'])}'),
                              trailing: const Icon(Icons.chevron_right),
                              onTap: () => _openClaim(id: c['id'] as String)))),
                      if (_claims.isEmpty && !_busy)
                        const Text('No travel claims yet.'),
                      if (_team)
                        Row(children: [
                          TextButton(
                              onPressed: _page <= 1 || _busy
                                  ? null
                                  : () {
                                      _page--;
                                      _load();
                                    },
                              child: const Text('Previous')),
                          TextButton(
                              onPressed: _page * 50 >= _total || _busy
                                  ? null
                                  : () {
                                      _page++;
                                      _load();
                                    },
                              child: const Text('Next'))
                        ]),
                    ],
                    if (_claim != null) ...[
                      Text(
                          '${_claim!['periodSnapshot']['start']} – ${_claim!['periodSnapshot']['end']}',
                          style: Theme.of(context).textTheme.titleLarge),
                      Text(
                          '${_label(_claim!['state'])} · revision ${_claim!['revision']}'),
                      const SizedBox(height: 12),
                      TextFormField(
                          key: ValueKey(
                              'note:${_claim!['id']}:${_claim!['version']}'),
                          initialValue: _draft['note'] as String,
                          enabled: _editable && !_busy,
                          maxLength: 2000,
                          minLines: 2,
                          maxLines: 5,
                          decoration:
                              const InputDecoration(labelText: 'Claim notes (optional)'),
                          onChanged: (v) {
                            _draft['note'] = v;
                            _changed();
                          }),
                      if (routeFares || _byRoute) _methodChoice(routeFares),
                      Text('Additional kilometres',
                          style: Theme.of(context).textTheme.titleMedium),
                      const SizedBox(height: 8),
                      const Text('Optional. Add only kilometres missing from the recorded travel. Fields marked * are required when adding an entry.'),
                      if (_byRoute)
                        const Text('Kilometres cannot be added on a day paid by route fare.'),
                      ...(_draft['adjustments'] as List)
                          .map((l) => _kilometreEditor(l as ClaimMap)),
                      if (_editable)
                        TextButton.icon(
                            onPressed: _busy
                                ? null
                                : () {
                                    (_draft['adjustments'] as List).add({
                                      'id': const Uuid().v4(),
                                      'date': _claim!['periodSnapshot']
                                          ['start'],
                                      'metres': 0,
                                      'reason': '',
                                      'attachmentId': null
                                    });
                                    _changed();
                                  },
                            icon: const Icon(Icons.add),
                            label:
                                const Text('Add kilometres with explanation')),
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: 12),
                        child: Text('For bills and other expenses, use the Regular expenses tab.'),
                      ),
                      if (_rows(_draft['expenses']).isNotEmpty)
                        ExpansionTile(
                          title: const Text('Previously saved expense items'),
                          subtitle: const Text('Retained in this existing claim.'),
                          children: _rows(_draft['expenses']).map((line) => ListTile(
                            title: Text('${_label(line['category'])} - INR ${line['amount']}'),
                            subtitle: Text('${line['date']}\n${line['comment']}'),
                          )).toList(),
                        ),
                      if (_byRoute && _routeDays.isNotEmpty) ...[
                        RouteDaysList(days: _routeDays, lines: _rows(quote?['lines'])),
                        const SizedBox(height: 12),
                      ],
                      if (_editable)
                        FilledButton(
                            onPressed: !_dirty || _busy ? null : _save,
                            child: const Text('Save draft')),
                      OutlinedButton(
                          onPressed: _dirty || _busy ? null : _quote,
                          child: Text(_builtin ? 'Review travel and rates' : 'Review travel and HRMS rates')),
                      if (_dirty)
                        const Text(
                            'Save your changes before requesting rates.'),
                      if (_pricing?['approvalRoute'] is List) ...[
                        Text('Approval route', style: Theme.of(context).textTheme.titleMedium),
                        ..._rows(_pricing!['approvalRoute']).map((step) => Text('${_label(step['stage'])}: ${step['name']}')),
                        Text(_builtin ? 'Paid through payroll after final approval.' : 'Sent to HRMS after final approval.'),
                      ],
                      if (quote != null) ...[
                        if (!_builtin) Text(quote['mode'] == 'live'
                            ? 'Live quotation: approval schedules an eligible payroll cycle.'
                            : 'Shadow quotation: approval sends a preview without scheduling payment.'),
                        Text('${_builtin ? 'Claim total' : 'HRMS quotation'}: INR ${quote['totalAmount']}',
                            style: Theme.of(context).textTheme.titleMedium),
                        ...blockers.map((b) => Text(_label(b['code']))),
                        if (quote['submissionEnabled'] != true)
                          const Text(
                              'HRMS claim submission is not available yet. Your draft remains saved.'),
                        ..._rows(quote['lines']).map((l) => ListTile(
                            contentPadding: EdgeInsets.zero,
                            title: Text('${l['date']} · ${l['componentName']}'),
                            subtitle: l['ratePerKm'] == null
                                ? (l['id'] == 'route:${l['date']}' ? const Text('Route fare') : null)
                                : Text('INR ${l['ratePerKm']} / km'),
                            trailing: Text('INR ${l['amount']}'))),
                      ],
                      if (_days.isNotEmpty)
                        Text('Daily travel evidence',
                            style: Theme.of(context).textTheme.titleMedium),
                      ..._days.map((d) => ExpansionTile(
                          title: Text(
                              '${d['date']} · ${d['verifiedMetres'] == null ? 'No workday evidence' : '${((d['verifiedMetres'] as num) / 1000).toStringAsFixed(2)} km'}'),
                          subtitle: Text(_label(d['status'])),
                          children: _rows(d['workdays'])
                              .map((w) => ListTile(
                                  title:
                                      Text('Workday revision ${w['revision']}'),
                                  subtitle: Text(
                                      '${w['sessionId']}\n${(w['reasons'] as List).map(_label).join(', ')}')))
                              .toList())),
                      if (_editable ||
                          _pending ||
                          (_owner && _claim!['state'] == 'approved'))
                        TextField(
                            controller: _comment,
                            maxLength: 2000,
                            minLines: 2,
                            maxLines: 4,
                            decoration: InputDecoration(
                                labelText: _owner && _claim!['state'] == 'approved'
                                    ? 'Correction reason *' : 'Decision comment',
                                helperText: _owner && _claim!['state'] == 'approved'
                                    ? 'Required: at least 10 characters.'
                                    : 'Required for return or rejection (at least 5 characters); otherwise optional.',
                                helperMaxLines: 3),
                            onChanged: (_) => setState(() {})),
                      if (_owner && _claim!['state'] == 'approved')
                        OutlinedButton(
                            onPressed: _comment.text.trim().length < 10 || _busy
                                ? null
                                : _correct,
                            child: const Text(
                                'Start correction; keep approved history')),
                      if (_editable)
                        FilledButton(
                            onPressed: !ready || _dirty || _busy
                                ? null
                                : () => _decide('submit'),
                            child: const Text('Submit for approval')),
                      if (_owner && _pending)
                        OutlinedButton(
                            onPressed: _busy ? null : () => _decide('withdraw'),
                            child: const Text('Withdraw for revision')),
                      if (!_owner && _pending && _canDecideCurrent) ...[
                        FilledButton(
                            onPressed: !ready || _busy
                                ? null
                                : () => _decide('approve'),
                            child: const Text('Approve current stage')),
                        OutlinedButton(
                            onPressed: _comment.text.trim().length < 5 || _busy
                                ? null
                                : () => _decide('return'),
                            child: const Text('Request more information')),
                        TextButton(
                            onPressed: _comment.text.trim().length < 5 || _busy
                                ? null
                                : () => _decide('reject'),
                            child: const Text('Reject')),
                      ],
                      const SizedBox(height: 16),
                      if (_payment != null) ...[
                        Text('Payment', style: Theme.of(context).textTheme.titleMedium),
                        Text('${_payment!['label'] ?? ''}'),
                        const SizedBox(height: 16),
                      ],
                      if (_rows(_claim!['deliveries']).isNotEmpty)
                        Text('HRMS delivery',
                            style: Theme.of(context).textTheme.titleMedium),
                      ..._rows(_claim!['deliveries']).map((delivery) => Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                    'Revision ${delivery['revision']}: ${delivery['lastErrorCode'] == 'shadow_mode' ? 'Received in HRMS preview; no payment scheduled' : _label(delivery['financialState']?['state'] ?? delivery['lastErrorCode'] ?? delivery['status'])}'),
                                ..._rows(delivery['financialState']?['entries'])
                                    .map((entry) => Text(
                                        '${entry['year']}-${entry['month']}: INR ${entry['amount']} · ${entry['status']}${entry['status'] == 'paid' ? '' : ' (not yet paid)'}')),
                              ])),
                      Text('Claim history',
                          style: Theme.of(context).textTheme.titleMedium),
                      ..._rows(_claim!['events']).map((e) => ListTile(
                          contentPadding: EdgeInsets.zero,
                          title: Text(_label(e['action'])),
                          subtitle: Text(
                              '${e['createdAt']}\n${e['detail']?['comment'] ?? ''}'))),
                    ],
                  ]))),
        ));
  }
}
