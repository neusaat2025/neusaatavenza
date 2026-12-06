import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/api/expenses_api.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_kpi_card.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/skeleton.dart';
import '../auth/auth_notifier.dart';
import 'add_expense_screen.dart';
import 'expense_claim_sheet.dart';
import 'expense_detail_sheet.dart';
import 'expense_filters_sheet.dart';
import 'expense_category_label.dart';

final _inr =
    NumberFormat.currency(locale: 'en_IN', symbol: '\u20B9', decimalDigits: 0);

IconData expenseCategoryIcon(String category) =>
    switch (category.toLowerCase()) {
      'travel' => Icons.directions_car_outlined,
      'meals' => Icons.restaurant_outlined,
      'lodging' => Icons.hotel_outlined,
      'samples' => Icons.inventory_2_outlined,
      'entertainment' => Icons.celebration_outlined,
      _ => Icons.receipt_long_outlined,
    };

class ExpensesScreen extends ConsumerStatefulWidget {
  const ExpensesScreen({this.expenseId, this.initialScope, super.key});
  final String? expenseId;
  final String? initialScope;

  @override
  ConsumerState<ExpensesScreen> createState() => _ExpensesScreenState();
}

class _ExpensesScreenState extends ConsumerState<ExpensesScreen> {
  ExpenseFilters _filters = const ExpenseFilters();
  ExpenseScope _scope = ExpenseScope.mine;
  int _page = 1;

  /// Multi-select for the bulk decisions, mirroring web's row checkboxes.
  final Set<String> _selected = {};
  bool _bulkBusy = false;
  bool _openingLinkedExpense = false;

  @override
  void initState() {
    super.initState();
    _scope = ExpenseScope.values
            .where((value) => value.name == widget.initialScope)
            .firstOrNull ??
        ExpenseScope.mine;
    if (widget.expenseId != null) Future<void>.microtask(_openLinkedExpense);
  }

