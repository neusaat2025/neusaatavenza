import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/dio_client.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../auth/auth_notifier.dart';

class PayrollStatusScreen extends ConsumerStatefulWidget {
  const PayrollStatusScreen({super.key, this.requestId});
  final String? requestId;
  @override
  ConsumerState<PayrollStatusScreen> createState() => _PayrollStatusState();
}

class _PayrollStatusState extends ConsumerState<PayrollStatusScreen> {
  List<Map<String, dynamic>> _periods = [];
  String? _selectedPeriod, _error, _owner;
  bool _loading = true;
  bool _loadScheduled = false;
  int _sequence = 0;

  String? get _identity {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    return user == null ? null : '${user.tenantId}:${user.id}';
  }

  bool get _allowed =>
      ref
          .read(permissionsProvider)
          .valueOrNull
          ?.can('payroll_status', AccessLevel.read) ??
      false;

  @override
  void initState() {
    super.initState();
    Future.microtask(_load);
  }

  Future<void> _load() async {
    if (!mounted) return;
    if (!_allowed || _identity == null) {
      if (_loading) setState(() => _loading = false);
      return;
    }
    final owner = _identity, sequence = ++_sequence;
    setState(() {
      _owner = owner;
      _loading = true;
      _error = null;
    });
    try {
      final response = await ref
          .read(apiClientProvider)
          .get<dynamic>('/payroll-integration/payments/summary');
      if (!mounted || sequence != _sequence || owner != _identity) return;
      final periods = (response.data['periods'] as List? ?? const [])
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
      String? selected = _selectedPeriod;
      if (widget.requestId != null) {
        for (final period in periods) {
          final contributions = period['contributions'] as List? ?? const [];
          if (contributions
              .whereType<Map>()
              .any((item) => item['id'] == widget.requestId)) {
            selected = period['period']?.toString();
            break;
          }
        }
      }
      setState(() {
        _periods = periods;
        _selectedPeriod = selected;
      });
    } catch (error) {
      if (mounted && sequence == _sequence) {
        setState(() => _error =
            'Could not load payroll statements. ${ApiFailure.from(error).userMessage}');
      }
    } finally {
      if (mounted && sequence == _sequence) setState(() => _loading = false);
    }
  }

  void _back() {
    if (_selectedPeriod != null) {
      setState(() => _selectedPeriod = null);
    } else {
      final router = GoRouter.maybeOf(context);
      if (router?.canPop() == true) {
        router!.pop();
      } else {
        router?.go('/dashboard');
      }
    }
  }

  String _money(dynamic value) {
    if (value == null) return 'Awaiting HRMS';
    final number = value is num ? value.toDouble() : double.tryParse('$value');
    return number == null ? 'Awaiting HRMS' : '₹${number.toStringAsFixed(2)}';
  }

  double _number(dynamic value) =>
      value is num ? value.toDouble() : double.tryParse('$value') ?? 0;

  String _label(dynamic value) => (value?.toString() ?? '')
      .replaceAll('_', ' ')
      .split(' ')
      .map((word) =>
          word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}')
      .join(' ');

  String _month(String period) {
    const months = [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December'
    ];
    final parts = period.split('-');
    final index = int.tryParse(parts.length > 1 ? parts[1] : '') ?? 0;
    return index >= 1 && index <= 12
        ? '${months[index - 1]} ${parts.first}'
        : period;
  }

  Color _statusColor(BuildContext context, String status) => switch (status) {
        'paid' => Colors.green.shade700,
        'needs_attention' => Theme.of(context).colorScheme.error,
        'partially_paid' => Colors.orange.shade800,
        'included' => Theme.of(context).colorScheme.primary,
        _ => Theme.of(context).colorScheme.secondary,
      };

  PrBadgeTone _statusTone(String status) => switch (status) {
        'paid' => PrBadgeTone.success,
        'needs_attention' => PrBadgeTone.danger,
        'partially_paid' => PrBadgeTone.warning,
        'included' => PrBadgeTone.info,
        _ => PrBadgeTone.neutral,
      };