  @override
  void didUpdateWidget(covariant ExpensesScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.expenseId != null && widget.expenseId != oldWidget.expenseId) {
      Future<void>.microtask(_openLinkedExpense);
    }
  }

  Future<void> _openLinkedExpense() async {
    final id = widget.expenseId;
    if (id == null || id.isEmpty || _openingLinkedExpense || !mounted) return;
    _openingLinkedExpense = true;
    ref.invalidate(permissionsProvider);
    _refresh();
    try {
      final expense = await ref.read(expensesApiProvider).byId(id);
      if (!mounted) return;
      if (expense == null) {
        showAppSnack(context,
            'This expense is no longer available or you no longer have access.',
            error: true);
        return;
      }
      await _openDetail(expense);
    } on DioException catch (error) {
      if (mounted) {
        showAppSnack(
            context, _reason(error, 'Could not open this expense approval.'),
            error: true);
      }
    } finally {
      _openingLinkedExpense = false;
    }
  }

  ExpenseQuery get _query => (
        scope: _scope,
        status: _filters.status,
        mrId: _filters.mrId,
        doctorId: _filters.doctorId,
        from: _filters.from,
        to: _filters.to,
        page: _page,
      );

  bool get _canApprove {
    if (ref.watch(permissionsProvider).valueOrNull?.isWarehouse ?? false) {
      return false;
    }

    return (ref.watch(permissionsProvider).valueOrNull?.can('expenses', AccessLevel.full)??false) || const ['manager','admin','super_admin'].contains(ref.watch(authNotifierProvider).valueOrNull?.user?.role);
  }

  String? get _currentUserId =>
      ref.watch(authNotifierProvider).valueOrNull?.user?.id;

  void _refresh() {
    ref.invalidate(expensesPageProvider(_query));
    ref.invalidate(pendingExpenseCountProvider);
  }

  String _reason(Object error, String fallback) {
    if (error is DioException) {
      final data = error.response?.data;
      final message = data is Map ? data['message']?.toString() : null;
      if (message != null && message.isNotEmpty) return message;
    }
    return fallback;
  }

  Future<void> _openFilters() async {
    final result = await showAdaptiveSheet<ExpenseFilters>(
      context: context,
      builder: (_) => ExpenseFiltersSheet(
        initial: _filters,
        canFilterByRep: _canApprove && _scope == ExpenseScope.team,
      ),
    );
    if (result == null || !mounted) return;
    setState(() {
      _filters = result;
      _page = 1;
      // A filter change can drop rows out of view; carrying their ids into a
      // bulk action would decide claims the user can no longer see.
      _selected.clear();
    });
  }

  Future<void> _openDetail(Expense expense) async {
    final changed = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) => ExpenseDetailSheet(expense: expense),
    );
    if (changed == true && mounted) _refresh();
  }

  Future<void> _bulk({required bool approve}) async {
    final ids = _selected.toList();
    if (ids.isEmpty) return;

    final comment = await _askComment(
      approve
          ? 'Approve ${ids.length} claim${ids.length == 1 ? '' : 's'}'
          : 'Reject ${ids.length} claim${ids.length == 1 ? '' : 's'}',
      required: !approve,
    );
    if (comment == null || !mounted) return;

    setState(() => _bulkBusy = true);
    try {
      final api = ref.read(expensesApiProvider);
      final count = approve
          ? await api.bulkApprove(ids, comment: comment)
          : await api.bulkReject(ids, comment: comment);
      if (!mounted) return;
      setState(() => _selected.clear());
      _refresh();
      showAppSnack(context,
          '$count claim${count == 1 ? '' : 's'} ${approve ? 'reviewed' : 'rejected'}');
    } catch (e) {
      if (mounted) {
        showAppSnack(context, _reason(e, 'Could not complete that action'),
            error: true);
      }
    } finally {
      if (mounted) setState(() => _bulkBusy = false);
    }
  }

  Future<String?> _askComment(String title, {required bool required}) async {
    final controller = TextEditingController();
    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: Text(title),
          content: TextField(
            controller: controller,
            autofocus: true,
            maxLines: 2,
            decoration: InputDecoration(
              labelText: required ? 'Reason *' : 'Comment (optional)',
              hintText: 'Shown to the rep',
            ),
            onChanged: (_) => setDialogState(() {}),
          ),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(dialogContext),
                child: const Text('Cancel')),
            FilledButton(
              onPressed: required && controller.text.trim().isEmpty
                  ? null
                  : () => Navigator.pop(dialogContext, controller.text.trim()),
              child: Text(required ? 'Reject' : 'Approve'),
            ),
          ],
        ),
      ),
    );
    controller.dispose();
    return result;
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(expensesPageProvider(_query));

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: (ref.watch(permissionsProvider).valueOrNull?.can('expenses', AccessLevel.write)??false) ? FloatingActionButton.extended(
        onPressed: () async {
          await showExpenseClaimSheet<bool>(
              context: context,
              builder: (_) => const AddExpenseScreen(asSheet: true));
          if (mounted) _refresh();
        },
        icon: const Icon(Icons.add),
        label: const Text('New claim'),
      ) : null,
      body: PrRefreshIndicator(
        onRefresh: () async => _refresh(),
        child: async.when(
          loading: () => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: const [
              SkeletonCard(height: 118),
              SizedBox(height: AppSpacing.md),
              SkeletonCard(),
              SkeletonCard(),
            ],
          ),
          error: (e, _) => ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              EmptyStateView(
                icon: Icons.cloud_off_outlined,
                title: "Couldn't load claims",
                description: _reason(e, 'Pull down to try again.'),
                action: OutlinedButton(
                    onPressed: _refresh, child: const Text('Retry')),
              ),
            ],
          ),
          data: (page) => ListView(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 96),
            children: [
              _kpis(page),
              const SizedBox(height: AppSpacing.md),
              if (_canApprove) ...[
                _scopeBar(),
                const SizedBox(height: AppSpacing.md),
              ],
              _filterBar(page),
              if (ref
                      .watch(permissionsProvider)
                      .valueOrNull
                      ?.can('payroll_status') ??
                  false)
                TextButton.icon(
                    onPressed: () => context.push('/payroll-status'),
                    icon: const Icon(Icons.receipt_outlined),
                    label: const Text('My payroll payments')),
              if (_canApprove && _selected.isNotEmpty) ...[
                const SizedBox(height: AppSpacing.sm),
                _bulkBar(),
              ],
              const SizedBox(height: AppSpacing.md),
              if (page.items.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.xl),
                  child: EmptyStateView(
                    icon: Icons.receipt_long_outlined,
                    title: 'No claims',
                    description: _filters.isActive
                        ? 'No claims match your filters.'
                        : switch (_scope) {
                            ExpenseScope.mine =>
                              'Your submitted expense claims will appear here.',
                            ExpenseScope.assigned =>
                              'No expense claims are waiting for your review.',
                            ExpenseScope.team =>
                              'No team expense claims are visible for this period.',
                          },
                    action: _filters.isActive
                        ? OutlinedButton(
                            onPressed: () => setState(() {
                              _filters = const ExpenseFilters();
                              _page = 1;
                            }),
                            child: const Text('Clear filters'),
                          )
                        : null,
                  ),
                )
              else
                for (var i = 0; i < page.items.length; i++)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: _ExpenseCard(
                      expense: page.items[i],
                      // Only a pending claim can be bulk-decided — that is what
                      // the API's updateMany filters on.
                      selectable: _canApprove &&
                          _scope == ExpenseScope.assigned &&
                          page.items[i].isPending &&
                          page.items[i].currentApproverId == _currentUserId &&
                          page.items[i].repId != _currentUserId,
                      selected: _selected.contains(page.items[i].id),
                      onSelectedChanged: (on) => setState(() {
                        if (on) {
                          _selected.add(page.items[i].id);
                        } else {
                          _selected.remove(page.items[i].id);
                        }
                      }),
                      onTap: () => _openDetail(page.items[i]),
                    )
                        .animate(delay: (i.clamp(0, 12) * 30).ms)
                        .fadeIn(duration: 200.ms),
                  ),
              if (page.totalPages > 1) _pager(page),
            ],
          ),
        ),
      ),
    );
  }

  Widget _scopeBar() {
    final labels = <ExpenseScope, String>{
      ExpenseScope.mine: 'My claims',
      ExpenseScope.assigned: 'Needs my review',
      if (ref.watch(permissionsProvider).valueOrNull?.can('expenses')??false) ExpenseScope.team: 'Team claims',
    };
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          for (final entry in labels.entries) ...[
            ChoiceChip(
              label: Text(entry.value),
              selected: _scope == entry.key,
              onSelected: (_) => setState(() {
                _scope = entry.key;
                _filters = const ExpenseFilters();
                _page = 1;
                _selected.clear();
              }),
            ),
            if (entry.key != ExpenseScope.team)
              const SizedBox(width: AppSpacing.sm),
          ],
        ],
      ),
    );
  }

  /// Totals are for the loaded page — the API returns no aggregate — so the
  /// labels say so rather than implying an all-time figure.
  Widget _kpis(ExpensePage page) {
    final pending = ref.watch(pendingExpenseCountProvider).valueOrNull;
    final pageTotal = page.items.fold<double>(0, (s, e) => s + e.amount);
    final approved = page.items
        .where((e) => e.status == ExpenseStatus.approved)
        .fold<double>(0, (s, e) => s + e.amount);

    return SizedBox(
      height: 118,
      child: ListView(
        scrollDirection: Axis.horizontal,
        children: [
          PrKpiCard(
            label: 'Claims',
            value: '${page.total}',
            icon: Icons.receipt_long_outlined,
            color: AppColors.brand500,
          ),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
            label: 'Pending review',
            value: pending == null ? '\u2014' : '$pending',
            icon: Icons.schedule_outlined,
            color: (pending ?? 0) > 0 ? AppColors.warning : AppColors.success,
          ),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
            label: 'This page',
            value: _inr.format(pageTotal),
            icon: Icons.summarize_outlined,
            color: AppColors.info,
          ),
          const SizedBox(width: AppSpacing.sm),
          PrKpiCard(
            label: 'Approved here',
            value: _inr.format(approved),
            icon: Icons.check_circle_outline,
            color: AppColors.success,
          ),
        ],
      ),
    );
  }

  Widget _filterBar(ExpensePage page) {
    final scheme = Theme.of(context).colorScheme;
    return Row(
      children: [
        Expanded(
          child: OutlinedButton.icon(
            onPressed: _openFilters,
            icon: const Icon(Icons.tune, size: 18),
            label: Text(_filters.activeCount == 0
                ? 'Filters'
                : 'Filters \u00B7 ${_filters.activeCount}'),
          ),
        ),
        const SizedBox(width: AppSpacing.sm),
        if (_filters.isActive)
          TextButton.icon(
            onPressed: () => setState(() {
              _filters = const ExpenseFilters();
              _page = 1;
              _selected.clear();
            }),
            style: TextButton.styleFrom(foregroundColor: AppColors.danger),
            icon: const Icon(Icons.close, size: 15),
            label: const Text('Clear'),
          )
        else
          Text('${page.total} total',
              style: AppTextStyles.labelSm
                  .copyWith(color: scheme.onSurfaceVariant)),
      ],
    );
  }

  Widget _bulkBar() => PrCard(
        accentColor: AppColors.brand500,
        child: Row(
          children: [
            Expanded(
              child: Text('${_selected.length} selected',
                  style: AppTextStyles.bodyMd
                      .copyWith(fontWeight: FontWeight.w600)),
            ),
            TextButton(
              onPressed: _bulkBusy ? null : () => _bulk(approve: false),
              style: TextButton.styleFrom(foregroundColor: AppColors.danger),
              child: const Text('Reject'),
            ),
            const SizedBox(width: 4),
            FilledButton(
              onPressed: _bulkBusy ? null : () => _bulk(approve: true),
              child: const Text('Approve'),
            ),
          ],
        ),
      );

  Widget _pager(ExpensePage page) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.md),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          IconButton(
            tooltip: 'Previous page',
            icon: const Icon(Icons.chevron_left),
            onPressed: page.page <= 1
                ? null
                : () => setState(() {
                      _page -= 1;
                      _selected.clear();
                    }),
          ),
          Text('${page.page} / ${page.totalPages} \u00B7 ${page.total} claims',
              style: AppTextStyles.labelSm
                  .copyWith(color: scheme.onSurfaceVariant)),
          IconButton(
            tooltip: 'Next page',
            icon: const Icon(Icons.chevron_right),
            onPressed: !page.hasMore
                ? null
                : () => setState(() {
                      _page += 1;
                      _selected.clear();
                    }),
          ),
        ],
      ),
    );
  }
}

class _ExpenseCard extends StatelessWidget {
  const _ExpenseCard({
    required this.expense,
    required this.selectable,
    required this.selected,
    required this.onSelectedChanged,
    required this.onTap,
  });

  final Expense expense;
  final bool selectable;
  final bool selected;
  final ValueChanged<bool> onSelectedChanged;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return PrCard(
      accentColor: expenseStatusColor(expense.status),
      onTap: onTap,
      child: Row(
        children: [
          if (selectable)
            Checkbox(
              value: selected,
              visualDensity: VisualDensity.compact,
              onChanged: (v) => onSelectedChanged(v ?? false),
            ),
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: expenseStatusColor(expense.status).withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(AppRadius.md),
            ),
            child: Icon(expenseCategoryIcon(expense.category),
                size: 20, color: expenseStatusColor(expense.status)),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        expenseCategoryLabel(expense.category.toLowerCase()),
                        style: AppTextStyles.headingSm,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    Text(_inr.format(expense.amount),
                        style: AppTextStyles.headingSm
                            .copyWith(fontWeight: FontWeight.w800)),
                  ],
                ),
                const SizedBox(height: 2),
                Text(
                  [
                    DateFormat('d MMM yyyy').format(expense.date),
                    if ((expense.repName ?? '').isNotEmpty) expense.repName,
                    if (expense.doctorName != null) expense.doctorName,
                  ].whereType<String>().join(' \u00B7 '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.labelSm
                      .copyWith(color: scheme.onSurfaceVariant),
                ),
                const SizedBox(height: 4),
                Row(
                  children: [
                    PrBadge(expense.needsInformation ? 'More information needed' : expense.status.label,
                        tone: expenseStatusTone(expense.status)),
                    if (expense.isAllowance) ...[
                      const SizedBox(width: 5),
                      const PrBadge('Allowance', tone: PrBadgeTone.info),
                    ],
                    if (expense.hasReceipt) ...[
                      const SizedBox(width: 5),
                      Icon(Icons.attach_file,
                          size: 13, color: scheme.onSurfaceVariant),
                    ],
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