  Future<void> _correct(Map<String, dynamic> contribution) async {
    try {
      final detail = await ref.read(apiClientProvider).get<dynamic>(
          '/payroll-integration/payments/${Uri.encodeComponent('${contribution['id']}')}');
      final correction = detail.data['correction'] as Map?;
      final item = detail.data['item'] as Map?;
      if (correction == null || item == null || !mounted) {
        throw StateError(
            'This contribution is no longer eligible for correction.');
      }
      var amountValue = '${correction['amount']}';
      var reasonValue = '';
      final form = GlobalKey<FormState>();
      final accepted = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
                title: const Text('Request expense correction'),
                content: Form(
                    key: form,
                    child: SingleChildScrollView(
                        child:
                            Column(mainAxisSize: MainAxisSize.min, children: [
                      const Text(
                          'This creates a new manager approval. It does not alter a payment already completed by HRMS.'),
                      TextFormField(
                          initialValue: amountValue,
                          keyboardType: const TextInputType.numberWithOptions(
                              decimal: true),
                          decoration: const InputDecoration(
                              labelText: 'Corrected amount (₹)'),
                          onChanged: (value) => amountValue = value,
                          validator: (value) {
                            final number = double.tryParse(value ?? '');
                            return number == null ||
                                    number <= 0 ||
                                    number > 100000
                                ? 'Enter a valid amount'
                                : null;
                          }),
                      TextFormField(
                          maxLength: 1000,
                          maxLines: 3,
                          decoration:
                              const InputDecoration(labelText: 'Reason'),
                          onChanged: (value) => reasonValue = value,
                          validator: (value) => (value?.trim().length ?? 0) < 10
                              ? 'Enter at least 10 characters'
                              : null),
                    ]))),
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
                      child: const Text('Submit for approval'))
                ],
              ));
      final value = double.tryParse(amountValue);
      final comment = reasonValue.trim();
      if (accepted != true || !mounted) return;
      await ref.read(apiClientProvider).post<dynamic>(
          '/expenses/${Uri.encodeComponent('${item['sourceId']}')}/correction',
          data: {
            'expectedRevision': correction['expectedRevision'],
            'amount': value,
            'reason': comment
          });
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
            content: Text('Correction sent to your reporting manager.')));
      }
      await _load();
    } catch (error) {
      if (mounted) setState(() => _error = ApiFailure.from(error).userMessage);
    }
  }

  Widget _amountCard(
          BuildContext context, String label, String value, IconData icon) =>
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
                    style: AppTextStyles.labelMd
                        .copyWith(fontWeight: FontWeight.w700)),
                Text(label,
                    style: AppTextStyles.labelSm.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant)),
              ])),
        ]),
      );

  Widget _amountSummary(BuildContext context, Map<String, dynamic> selected) =>
      LayoutBuilder(builder: (context, constraints) {
        final width = (constraints.maxWidth - AppSpacing.sm) / 2;
        final cards = [
          _amountCard(context, 'Eligible', _money(selected['eligibleAmount']),
              Icons.verified_outlined),
          _amountCard(context, 'Included', _money(selected['includedAmount']),
              Icons.event_available_outlined),
          _amountCard(context, 'Paid', _money(selected['paidAmount']),
              Icons.payments_outlined),
          _amountCard(
              context,
              'Outstanding',
              _money(selected['outstandingAmount']),
              Icons.pending_actions_outlined),
        ];
        return Wrap(
            spacing: AppSpacing.sm,
            runSpacing: AppSpacing.sm,
            children: cards
                .map((card) => SizedBox(width: width, child: card))
                .toList());
      });

  Widget _periodCard(BuildContext context, Map<String, dynamic> period) {
    final status = '${period['status'] ?? 'eligible'}';
    final pending = (period['amountPendingCount'] as num? ?? 0).toInt();
    final issues = (period['issueCount'] as num? ?? 0).toInt();
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: PrCard(
        accentColor: _statusColor(context, status),
        onTap: () => setState(() => _selectedPeriod = '${period['period']}'),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
                child: Text(_month('${period['period']}'),
                    style: AppTextStyles.headingSm)),
            PrBadge(_label(status), tone: _statusTone(status)),
            Icon(Icons.chevron_right, size: 20, color: muted),
          ]),
          const SizedBox(height: AppSpacing.md),
          _moneyLine(context, 'Eligible', _money(period['eligibleAmount'])),
          _moneyLine(context, 'Paid', _money(period['paidAmount']),
              strong: true),
          _moneyLine(
              context, 'Outstanding', _money(period['outstandingAmount']),
              warning: _number(period['outstandingAmount']) > 0),
          if (pending > 0)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child:
                  Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Icon(Icons.schedule_outlined,
                    size: 16, color: AppColors.warning),
                const SizedBox(width: 6),
                Expanded(
                    child: Text(
                        '$pending travel contribution${pending == 1 ? '' : 's'} awaiting HRMS amount calculation.',
                        style: AppTextStyles.labelSm.copyWith(color: muted))),
              ]),
            ),
          if (issues > 0)
            Padding(
              padding: const EdgeInsets.only(top: AppSpacing.sm),
              child:
                  Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Icon(Icons.error_outline,
                    size: 16, color: AppColors.danger),
                const SizedBox(width: 6),
                Expanded(
                    child: Text(
                        '$issues contribution${issues == 1 ? '' : 's'} need attention.',
                        style: AppTextStyles.labelSm
                            .copyWith(color: AppColors.danger))),
              ]),
            ),
        ]),
      ),
    );
  }

  Widget _moneyLine(BuildContext context, String label, String value,
          {bool strong = false, bool warning = false}) =>
      Padding(
        padding: const EdgeInsets.only(bottom: 5),
        child: Row(children: [
          Expanded(
              child: Text(label,
                  style: AppTextStyles.labelSm.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant))),
          Text(value,
              style: AppTextStyles.labelMd.copyWith(
                  fontWeight: strong ? FontWeight.w700 : FontWeight.w600,
                  color: warning ? AppColors.warning : null)),
        ]),
      );

  Widget _contributionCard(BuildContext context, Map<String, dynamic> item) {
    final travel = item['kind'] == 'travel_mileage';
    final state = '${item['state'] ?? 'eligible'}';
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: PrCard(
        accentColor: _statusColor(context, state),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: Theme.of(context)
                      .colorScheme
                      .primaryContainer
                      .withValues(alpha: .4),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Icon(
                    travel ? Icons.route_outlined : Icons.receipt_long_outlined,
                    size: 20,
                    color: Theme.of(context).colorScheme.primary),
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                  child: Text(_label(item['label']),
                      style: AppTextStyles.headingSm)),
              PrBadge(_label(state), tone: _statusTone(state)),
            ]),
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text('${item['sourceDate'] ?? ''}',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
            ),
            const SizedBox(height: AppSpacing.md),
            if (item['totalAmount'] != null)
              _moneyLine(
                  context, 'Eligible amount', _money(item['totalAmount']),
                  strong: true)
            else
              Text(
                  travel
                      ? 'Amount awaiting HRMS · ${_number(item['distanceKm']).toStringAsFixed(2)} km · ${_number(item['actualHours']).toStringAsFixed(1)} h'
                      : 'Amount awaiting HRMS',
                  style: AppTextStyles.labelMd),
            if (_number(item['paidAmount']) > 0)
              _moneyLine(
                  context,
                  'Paid${item['paidAt'] == null ? '' : ' · ${item['paidAt']}'}',
                  _money(item['paidAmount']),
                  strong: true),
            if (item['paymentReference'] != null)
              Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text('Reference: ${item['paymentReference']}',
                      style: AppTextStyles.labelSm
                          .copyWith(color: muted, fontFamily: 'monospace'))),
            if (item['issueMessage'] != null)
              Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.sm),
                  child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(Icons.error_outline,
                            size: 16, color: AppColors.danger),
                        const SizedBox(width: 6),
                        Expanded(
                            child: Text('${item['issueMessage']}',
                                style: AppTextStyles.labelSm
                                    .copyWith(color: AppColors.danger))),
                      ])),
            if (item['canCorrect'] == true) ...[
              const SizedBox(height: AppSpacing.sm),
              SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                      onPressed: _loading ? null : () => _correct(item),
                      icon: const Icon(Icons.edit_outlined),
                      label: const Text('Request amount correction'))),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(authNotifierProvider);
    ref.watch(permissionsProvider);
    if (_allowed &&
        _identity != null &&
        _owner != _identity &&
        !_loading &&
        !_loadScheduled) {
      _loadScheduled = true;
      Future.microtask(() async {
        await _load();
        _loadScheduled = false;
      });
    }
    ref.listen(authNotifierProvider, (_, __) {
      if (_owner != null && _owner != _identity) {
        _sequence++;
        _periods = [];
        _selectedPeriod = null;
        _owner = null;
        if (_allowed) Future.microtask(_load);
      }
    });
    final selected =
        _periods.where((item) => item['period'] == _selectedPeriod).firstOrNull;
    final selectedContributions =
        (selected?['contributions'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => Map<String, dynamic>.from(item))
            .toList();
    final travelContributions = selectedContributions
        .where((item) => item['kind'] == 'travel_mileage')
        .toList();
    final expenseContributions = selectedContributions
        .where((item) => item['kind'] == 'expense')
        .toList();
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _back();
      },
      child: Scaffold(
          body: !_allowed
              ? const Center(
                  child: Text('My Payroll Payments access is required.'))
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(
                      padding: const EdgeInsets.all(16),
                      physics: const AlwaysScrollableScrollPhysics(),
                      children: [
                        Row(children: [
                          if (selected != null)
                            IconButton(
                                tooltip: 'Back to months',
                                onPressed: _back,
                                icon: const Icon(Icons.arrow_back)),
                          Expanded(
                              child: Text(
                                  selected == null
                                      ? 'Monthly payment statements'
                                      : _month('${selected['period']}'),
                                  style:
                                      Theme.of(context).textTheme.titleLarge)),
                          IconButton(
                              tooltip: 'Refresh',
                              onPressed: _loading ? null : _load,
                              icon: const Icon(Icons.refresh)),
                        ]),
              Container(
                padding: const EdgeInsets.all(AppSpacing.md),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.primaryContainer.withValues(alpha: .35),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(Icons.info_outline, size: 19,
                      color: Theme.of(context).colorScheme.primary),
                  const SizedBox(width: AppSpacing.sm),
                  const Expanded(child: Text(
                    'HRMS confirms these amounts. Included means scheduled in payroll; only Paid confirms settlement.',
                  )),
                ]),
              ),
              const SizedBox(height: AppSpacing.md),
                        if (_loading) const LinearProgressIndicator(),
                        if (_error != null)
                          Card(
                              color:
                                  Theme.of(context).colorScheme.errorContainer,
                              child: ListTile(
                                  leading: const Icon(Icons.error_outline),
                                  title: Text(_error!),
                                  trailing: IconButton(
                                      onPressed: _load,
                                      icon: const Icon(Icons.refresh)))),
                        if (!_loading && _error == null && _periods.isEmpty)
                          const Card(
                              child: Padding(
                                  padding: EdgeInsets.all(24),
                                  child: Text(
                                      'No payroll contributions are available yet. Approved travel and expenses will appear here after HRMS receives them.'))),
                        if (selected == null)
                          ..._periods
                              .map((period) => _periodCard(context, period))
                        else ...[
                          _amountSummary(context, selected),
                          const SizedBox(height: 8),
                          if (travelContributions.isNotEmpty) ...[
                            Text('Travel & mileage',
                                style: Theme.of(context).textTheme.titleMedium),
                            ...travelContributions.map(
                                (item) => _contributionCard(context, item)),
                          ],
                          if (expenseContributions.isNotEmpty) ...[
                            Text('Expenses',
                                style: Theme.of(context).textTheme.titleMedium),
                            ...expenseContributions.map(
                                (item) => _contributionCard(context, item)),
                          ],
                        ],
                      ]))),
    );
  }
}
