import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import '../../core/api/order_draft_writer.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import '../../core/api/dio_client.dart';
import '../orders/order_party_picker.dart';
import '../orders/secondary_order_share.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/chemists_api.dart';
import '../../core/api/doctor_inventory_api.dart';
import '../../core/api/order_otp_api.dart';
import '../../core/api/pob_api.dart';
import '../../core/models/product_units.dart';
import '../../core/api/schemes_api.dart';
import '../../core/api/stockists_api.dart';
import '../../core/branding/tenant_branding.dart';
import '../../core/rbac/permissions.dart';
import '../orders/order_confirmation_sheet.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/pr_step_indicator.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/skeleton.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/product_multi_picker_sheet.dart';
import '../../shared/widgets/whatsapp_mark.dart';
import '../orders/order_share.dart';
import 'pob_share.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';

final _currency =
    NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final _shortDate = DateFormat('d MMM yy');

/// Secondary orders (POB) — products booked at chemists.
///
/// Rebuilt against the Primary Orders screen, which had already been through
/// this. What was here before: ten status tabs, each rendering the *same*
/// unfiltered provider and then narrowing it in Dart. The fetch was capped at
/// 50 rows with no paging, so an order past the cap was invisible in every tab
/// including "All", and nothing on the screen described more than those 50.
/// The API had supported server-side status, chemist, stockist, rep and date
/// filtering with real pagination the whole time, and a `/summary` endpoint
/// that no client had ever called.
class PobScreen extends ConsumerStatefulWidget {
  const PobScreen({super.key});

  @override
  ConsumerState<PobScreen> createState() => _PobScreenState();
}

class _PobScreenState extends ConsumerState<PobScreen> {
  PobFilters _filters = const PobFilters();
  String _query = '';

  /// The chosen chemist's name, kept here rather than looked up.
  ///
  /// Resolving it from `chemistsListProvider` meant the field showed "All
  /// chemists" whenever the filtered chemist sat past that fetch's 100-row cap
  /// — a label that contradicted the list beneath it.
  String? _chemistLabel;

  /// True while the catch-up run is gathering what still needs sending.
  bool _loadingPending = false;

  /// Pages already loaded, appended as the list is scrolled.
  ///
  /// Held here rather than in the list sliver because the scroll view lives
  /// here — and because a filter change has to clear it, which the sliver
  /// cannot see.
  final List<PobOrder> _loaded = [];
  int _loadedThrough = 0;
  bool _loadingMore = false;

  bool get _hasFilters => !_filters.isEmpty;

  /// Any filter change starts the list again. Page 3 of an old result set
  /// describes nothing in a new one.
  void _resetPaging() {
    _loaded.clear();
    _loadedThrough = 0;
  }

  List<PobOrder> _accumulate(PobPage page, int pageNumber) {
    if (pageNumber > _loadedThrough) {
      _loaded.addAll(page.items);
      _loadedThrough = pageNumber;
    } else if (pageNumber == 1) {
      _loaded
        ..clear()
        ..addAll(page.items);
      _loadedThrough = 1;
    }
    return List.unmodifiable(_loaded);
  }

  void _loadMore(PobPage page) {
    if (_loadingMore || _filters.page >= page.totalPages) return;
    _loadingMore = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      setState(() {
        _filters = _filters.copyWith(page: _filters.page + 1);
        _loadingMore = false;
      });
    });
  }

  void _apply(PobFilters next) {
    setState(() {
      _filters = next;
      _resetPaging();
    });
  }

  void _clearFilters() {
    setState(() {
      _filters = const PobFilters();
      _query = '';
      _chemistLabel = null;
      _resetPaging();
    });
  }

  /// The name a customer-facing message is signed with.
  ///
  /// The tenant's own name, not the product's: a chemist reading "Thank you,
  /// Neusaat Avenza" has no idea who wrote to them.
  String? get _companyName =>
      ref.read(tenantBrandingProvider).valueOrNull?.companyName;

  @override
  Widget build(BuildContext context) {
    final summary = ref.watch(pobSummaryProvider);
    // Watched, not merely read at share time: the provider only starts loading
    // once something subscribes, so reading it inside `_shareOrder` would
    // return null on the first share of a session and sign that one message
    // differently from every message after it.
    ref.watch(tenantBrandingProvider);

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      floatingActionButton: (ref.watch(permissionsProvider).valueOrNull ??
                  const PermissionState())
              .can('secondary_orders', AccessLevel.write)
          ? FloatingActionButton.extended(
              onPressed: () => _showCreateSheet(context),
              icon: const Icon(Icons.add),
              label: const Text('New order'),
              backgroundColor: AppColors.sales500,
              foregroundColor: Colors.white,
            )
          : null,
      body: PrRefreshIndicator(
        onRefresh: () async {
          // Back to page one first: `_accumulate` only takes a page it has not
          // seen, so refreshing while scrolled deep would refetch that page and
          // then discard it.
          setState(() {
            _filters = _filters.copyWith(page: 1);
            _resetPaging();
          });
          ref.invalidate(pobSummaryProvider);
          ref.invalidate(pobListProvider);
        },
        child: NotificationListener<ScrollNotification>(
          onNotification: (n) {
            final page = ref.read(pobListProvider(_filters)).valueOrNull;
            if (page != null &&
                n.metrics.pixels >= n.metrics.maxScrollExtent - 400) {
              _loadMore(page);
            }
            return false;
          },
          child: CustomScrollView(
            slivers: [
              SliverToBoxAdapter(
                  child: Padding(
                      padding: const EdgeInsets.all(12),
                      child: Wrap(
                          spacing: 6,
                          children: [null, 'doctor', 'chemist', 'farm']
                              .map((type) => ChoiceChip(
                                  label: Text(type ?? 'All customers'),
                                  selected: _filters.customerType == type,
                                  onSelected: (_) => _apply(_filters.copyWith(
                                      customerType: () => type,
                                      chemistId: () => null,
                                      page: 1))))
                              .toList()))),
              SliverToBoxAdapter(
                child: _PobHero(
                  summary: summary,
                  selected: _filters.status,
                  onSelected: (status) => _apply(_filters.copyWith(
                    status: () => _filters.status == status ? null : status,
                    page: 1,
                  )),
                ),
              ),
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(
                    AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
                sliver: SliverToBoxAdapter(
                  child: _PendingShareBanner(
                    filters: _filters,
                    showingPendingOnly: _filters.needsShare,
                    busy: _loadingPending,
                    onShareAll: _shareAllPending,
                    onToggleFilter: () => _apply(_filters.copyWith(
                      needsShare: !_filters.needsShare,
                      page: 1,
                    )),
                  ),
                ),
              ),
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(
                    AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                sliver: SliverToBoxAdapter(
                  child: _PobFilterBar(
                    filters: _filters,
                    query: _query,
                    hasFilters: _hasFilters,
                    onQueryChanged: (v) {
                      _query = v;
                      _apply(_filters.copyWith(
                          q: () => v.isEmpty ? null : v, page: 1));
                    },
                    chemistLabel: _chemistLabel,
                    onChemistChanged: (id, label) {
                      _chemistLabel = label;
                      _apply(_filters.copyWith(chemistId: () => id, page: 1));
                    },
                    onStockistChanged: (id) => _apply(
                        _filters.copyWith(stockistId: () => id, page: 1)),
                    onFromChanged: (d) =>
                        _apply(_filters.copyWith(from: () => d, page: 1)),
                    onToChanged: (d) =>
                        _apply(_filters.copyWith(to: () => d, page: 1)),
                    onClear: _clearFilters,
                  ),
                ),
              ),
              _PobListSliver(
                filters: _filters,
                hasFilters: _hasFilters,
                accumulate: (page) => _accumulate(page, _filters.page),
                onOpenActions: (order) => _openActions(context, ref, order),
                onShare: _shareOrder,
                onCreate: () => _showCreateSheet(context),
              ),
              const SliverPadding(
                  padding: EdgeInsets.only(bottom: AppSpacing.xxl)),
            ],
          ),
        ),
      ),
    );
  }

  void _showCreateSheet(BuildContext context) {
    showAdaptiveOrderWorkspace<bool>(
      context: context,
      guarded: true,
      builder: (_) => CreatePobSheet(onSaved: () {
        ref.invalidate(pobListProvider);
        ref.invalidate(pobSummaryProvider);
        _resetPaging();
      }),
    );
  }

  /// Share one order's status with the chemist who placed it.
  ///
  /// WhatsApp first, because that is how these conversations actually happen
  /// and it is one tap; the system sheet is offered alongside for SMS, email or
  /// anything else installed. If WhatsApp is not on the device the sheet takes
  /// over rather than leaving a dead button.
  Future<void> _shareOrder(PobOrder order) async {
    final phone = normalisePhone(order.chemistPhone);
    final message = composePobMessage(order, companyName: _companyName);

    final route = await showModalBottomSheet<ShareRoute>(
      context: context,
      useRootNavigator: true,
      showDragHandle: true,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              title: Text('Update ${order.chemistName}',
                  style: AppTextStyles.headingSm),
              subtitle: Text(
                  'Order ${pobRef(order)} · ${pobStatusLabel(order.status)}'),
            ),
            if (phone != null)
              ListTile(
                leading: const WhatsAppMark(size: 26),
                title: const Text('WhatsApp'),
                subtitle: Text(order.chemistPhone!),
                onTap: () => Navigator.pop(sheetContext, ShareRoute.whatsapp),
              ),
            ListTile(
              leading: const Icon(Icons.ios_share),
              title: const Text('Other apps'),
              subtitle: const Text('SMS, email, anything installed'),
              onTap: () => Navigator.pop(sheetContext, ShareRoute.other),
            ),
            const SizedBox(height: AppSpacing.sm),
          ],
        ),
      ),
    );

    if (route == null || route == ShareRoute.cancelled || !mounted) return;

    var opened = true;
    if (route == ShareRoute.whatsapp && phone != null) {
      opened = await shareViaWhatsApp(phone: phone, message: message);
      if (!opened && mounted) {
        // Not installed. Fall through to the sheet rather than reporting a
        // failure the rep can do nothing about.
        await shareViaSystemSheet(message, subject: 'Order ${pobRef(order)}');
      }
    } else {
      await shareViaSystemSheet(message, subject: 'Order ${pobRef(order)}');
    }

    if (!mounted) return;

    // Confirmed, never assumed. Neither route reports whether send was pressed,
    // and a ledger that records unsent messages is worse than no ledger.
    final sent = await confirmSent(context, customerName: order.chemistName);
    if (!sent || !mounted) return;

    try {
      await ref.read(pobApiProvider).markShared(order.id);
      if (!mounted) return;
      ref.invalidate(pobListProvider);
      showAppSnack(context, '${order.chemistName} marked as updated');
    } catch (e) {
      if (mounted)
        showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
    }
  }

  /// Work through every chemist owed an update, one at a time.
  ///
  /// Grouped by chemist rather than by order: a pharmacy with four open orders
  /// should get one message listing all four, not four notifications.
  ///
  /// Sequential by necessity — Android will only foreground one share at a
  /// time — so each is confirmed before moving to the next, and the rep can
  /// stop part-way with everything already sent still recorded.
  Future<void> _shareAllPending() async {
    setState(() => _loadingPending = true);
    ({List<PobOrder> orders, bool truncated}) fetched;
    try {
      fetched = await ref.read(pobApiProvider).pendingShare(_filters);
    } catch (e) {
      if (mounted) {
        setState(() => _loadingPending = false);
        showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
      }
      return;
    }
    if (!mounted) return;
    setState(() => _loadingPending = false);

    final pending =
        fetched.orders.where((o) => o.awaitingShare && o.canShare).toList();
    if (pending.isEmpty) {
      showAppSnack(context, 'Every chemist is up to date');
      return;
    }

    final byChemist = <String, List<PobOrder>>{};
    for (final o in pending) {
      byChemist.putIfAbsent(o.chemistId, () => []).add(o);
    }

    final proceed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(
            'Update ${byChemist.length} chemist${byChemist.length == 1 ? '' : 's'}?'),
        content: Text(
          'WhatsApp opens once per chemist, covering all their pending orders '
          '(${pending.length} in total). You confirm each one after sending.'
          // Said plainly rather than quietly stopping: a rep who thinks the run
          // was complete will not come back for the rest.
          '${fetched.truncated ? '\n\nMore remain beyond this batch — run it again afterwards.' : ''}',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel')),
          FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('Start')),
        ],
      ),
    );
    if (proceed != true || !mounted) return;

    final company = _companyName;
    var sentCount = 0;
    for (final entry in byChemist.entries) {
      if (!mounted) return;
      final orders = entry.value;
      final first = orders.first;
      final phone = normalisePhone(first.chemistPhone);
      if (phone == null) continue;

      final message = orders.length == 1
          ? composePobMessage(first, companyName: company)
          : composePobBulkMessage(orders, companyName: company);

      final opened = await shareViaWhatsApp(phone: phone, message: message);
      if (!mounted) return;
      if (!opened) {
        await shareViaSystemSheet(message, subject: 'Order update');
        if (!mounted) return;
      }

      final sent = await confirmSent(context, customerName: first.chemistName);
      if (!mounted) return;
      if (!sent) continue;

      // Each order in the group is marked, because the digest told the chemist
      // about all of them.
      for (final o in orders) {
        try {
          await ref.read(pobApiProvider).markShared(o.id);
          sentCount++;
        } catch (_) {
          // One failure must not abandon the rest of the run; the order simply
          // stays on the pending list to be retried.
        }
      }
    }

    if (!mounted) return;
    ref.invalidate(pobListProvider);
    showAppSnack(
      context,
      sentCount == 0
          ? 'Nothing was marked as sent'
          : '$sentCount order${sentCount == 1 ? '' : 's'} marked as updated',
    );
  }

  /// What a rep can do with this order, given its status.
  ///
  /// Web advances one step at a time via `STATUS_NEXT` and offers cancel while
  /// the order is still draft/booked/invoiced.
  void _openActions(BuildContext context, WidgetRef ref, PobOrder order) {
    final next = order.allowedActions.contains('confirm')
        ? pobNextStatus[order.status.toLowerCase()]
        : null;
    final cancellable = order.allowedActions.contains('cancel');

    RecordActionSheet.show(
      context,
      title: order.chemistName,
      subtitle: [
        if (order.chemistCity != null) order.chemistCity!,
        '${order.items.length} SKU${order.items.length == 1 ? '' : 's'}',
        _currency.format(order.total),
      ].join(' · '),
      badge: PrBadge(_humanizeStatus(order.status),
          tone: _statusTone(order.status)),
      actions: [
        if (order.documentAvailable)
          RecordAction(
              icon: Icons.picture_as_pdf_outlined,
              label: 'Order copy for Stockist',
              onTap: () => shareSecondaryOrder(
                  context, ref.read(apiClientProvider), order.id,
                  phone: order.stockistPhone,
                  canShare: order.allowedActions.contains('share'))),
        RecordAction(
          icon: Icons.receipt_long_outlined,
          label: 'View order',
          onTap: () => showModalBottomSheet<void>(
            context: context,
            useRootNavigator: true,
            isScrollControlled: true,
            useSafeArea: true,
            builder: (_) => _PobDetailSheet(order: order),
          ),
        ),
        if (order.canShare)
          RecordAction(
            icon: Icons.ios_share,
            label: order.awaitingShare ? 'Share update' : 'Share again',
            description: order.awaitingShare
                ? 'The chemist has not been told this status'
                : 'Already told — send it again',
            onTap: () => _shareOrder(order),
          ),
        if (next != null)
          RecordAction(
            icon: Icons.arrow_forward_rounded,
            label: 'Mark ${_humanizeStatus(next).toLowerCase()}',
            description:
                'Advance from ${_humanizeStatus(order.status).toLowerCase()}',
            onTap: () => _advance(context, ref, order, next),
          ),
        if (order.allowedActions.contains('edit') ||
            order.allowedActions.contains('replace'))
          RecordAction(
            icon: Icons.edit_outlined,
            label: order.status == 'cancelled'
                ? 'Create replacement draft'
                : 'Edit order',
            description: order.status == 'cancelled'
                ? 'Keeps the cancelled booking as history'
                : 'Only a draft can be amended',
            onTap: () => showAdaptiveOrderWorkspace<void>(
              context: context,
              guarded: true,
              builder: (_) => CreatePobSheet(
                initial: order,
                onSaved: () {
                  ref.invalidate(pobListProvider);
                  ref.invalidate(pobSummaryProvider);
                  _resetPaging();
                },
              ),
            ),
          ),
        if (cancellable)
          RecordAction(
            icon: Icons.block_outlined,
            label: 'Cancel order',
            description: 'Keeps the record, with a reason',
            destructive: true,
            onTap: () => _cancel(context, ref, order),
          ),
        if (order.allowedActions.contains('delete'))
          RecordAction(
            icon: Icons.delete_outline_rounded,
            label: 'Delete draft',
            description: 'Removes it entirely',
            destructive: true,
            onTap: () => _delete(context, ref, order),
          ),
      ],
    );
  }

  Future<void> _advance(
      BuildContext context, WidgetRef ref, PobOrder order, String next) async {
    // Invoicing is where an invoice number becomes meaningful, and the API
    // accepts one on the same call.
    String? invoiceNo;
    if (next == 'invoiced') {
      invoiceNo = await _promptText(
        context,
        title: 'Invoice number',
        label: 'Invoice no. (optional)',
        confirmLabel: 'Mark invoiced',
      );
      // A dismissed dialog means "don't advance", distinct from an empty value.
      if (invoiceNo == null) return;
    }
    if (!context.mounted) return;

    // Tried without a code first: whether one is needed is the server's decision,
    // not this screen's. See the primary orders screen for why.
    final success = 'Order marked ${_humanizeStatus(next).toLowerCase()}';
    try {
      final ok = await ref
          .read(pobApiProvider)
          .updateStatus(order.id, next, invoiceNo: invoiceNo);
      if (!context.mounted) return;
      showAppSnack(context, ok ? success : 'Could not update the order.',
          error: !ok);
      ref.invalidate(pobListProvider);
      return;
    } catch (error) {
      if (!context.mounted) return;
      if (!needsCustomerConfirmation(error)) {
        await _run(
          context,
          ref,
          () => ref
              .read(pobApiProvider)
              .updateStatus(order.id, next, invoiceNo: invoiceNo),
          success: success,
        );
        return;
      }
    }

    final confirmed = await OrderConfirmationSheet.show(
      context,
      kind: OrderOtpKind.secondary,
      orderId: order.id,
      targetStatus: next,
      actionLabel: 'Mark ${_humanizeStatus(next).toLowerCase()}',
      onConfirm: (otp) => ref
          .read(pobApiProvider)
          .updateStatus(order.id, next, invoiceNo: invoiceNo, otp: otp),
    );
    if (!context.mounted || !confirmed) return;
    showAppSnack(context, success);
    ref.invalidate(pobListProvider);
  }

  Future<void> _cancel(
      BuildContext context, WidgetRef ref, PobOrder order) async {
    // The API rejects a cancel without a reason, so asking for one is not
    // optional politeness — it is the contract.
    final reason = await _promptText(
      context,
      title: 'Cancel this order?',
      label: 'Reason (required)',
      confirmLabel: 'Cancel order',
      destructive: true,
      requireValue: true,
    );
    if (reason == null || reason.isEmpty || !context.mounted) return;
    await _run(
      context,
      ref,
      () => ref
          .read(pobApiProvider)
          .updateStatus(order.id, 'cancelled', cancelReason: reason),
      success: 'Order cancelled',
    );
  }

  Future<void> _delete(
      BuildContext context, WidgetRef ref, PobOrder order) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Delete this draft?'),
        content: Text(
            '${order.chemistName} · ${order.items.length} SKUs. This cannot be undone.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Keep')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Delete draft'),
          ),
        ],
      ),
    );
    if (confirmed != true || !context.mounted) return;
    await _run(context, ref, () => ref.read(pobApiProvider).delete(order.id),
        success: 'Draft deleted');
  }

  /// Returns the entered text, or null when the dialog was dismissed.
  Future<String?> _promptText(
    BuildContext context, {
    required String title,
    required String label,
    required String confirmLabel,
    bool destructive = false,
    bool requireValue = false,
  }) async {
    final controller = TextEditingController();
    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: Text(title),
          content: TextField(
            controller: controller,
            autofocus: true,
            maxLines: requireValue ? 3 : 1,
            decoration: InputDecoration(labelText: label),
            onChanged: (_) => setDialogState(() {}),
          ),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(dialogContext),
                child: const Text('Back')),
            FilledButton(
              style: destructive
                  ? FilledButton.styleFrom(backgroundColor: AppColors.danger)
                  : null,
              onPressed: requireValue && controller.text.trim().isEmpty
                  ? null
                  : () => Navigator.pop(dialogContext, controller.text.trim()),
              child: Text(confirmLabel),
            ),
          ],
        ),
      ),
    );
    controller.dispose();
    return result;
  }

  Future<void> _run(
    BuildContext context,
    WidgetRef ref,
    Future<bool> Function() action, {
    required String success,
  }) async {
    try {
      final ok = await action();
      if (!context.mounted) return;
      showAppSnack(context, ok ? success : 'Could not update the order.',
          error: !ok);
      ref.invalidate(pobListProvider);
      ref.invalidate(pobSummaryProvider);
      _resetPaging();
    } on DioException catch (error) {
      if (!context.mounted) return;
      final status = error.response?.statusCode;
      final serverMessage = error.response?.data is Map
          ? (error.response!.data as Map)['error']?.toString()
          : null;
      showAppSnack(
        context,
        switch (status) {
          403 => 'You do not have permission to make this change.',
          // The API returns the reason a transition was refused; showing it
          // beats a generic failure the rep cannot act on.
          422 =>
            serverMessage ?? 'That change is not allowed from this status.',
          _ =>
            'Could not update the order${status == null ? '' : ' ($status)'}.',
        },
        error: true,
      );
    }
  }
}

PrBadgeTone _statusTone(String s) => switch (s) {
      'booked' || 'delivered' => PrBadgeTone.success,
      'invoiced' ||
      'billed' ||
      'dispatched' ||
      'in_transit' =>
        PrBadgeTone.brand,
      'submitted' => PrBadgeTone.sales,
      'returned' => PrBadgeTone.warning,
      'cancelled' => PrBadgeTone.danger,
      _ => PrBadgeTone.neutral,
    };

Color _statusAccent(String s) => switch (s) {
      'booked' || 'delivered' => AppColors.success,
      'invoiced' ||
      'billed' ||
      'dispatched' ||
      'in_transit' =>
        AppColors.brand500,
      'submitted' => AppColors.sales500,
      'returned' => AppColors.warning,
      'cancelled' => AppColors.danger,
      _ => AppColors.textMutedLight,
    };

/// The header, in the same language as My Day, the Daily Plan and Primary
/// Orders: one gradient panel carrying the headline figure, then how it
/// splits, then the pipeline — which is also the status filter.
///
/// This replaced ten scrollable tabs. Tabs implied ten separately-fetched
/// lists; what actually happened was one capped fetch narrowed in Dart, so the
/// tabs were both misleading and wrong.
class _PobHero extends StatelessWidget {
  const _PobHero(
      {required this.summary,
      required this.selected,
      required this.onSelected});

  final AsyncValue<PobSummary> summary;
  final String? selected;
  final ValueChanged<String> onSelected;

  @override
  Widget build(BuildContext context) {
    final s = summary.valueOrNull;

    return Container(
      margin: const EdgeInsets.fromLTRB(
          AppSpacing.lg, AppSpacing.md, AppSpacing.lg, 0),
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Booked value',
            style: AppTextStyles.labelSm
                .copyWith(color: Colors.white.withValues(alpha: 0.85)),
          ),
          const SizedBox(height: 2),
          Text(
            s == null ? '—' : _currency.format(s.totalValue),
            style: AppTextStyles.displayMd
                .copyWith(color: Colors.white, fontSize: 28),
          ),
          const SizedBox(height: AppSpacing.sm),
          if (summary.hasError)
            // Said rather than left blank: an empty header looked identical to
            // a tenant with no orders at all.
            Row(children: [
              Icon(Icons.error_outline,
                  size: 14, color: Colors.white.withValues(alpha: 0.9)),
              const SizedBox(width: 5),
              Text('Totals unavailable — pull to refresh',
                  style: AppTextStyles.labelSm
                      .copyWith(color: Colors.white.withValues(alpha: 0.9))),
            ])
          else
            Wrap(
              spacing: 14,
              runSpacing: 6,
              children: [
                _HeroStat(
                  icon: Icons.shopping_bag_outlined,
                  label:
                      '${s?.totalOrders ?? 0} order${(s?.totalOrders ?? 0) == 1 ? '' : 's'}',
                ),
                _HeroStat(
                  icon: Icons.calendar_today_outlined,
                  label: '${s?.monthOrders ?? 0} this month',
                ),
                if ((s?.totalMonthValue ?? 0) > 0)
                  _HeroStat(
                    icon: Icons.trending_up_rounded,
                    label: '${_currency.format(s!.totalMonthValue)} this month',
                  ),
                // Drafts are work the rep has started and not finished — worth
                // surfacing, unlike a zero that is simply a tidy day.
                if ((s?.pendingBooking ?? 0) > 0)
                  _HeroStat(
                    icon: Icons.edit_note_rounded,
                    label: '${s!.pendingBooking} to book',
                  ),
              ],
            ),
          const SizedBox(height: AppSpacing.md),
          _StatusPipeline(
            summary: s,
            loading: summary.isLoading && s == null,
            selected: selected,
            onSelected: onSelected,
          ),
        ],
      ),
    ).animate().fadeIn(duration: 320.ms).slideY(begin: -0.04);
  }
}

class _HeroStat extends StatelessWidget {
  const _HeroStat({required this.icon, required this.label});
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: Colors.white.withValues(alpha: 0.85)),
          const SizedBox(width: 4),
          Text(label,
              style: AppTextStyles.labelMd
                  .copyWith(color: Colors.white, fontWeight: FontWeight.w600)),
        ],
      );
}

/// The pipeline, and the status filter — one control.
///
/// Scrolls horizontally: ten statuses cannot divide a phone's width, which is
/// exactly why this was a `TabBar` before. As chips the counts are visible at
/// a glance and tapping one narrows the *query*, not a loaded page.
class _StatusPipeline extends StatelessWidget {
  const _StatusPipeline({
    required this.summary,
    required this.loading,
    required this.selected,
    required this.onSelected,
  });

  final PobSummary? summary;
  final bool loading;
  final String? selected;
  final ValueChanged<String> onSelected;

  @override
  Widget build(BuildContext context) {
    // Every status the API can return, so no order is unreachable — but the
    // ones carrying orders come first, because a rep should not scroll past
    // seven empty stages to reach the one they use daily.
    final ordered = [...pobStatuses]..sort((a, b) {
        final byCount =
            (summary?.countOf(b) ?? 0).compareTo(summary?.countOf(a) ?? 0);
        return byCount != 0
            ? byCount
            : pobStatuses.indexOf(a).compareTo(pobStatuses.indexOf(b));
      });

    return SizedBox(
      height: 58,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: EdgeInsets.zero,
        itemCount: ordered.length,
        separatorBuilder: (_, __) => const SizedBox(width: AppSpacing.sm),
        itemBuilder: (context, i) {
          final status = ordered[i];
          final isSelected = selected == status;
          final count = summary?.countOf(status) ?? 0;
          final value = summary?.valueOf(status) ?? 0;
          return Material(
            color: isSelected
                ? Colors.white
                : Colors.white.withValues(alpha: 0.16),
            borderRadius: BorderRadius.circular(AppRadius.md),
            child: InkWell(
              borderRadius: BorderRadius.circular(AppRadius.md),
              onTap: () => onSelected(status),
              child: Semantics(
                selected: isSelected,
                button: true,
                label: '${_humanizeStatus(status)}, $count orders',
                container: true,
                excludeSemantics: true,
                child: Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Text(
                        _humanizeStatus(status).toUpperCase(),
                        style: AppTextStyles.labelSm.copyWith(
                          fontSize: 9,
                          letterSpacing: 0.6,
                          fontWeight: FontWeight.w700,
                          color: isSelected
                              ? AppColors.brand600
                              : Colors.white.withValues(alpha: 0.85),
                        ),
                      ),
                      const SizedBox(height: 1),
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.baseline,
                        textBaseline: TextBaseline.alphabetic,
                        children: [
                          Text(
                            loading ? '—' : '$count',
                            style: AppTextStyles.headingSm.copyWith(
                              color: isSelected
                                  ? AppColors.brand600
                                  : Colors.white,
                            ),
                          ),
                          if (value > 0) ...[
                            const SizedBox(width: 5),
                            Text(
                              _currency.format(value),
                              style: AppTextStyles.labelSm.copyWith(
                                fontSize: 10,
                                color: isSelected
                                    ? AppColors.brand600.withValues(alpha: 0.75)
                                    : Colors.white.withValues(alpha: 0.8),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

/// "Three chemists are waiting to hear from you", and the way to deal with it.
///
/// Only appears when there is something to act on — a permanent zero-state
/// strip would be one more thing to read past.
class _PendingShareBanner extends ConsumerWidget {
  const _PendingShareBanner({
    required this.filters,
    required this.showingPendingOnly,
    required this.busy,
    required this.onShareAll,
    required this.onToggleFilter,
  });

  final PobFilters filters;
  final bool showingPendingOnly;
  final bool busy;
  final VoidCallback onShareAll;
  final VoidCallback onToggleFilter;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final page = ref.watch(pobListProvider(filters)).valueOrNull;
    if (page == null) return const SizedBox.shrink();

    final pending = page.items.where((o) => o.awaitingShare).toList();
    if (pending.isEmpty) return const SizedBox.shrink();

    // Chemists, not orders: that is the unit of work, because one message
    // covers everything outstanding for a chemist.
    final chemists = pending.map((o) => o.chemistId).toSet().length;
    // Worth calling out separately — no amount of tapping will send these.
    final unreachable = pending.where((o) => !o.canShare).length;
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return PrCard(
      accentColor: AppColors.warning,
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              const Icon(Icons.schedule_send_outlined,
                  size: 18, color: AppColors.warning),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Text(
                  '$chemists chemist${chemists == 1 ? '' : 's'} waiting on '
                  '${pending.length} order${pending.length == 1 ? '' : 's'}',
                  style: AppTextStyles.bodyMd
                      .copyWith(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
          const SizedBox(height: 2),
          Text(
            // "In view", not a total: this counts what has loaded, while
            // "Update all" covers everything matching the current filters.
            unreachable == 0
                ? 'Counted from the orders in view. Update all covers every match.'
                : 'Counted from the orders in view · $unreachable with no phone on file.',
            style: AppTextStyles.labelSm.copyWith(color: muted),
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  onPressed: onToggleFilter,
                  child: Text(showingPendingOnly
                      ? 'Show all orders'
                      : 'Show only these'),
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: FilledButton.icon(
                  onPressed: busy ? null : onShareAll,
                  style: FilledButton.styleFrom(
                    backgroundColor: WhatsAppMark.brandGreen,
                    foregroundColor: Colors.white,
                  ),
                  icon: busy
                      ? const SizedBox.square(
                          dimension: 14,
                          child: CircularProgressIndicator(
                              strokeWidth: 2, color: Colors.white),
                        )
                      // Natural colours: the asset's green bubble blends into
                      // this button's own green and its white handset reads
                      // against it, whereas tinting the whole two-tone mark
                      // flattens it to a blank disc.
                      : const WhatsAppMark(size: 16),
                  label: Text(busy ? 'Gathering…' : 'Update all'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _PobFilterBar extends ConsumerWidget {
  const _PobFilterBar({
    required this.filters,
    required this.query,
    required this.hasFilters,
    required this.onQueryChanged,
    required this.chemistLabel,
    required this.onChemistChanged,
    required this.onStockistChanged,
    required this.onFromChanged,
    required this.onToChanged,
    required this.onClear,
  });

  final PobFilters filters;
  final String query;
  final bool hasFilters;
  final ValueChanged<String> onQueryChanged;
  final String? chemistLabel;

  /// Reports the name alongside the id so the field can label itself without
  /// a lookup against a capped list.
  final void Function(String? id, String? label) onChemistChanged;
  final ValueChanged<String?> onStockistChanged;
  final ValueChanged<DateTime?> onFromChanged;
  final ValueChanged<DateTime?> onToChanged;
  final VoidCallback onClear;

  Future<void> _pickDate(BuildContext context, DateTime? initial,
      ValueChanged<DateTime?> onChanged) async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: initial ?? now,
      firstDate: DateTime(now.year - 3),
      lastDate: now,
    );
    if (picked != null) onChanged(picked);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final stockists = ref.watch(stockistOptionsProvider).valueOrNull ??
        const <StockistOption>[];
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PrSearchField(
          hintText: 'Search chemist, stockist, invoice…',
          recentKey: 'secondary_orders',
          initialValue: query,
          onChanged: onQueryChanged,
        ),
        const SizedBox(height: AppSpacing.sm),
        Row(
          children: [
            Expanded(
              child: _PobPickerField(
                label: 'Chemist',
                value: chemistLabel,
                placeholder: 'All chemists',
                onTap: () async {
                  final picked = await showModalBottomSheet<Object?>(
                    context: context,
                    useRootNavigator: true,
                    isScrollControlled: true,
                    useSafeArea: true,
                    builder: (_) =>
                        const _ChemistPickerSheet(title: 'Filter by chemist'),
                  );
                  if (picked == _pobUnset) return;
                  final chemist = picked as Chemist?;
                  onChemistChanged(chemist?.id, chemist?.name);
                },
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: _PobPickerField(
                label: 'Stockist',
                value: stockists
                    .where((s) => s.id == filters.stockistId)
                    .firstOrNull
                    ?.label,
                placeholder: 'All stockists',
                onTap: () => _pickOne<StockistOption>(
                  context,
                  title: 'Filter by stockist',
                  options: stockists,
                  labelOf: (s) => s.label,
                  idOf: (s) => s.id,
                  onPicked: onStockistChanged,
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: AppSpacing.sm),
        Row(
          children: [
            Expanded(
              child: _PobPickerField(
                label: 'From',
                value: filters.from == null
                    ? null
                    : _shortDate.format(filters.from!),
                placeholder: 'Any',
                onTap: () => _pickDate(context, filters.from, onFromChanged),
              ),
            ),
            const SizedBox(width: AppSpacing.sm),
            Expanded(
              child: _PobPickerField(
                label: 'To',
                value:
                    filters.to == null ? null : _shortDate.format(filters.to!),
                placeholder: 'Any',
                onTap: () => _pickDate(context, filters.to, onToChanged),
              ),
            ),
          ],
        ),
        if (hasFilters)
          Align(
            alignment: Alignment.centerRight,
            child: TextButton.icon(
              onPressed: onClear,
              icon: Icon(Icons.close, size: 14, color: muted),
              label: Text('Clear filters',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
            ),
          ),
      ],
    );
  }

  Future<void> _pickOne<T>(
    BuildContext context, {
    required String title,
    required List<T> options,
    required String Function(T) labelOf,
    required String Function(T) idOf,
    required ValueChanged<String?> onPicked,
  }) async {
    final picked = await showModalBottomSheet<Object?>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _PobOptionSheet<T>(
        title: title,
        options: options,
        labelOf: labelOf,
        idOf: idOf,
      ),
    );
    // The sheet returns `_pobUnset` when dismissed and `null` when "All" was
    // chosen — two different intentions that would otherwise collapse into one.
    if (picked != _pobUnset) onPicked(picked as String?);
  }
}

/// Sentinel distinguishing "sheet dismissed" (no change) from "All selected"
/// (an explicit clear, which is `null`).
const Object _pobUnset = Object();

/// Chemist picker that searches the server as you type.
///
/// Separate from `_PobOptionSheet` because that one filters a list it was
/// handed, and the only list available here is `chemistsListProvider` — a
/// single unfiltered fetch the API caps at 100. On a tenant with more chemists
/// than that, narrowing those 100 in Dart makes the rest unreachable no matter
/// what is typed. `chemistsFilteredProvider` sends `q` upstream instead.
class _ChemistPickerSheet extends ConsumerStatefulWidget {
  const _ChemistPickerSheet({required this.title});
  final String title;

  @override
  ConsumerState<_ChemistPickerSheet> createState() =>
      _ChemistPickerSheetState();
}

class _ChemistPickerSheetState extends ConsumerState<_ChemistPickerSheet> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final async = ref
        .watch(chemistsFilteredProvider(ChemistFilter(query: _query.trim())));
    final results = async.valueOrNull ?? const <Chemist>[];
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.7,
      maxChildSize: 0.9,
      builder: (context, controller) => Material(
        color: Theme.of(context).colorScheme.surface,
        borderRadius:
            const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(widget.title, style: AppTextStyles.headingLg),
                  const SizedBox(height: AppSpacing.md),
                  TextField(
                    decoration: const InputDecoration(
                        hintText: 'Search chemists',
                        prefixIcon: Icon(Icons.search)),
                    onChanged: (v) => setState(() => _query = v),
                  ),
                ],
              ),
            ),
            Expanded(
              child: async.isLoading && results.isEmpty
                  ? const Center(
                      child: SizedBox.square(
                          dimension: 20,
                          child: CircularProgressIndicator(strokeWidth: 2)),
                    )
                  : ListView(
                      controller: controller,
                      padding:
                          EdgeInsets.only(bottom: sheetBottomInset(context)),
                      children: [
                        ListTile(
                          title: const Text('All chemists'),
                          onTap: () => Navigator.of(context).pop(null),
                        ),
                        if (async.hasError)
                          Padding(
                            padding: const EdgeInsets.all(AppSpacing.lg),
                            child: Text(
                                ApiFailure.from(async.error!).userMessage,
                                style: AppTextStyles.bodySm
                                    .copyWith(color: AppColors.danger)),
                          )
                        else if (results.isEmpty)
                          Padding(
                            padding: const EdgeInsets.all(AppSpacing.lg),
                            child: Text('No chemist matches that search.',
                                style: AppTextStyles.bodySm
                                    .copyWith(color: muted)),
                          ),
                        for (final c in results)
                          ListTile(
                            title: Text(c.name),
                            subtitle: c.city == null ? null : Text(c.city!),
                            onTap: () => Navigator.of(context).pop(c),
                          ),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PobPickerField extends StatelessWidget {
  const _PobPickerField({
    required this.label,
    required this.value,
    required this.placeholder,
    required this.onTap,
  });

  final String label;
  final String? value;
  final String placeholder;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(AppRadius.sm),
      child: InputDecorator(
        decoration: InputDecoration(labelText: label, isDense: true),
        child: Text(
          value ?? placeholder,
          overflow: TextOverflow.ellipsis,
          style: AppTextStyles.bodySm
              .copyWith(color: value == null ? muted : null),
        ),
      ),
    );
  }
}

/// A searchable list in a bottom sheet.
class _PobOptionSheet<T> extends StatefulWidget {
  const _PobOptionSheet({
    required this.title,
    required this.options,
    required this.labelOf,
    required this.idOf,
    this.allowClear = true,
    this.subtitleOf,
    this.trailingBuilder,
    this.emptyLabel = 'Nothing matches that search.',
    this.clearLabel = 'All',
  });

  final String title;
  final List<T> options;
  final String Function(T) labelOf;
  final String Function(T) idOf;
  final bool allowClear;
  final String? Function(T)? subtitleOf;
  final Widget? Function(BuildContext, T)? trailingBuilder;
  final String emptyLabel;

  /// What the clear row says. "All" fits a filter; a field whose empty state
  /// means something specific — the stockist the server picks for you — should
  /// name that instead.
  final String clearLabel;

  @override
  State<_PobOptionSheet<T>> createState() => _PobOptionSheetState<T>();
}

class _PobOptionSheetState<T> extends State<_PobOptionSheet<T>> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final query = _query.trim().toLowerCase();
    final filtered = query.isEmpty
        ? widget.options
        : widget.options
            .where((o) => widget.labelOf(o).toLowerCase().contains(query))
            .toList();
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.7,
      maxChildSize: 0.9,
      builder: (context, controller) => Material(
        color: Theme.of(context).colorScheme.surface,
        borderRadius:
            const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 16, 20, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(widget.title, style: AppTextStyles.headingLg),
                  const SizedBox(height: AppSpacing.md),
                  TextField(
                    autofocus: false,
                    decoration: const InputDecoration(
                        hintText: 'Search', prefixIcon: Icon(Icons.search)),
                    onChanged: (v) => setState(() => _query = v),
                  ),
                ],
              ),
            ),
            Expanded(
              child: filtered.isEmpty && !widget.allowClear
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(AppSpacing.lg),
                        child: Text(widget.emptyLabel,
                            style: AppTextStyles.bodySm.copyWith(color: muted)),
                      ),
                    )
                  : ListView(
                      controller: controller,
                      padding:
                          EdgeInsets.only(bottom: sheetBottomInset(context)),
                      children: [
                        if (widget.allowClear)
                          ListTile(
                            title: Text(widget.clearLabel),
                            onTap: () => Navigator.of(context).pop(null),
                          ),
                        for (final option in filtered)
                          ListTile(
                            title: Text(widget.labelOf(option)),
                            subtitle: widget.subtitleOf == null
                                ? null
                                : switch (widget.subtitleOf!(option)) {
                                    final s? => Text(s),
                                    null => null,
                                  },
                            trailing:
                                widget.trailingBuilder?.call(context, option),
                            onTap: () =>
                                Navigator.of(context).pop(widget.idOf(option)),
                          ),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

class _PobListSliver extends ConsumerWidget {
  const _PobListSliver({
    required this.filters,
    required this.hasFilters,
    required this.accumulate,
    required this.onOpenActions,
    required this.onShare,
    required this.onCreate,
  });

  final PobFilters filters;
  final bool hasFilters;

  /// Folds the freshly-loaded page into everything already scrolled past. The
  /// parent owns that list because the parent owns the scroll view.
  final List<PobOrder> Function(PobPage page) accumulate;
  final ValueChanged<PobOrder> onOpenActions;
  final ValueChanged<PobOrder> onShare;
  final VoidCallback onCreate;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(pobListProvider(filters));

    return async.when(
      loading: () => const SliverToBoxAdapter(
        child: Padding(
          padding: EdgeInsets.symmetric(horizontal: AppSpacing.lg),
          child: Column(
              children: [SkeletonCard(height: 96), SkeletonCard(height: 96)]),
        ),
      ),
      error: (e, _) => SliverToBoxAdapter(
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.lg),
          child: EmptyStateView(
            icon: Icons.cloud_off_outlined,
            title: 'Could not load orders',
            description: ApiFailure.from(e).userMessage,
          ),
        ),
      ),
      data: (result) {
        final items = accumulate(result);
        if (items.isEmpty) {
          return SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: EmptyStateView(
                icon: Icons.shopping_bag_outlined,
                title: hasFilters ? 'No matching orders' : 'No orders yet',
                description: hasFilters
                    ? 'Try widening the filters or clearing the search.'
                    : 'Book products at a chemist to start tracking secondary sales.',
                action: hasFilters
                    ? null
                    : PrButton('New order',
                        onPressed: onCreate,
                        icon: const Icon(Icons.add, size: 18)),
              ),
            ),
          );
        }

        final hasMore = filters.page < result.totalPages;

        return SliverPadding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
          sliver: SliverList.separated(
            itemCount: items.length + 1,
            separatorBuilder: (_, i) => const SizedBox(height: AppSpacing.sm),
            itemBuilder: (context, i) {
              if (i >= items.length) {
                return Padding(
                  padding: const EdgeInsets.symmetric(vertical: AppSpacing.lg),
                  child: Center(
                    child: hasMore
                        ? const SizedBox.square(
                            dimension: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(
                            '${items.length} of ${result.total} shown',
                            style: AppTextStyles.labelSm.copyWith(
                                color: Theme.of(context)
                                    .colorScheme
                                    .onSurfaceVariant),
                          ),
                  ),
                );
              }
              final order = items[i];
              return _PobCard(
                order: order,
                onTap: () => onOpenActions(order),
                onShare: () => onShare(order),
              ).animate(delay: (30 * (i % 8)).ms).fadeIn(duration: 220.ms);
            },
          ),
        );
      },
    );
  }
}

class _PobCard extends StatelessWidget {
  const _PobCard(
      {required this.order, required this.onTap, required this.onShare});

  final PobOrder order;
  final VoidCallback onTap;
  final VoidCallback onShare;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return PrCard(
      accentColor: _statusAccent(order.status),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(order.chemistName, style: AppTextStyles.headingSm),
                      Text(order.orderNumber,
                          style: AppTextStyles.labelSm
                              .copyWith(color: muted, fontFamily: 'monospace')),
                      if (order.chemistCity != null)
                        Text(order.chemistCity!,
                            style:
                                AppTextStyles.labelSm.copyWith(color: muted)),
                    ],
                  ),
                ),
                PrBadge(_humanizeStatus(order.status),
                    tone: _statusTone(order.status)),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: AppSpacing.sm,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                Text(_shortDate.format(order.orderDate),
                    style: AppTextStyles.labelSm.copyWith(color: muted)),
                if (order.invoiceNo != null)
                  Text('#${order.invoiceNo}',
                      style: AppTextStyles.labelSm
                          .copyWith(color: muted, fontFamily: 'monospace')),
                if (order.stockistName != null)
                  Text('via ${order.stockistName}',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                PrBadge(
                    '${order.items.length} SKU${order.items.length == 1 ? '' : 's'}',
                    tone: PrBadgeTone.neutral),
                if (order.schemeName != null)
                  PrBadge(order.schemeName!, tone: PrBadgeTone.sales),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Text(_currency.format(order.total),
                    style: AppTextStyles.headingSm),
                if (order.totalGst != null && order.totalGst! > 0) ...[
                  const SizedBox(width: 4),
                  Text('+${_currency.format(order.totalGst!)} GST',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                ],
              ],
            ),

            // Whether the chemist knows where this order stands, and the way to
            if (order.customLines.isNotEmpty)
              Text(
                  'Priced subtotal only · ${order.customLines.length} custom line(s) awaiting Stockist quote',
                  style: AppTextStyles.labelSm),
            // tell them. A draft is excluded: there is nothing to report yet.
            if (!order.isDraft) ...[
              const Divider(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(child: _PobShareState(order: order)),
                  if (order.canShare)
                    TextButton.icon(
                      onPressed: onShare,
                      icon: const WhatsAppMark(size: 16),
                      label: Text(
                          order.awaitingShare ? 'Share update' : 'Share again'),
                      style: TextButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        foregroundColor: WhatsAppMark.brandGreen,
                      ),
                    ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Says whether the chemist has been told about the *current* status.
///
/// Three distinct things worth telling apart, because the action differs:
/// nothing to send to (no number on file), owed an update, and already told.
class _PobShareState extends StatelessWidget {
  const _PobShareState({required this.order});
  final PobOrder order;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    if ((order.chemistPhone ?? '').isEmpty) {
      // Surfaced here rather than at the moment of tapping share, so the rep
      // learns it while at a desk instead of in front of the chemist.
      return Row(children: [
        Icon(Icons.phone_disabled_outlined, size: 14, color: muted),
        const SizedBox(width: 4),
        Expanded(
          child: Text('No phone on file',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTextStyles.labelSm.copyWith(color: muted)),
        ),
      ]);
    }

    if (order.awaitingShare) {
      return Row(children: [
        const Icon(Icons.schedule_send_outlined,
            size: 14, color: AppColors.warning),
        const SizedBox(width: 4),
        Text('Chemist not updated',
            style: AppTextStyles.labelSm.copyWith(
                color: AppColors.warning, fontWeight: FontWeight.w600)),
      ]);
    }

    final at = order.lastSharedAt;
    return Row(children: [
      const Icon(Icons.check_circle_outline,
          size: 14, color: AppColors.success),
      const SizedBox(width: 4),
      Expanded(
        child: Text(
          at == null
              ? 'Chemist updated'
              // `auto` means the WhatsApp API sent it, not the rep — worth
              // distinguishing so nobody goes looking for a message they never
              // sent from their own phone.
              : 'Updated ${_shortDate.format(at)}${order.lastSharedVia == 'auto' ? ' (automatic)' : ''}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: AppTextStyles.labelSm.copyWith(color: muted),
        ),
      ),
    ]);
  }
}

String _humanizeStatus(String value) => value
    .split('_')
    .map((word) =>
        word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}')
    .join(' ');

// ── Create POB sheet ──────────────────────────────────────────────────────────

class CreatePobSheet extends ConsumerStatefulWidget {
  const CreatePobSheet(
      {this.initial,
      this.onSaved,
      this.customerType,
      this.customerId,
      this.customerName,
      this.sourceVisitId,
      super.key});

  /// Existing draft to amend. Null creates.
  final PobOrder? initial;
  final VoidCallback? onSaved;
  final String? customerType;
  final String? customerId;
  final String? customerName;
  final String? sourceVisitId;

  @override
  ConsumerState<CreatePobSheet> createState() => _CreatePobSheetState();
}

class _CreatePobSheetState extends ConsumerState<CreatePobSheet>
    with WidgetsBindingObserver {
  final _productHorizontalScroll = ScrollController();
  Timer? _catalogueRefresh;

  /// The state a [TextEditingController] cannot see, so dismissing this sheet
  /// after only picking a value still asks before throwing it away.
  ///
  /// `late final`, so the baseline is taken on first read — after the fields
  /// above have been filled from an existing record, and before the user can
  /// have touched anything.
  late final _extras = FormExtras(() => [
        // Not _step: moving through the wizard is not itself an edit.
        _chemist,
        _stockistId,
        _deliveryDate,
        _schemeId,
        _items
            .map((i) =>
                '${i.productId}/${i.quantity}/${i.freeQty}/${i.ptr}/${i.discount}')
            .join('|'),
      ]);

  int _step = 0;
  Chemist? _chemist;
  String _customerType = 'chemist';
  final List<Map<String, dynamic>> _customLines = [];
  final List<_LineItemDraft> _items = [];
  final _notesCtrl = TextEditingController();
  bool _saving = false;
  String? _error;

  /// Explicitly chosen stockist. Left null, the API resolves one from the
  /// chemist's territory and 422s with `no_stockist` when it cannot.
  String? _stockistId;
  String? _stockistName;
  DateTime? _deliveryDate;

  /// The scheme to apply, if any.
  ///
  /// This form had no scheme field at all. A second form that did —
  /// `SecondaryOrderFormSheet` — existed but was wired to nothing, so on mobile
  /// every secondary order was booked with `schemeId: null` no matter what
  /// schemes the tenant had running.
  String? _schemeId;
  String _schemeMode = 'best';

  /// What the server said was eligible for the basket as it now stands.
  ///
  /// Keyed on chemist, running total and products because all three decide
  /// eligibility — a quantity-break scheme only qualifies once the line reaches
  /// its minimum, and a tier-restricted one depends on the chemist.
  AsyncValue<List<Scheme>> get _applicableSchemes {
    final ready = _items.where((i) => i.isComplete).toList();
    final customerId = _chemist?.id ?? '';
    if (customerId.isEmpty || ready.isEmpty) return const AsyncData([]);
    return ref.watch(applicableSchemesProvider((
      orderKind: 'secondary',
      customerId: customerId,
      customerType: _customerType,
      linesJson: jsonEncode(ready
          .map((i) => {
                'productId': i.productId,
                'quantity': i.quantity,
                'manualDiscount': i.discount,
              })
          .toList()),
    )));
  }

  bool get _isEdit =>
      widget.initial != null && widget.initial!.status != 'cancelled';
  Future<void> _addCustom() async {
    final fields = {
      for (final key in ['name', 'pack', 'quantity', 'manufacturer', 'notes'])
        key: TextEditingController(text: key == 'quantity' ? '1' : '')
    };
    final formKey = GlobalKey<FormState>();
    final saved = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
                title: const Text('Custom product'),
                content: SingleChildScrollView(
                    child: Form(
                        key: formKey,
                        child:
                            Column(mainAxisSize: MainAxisSize.min, children: [
                          const Text('Price: To be confirmed by stockist'),
                          ...fields.entries.map((e) => Padding(
                              padding: const EdgeInsets.only(top: 12),
                              child: TextFormField(
                                  controller: e.value,
                                  keyboardType: e.key == 'quantity'
                                      ? TextInputType.number
                                      : null,
                                  decoration: InputDecoration(
                                      labelText: '${e.key}${[
                                    'name',
                                    'pack',
                                    'quantity'
                                  ].contains(e.key) ? ' *' : ''}'),
                                  validator: (v) => e.key == 'quantity'
                                      ? (int.tryParse(v ?? '') ?? 0) < 1
                                          ? 'Enter a positive quantity'
                                          : null
                                      : ['name', 'pack'].contains(e.key) &&
                                              (v ?? '').trim().isEmpty
                                          ? 'Required'
                                          : null))),
                        ]))),
                actions: [
                  TextButton(
                      onPressed: () => Navigator.pop(context, false),
                      child: const Text('Cancel')),
                  FilledButton(
                      onPressed: () {
                        if (formKey.currentState!.validate())
                          Navigator.pop(context, true);
                      },
                      child: const Text('Add'))
                ]));
    if (saved == true && mounted)
      setState(() => _customLines.add({
            ...fields.map((k, v) => MapEntry(k, v.text.trim())),
            'quantity': int.parse(fields['quantity']!.text)
          }));
    for (final controller in fields.values) {
      controller.dispose();
    }
  }

  Future<void> _selectProducts() async {
    ref.invalidate(productsProvider(''));
    final products = await ref.read(productsProvider('').future);
    if (!mounted || products.isEmpty) return;
    final picked = await showProductMultiPickerSheet(
      context,
      products: products,
      selectedIds: _items.map((item) => item.productId).toSet(),
      priceLabel: 'PTR',
      priceOf: (product) => product.ptr,
    );
    if (picked == null || !mounted) return;

    final existing = {for (final item in _items) item.productId: item};
    setState(() {
      _items
        ..clear()
        ..addAll(picked.map((product) {
          final retained = existing[product.id];
          if (retained != null) {
            if (product.ptr != null) retained.ptr = product.ptr!;
            return retained;
          }
          return _LineItemDraft()
            ..productId = product.id
            ..productName = product.name
            ..units = product.units
            ..ptr = product.ptr ?? 0;
        }));
      _schemeId = null;
      _schemeMode = 'best';
    });
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _catalogueRefresh = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) ref.invalidate(productsProvider(''));
    });
    final initial = widget.initial;
    if (initial == null) {
      if (['doctor', 'chemist', 'farm'].contains(widget.customerType) &&
          widget.customerId?.isNotEmpty == true) {
        _customerType = widget.customerType!;
        _chemist = Chemist(
            id: widget.customerId!,
            name: widget.customerName ?? 'Selected customer',
            tier: 'B');
        // Keep the preselected customer visible; the server still validates
        // published/active/territory eligibility on every save and confirm.
      }
      return;
    }
    _customerType = initial.customerType;
    _customLines
        .addAll(initial.customLines.map((v) => Map<String, dynamic>.from(v)));
    _stockistId = initial.stockistId;
    _stockistName = initial.stockistName;
    _schemeId = initial.schemeId;
    _schemeMode = initial.schemeId == null ? 'best' : 'specific';
    _deliveryDate = initial.deliveryDate;
    _notesCtrl.text = initial.notes ?? '';
    for (final item in initial.items) {
      _items.add(_LineItemDraft()
        ..productId = item.productId
        ..productName = item.productName
        ..units = item.units
        ..quantity = item.quantity
        ..ptr = item.ptr
        ..discount = item.discount
        ..freeQty = item.freeQty);
    }
    // The chemist is resolved from the list once it loads, so the picker shows
    // the right selection when amending.
    _chemist = Chemist(
      id: initial.chemistId,
      name: initial.chemistName,
      city: initial.chemistCity,
      tier: initial.chemistTier ?? 'B',
    );
    _step = 1;
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _catalogueRefresh?.cancel();
    _productHorizontalScroll.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      ref.invalidate(productsProvider(''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = sheetBottomInset(context);
    return UnsavedChangesGuard(
      controllers: [_notesCtrl],
      alsoDirty: () => _extras.isDirty,
      child: Padding(
        padding: EdgeInsets.only(bottom: bottomInset),
        child: Column(
          children: [
            Center(
              child: Container(
                margin: const EdgeInsets.symmetric(vertical: 10),
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                    color: Theme.of(context).dividerColor,
                    borderRadius: BorderRadius.circular(AppRadius.full)),
              ),
            ),
            PrStepIndicator(
              steps: const ['Customer', 'Products', 'Confirm'],
              current: _step,
            ),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
                child: _stepContent(context),
              ),
            ),
            _footer(context),
          ],
        ),
      ),
    );
  }

  Widget _stepContent(BuildContext context) {
    switch (_step) {
      case 0:
        return Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('Who is placing this order?',
                      style: AppTextStyles.headingMd),
                  const SizedBox(height: AppSpacing.sm),
                  SegmentedButton<String>(
                      segments: [
                        const ButtonSegment(
                            value: 'doctor',
                            icon: Icon(Icons.medical_services_outlined),
                            label: Text('Doctor')),
                        const ButtonSegment(
                            value: 'chemist',
                            icon: Icon(Icons.local_pharmacy_outlined),
                            label: Text('Chemist')),
                        const ButtonSegment(
                            value: 'farm',
                            icon: Icon(Icons.agriculture_outlined),
                            label: Text('Farm')),
                      ],
                      selected: {
                        _customerType
                      },
                      onSelectionChanged: (v) => setState(() {
                            _customerType = v.first;
                            _chemist = null;
                            _stockistId = null;
                            _stockistName = null;
                            _schemeId = null;
                            _schemeMode = 'best';
                          })),
                  const SizedBox(height: AppSpacing.md),
                  OutlinedButton.icon(
                      icon: const Icon(Icons.search),
                      label: Text(_chemist == null
                          ? 'Search and select ${_humanizeStatus(_customerType)}'
                          : 'Change ${_humanizeStatus(_customerType)}'),
                      onPressed: () async {
                        final picked =
                            await pickOrderParty(context, _customerType);
                        if (picked == null || !mounted) return;
                        setState(() {
                          _chemist = Chemist(
                              id: '${picked['id']}',
                              name: '${picked['name']}',
                              city: picked['city']?.toString(),
                              address: picked['address']?.toString(),
                              phone: picked['phone']?.toString(),
                              territory: picked['territoryName']?.toString(),
                              territoryId: picked['territoryId']?.toString(),
                              tier: 'B');
                          _stockistId = picked['stockistId']?.toString();
                          _stockistName = picked['stockistName']?.toString();
                          _schemeId = null;
                          _schemeMode = 'best';
                        });
                      }),
                  if (_chemist != null) ...[
                    const SizedBox(height: AppSpacing.md),
                    PrCard(
                        child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                          CircleAvatar(
                              child: Icon(_customerType == 'doctor'
                                  ? Icons.medical_services_outlined
                                  : _customerType == 'farm'
                                      ? Icons.agriculture_outlined
                                      : Icons.local_pharmacy_outlined)),
                          const SizedBox(width: AppSpacing.md),
                          Expanded(
                              child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                Text(_chemist!.name,
                                    style: AppTextStyles.headingSm),
                                Text(_humanizeStatus(_customerType),
                                    style: AppTextStyles.labelSm.copyWith(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .primary)),
                                if (_chemist!.territory?.isNotEmpty == true)
                                  Text(_chemist!.territory!,
                                      style: AppTextStyles.bodySm),
                                if (_chemist!.address?.isNotEmpty == true)
                                  Text(_chemist!.address!,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: AppTextStyles.bodySm),
                                if (_chemist!.phone?.isNotEmpty == true)
                                  Text(_chemist!.phone!,
                                      style: AppTextStyles.bodySm),
                              ])),
                        ])),
                    const SizedBox(height: AppSpacing.sm),
                    PrCard(
                        child: Row(children: [
                      const Icon(Icons.storefront_outlined),
                      const SizedBox(width: AppSpacing.md),
                      Expanded(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                            const Text('Linked Stockist',
                                style: AppTextStyles.labelSm),
                            Text(
                                _stockistName?.isNotEmpty == true
                                    ? _stockistName!
                                    : _stockistId == null
                                        ? 'Select during confirmation'
                                        : 'Linked Stockist',
                                style: AppTextStyles.bodyMd),
                          ])),
                      TextButton(
                          onPressed: () async {
                            final picked = await pickOrderParty(
                                context, 'stockist',
                                territoryId: _chemist!.territoryId);
                            if (picked != null && mounted)
                              setState(() {
                                _stockistId = '${picked['id']}';
                                _stockistName = '${picked['name']}';
                              });
                          },
                          child: const Text('Change Stockist')),
                    ])),
                  ],
                ]));
      case 1:
        return Column(children: [
          TextButton.icon(
              icon: const Icon(Icons.add),
              label: const Text('Add custom product'),
              onPressed: _addCustom),
          ..._customLines.asMap().entries.map((e) => ListTile(
              title: Text(
                  '${e.value['name']} (${e.value['pack']}) · ${e.value['quantity']}'),
              subtitle: const Text('To be confirmed by stockist'),
              trailing: IconButton(
                  icon: const Icon(Icons.delete_outline),
                  onPressed: () =>
                      setState(() => _customLines.removeAt(e.key))))),
          _ProductsStep(
            items: _items,
            horizontalController: _productHorizontalScroll,
            onSelect: _selectProducts,
            onRemove: (i) => setState(() => _items.removeAt(i)),
            // Changing the basket can make the chosen scheme ineligible — a
            // quantity-break scheme stops qualifying the moment a line drops
            // below its minimum. Clearing it here beats letting the save 422.
            onChanged: () => setState(() {
              _schemeId = null;
              _schemeMode = 'best';
            }),
          )
        ]);
      default:
        final schemes = _applicableSchemes;
        final available = schemes.valueOrNull ?? const <Scheme>[];
        final best = available.where((scheme) => scheme.recommended).firstOrNull ??
            available.firstOrNull;
        if (schemes.hasValue &&
            ((_schemeMode == 'best' && _schemeId != best?.id) ||
                (_schemeMode == 'specific' &&
                    _schemeId != null &&
                    !available.any((scheme) => scheme.id == _schemeId)))) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted) return;
            setState(() {
              _schemeMode = 'best';
              _schemeId = best?.id;
            });
          });
        }
        return _ConfirmStep(
          chemist: _chemist!,
          items: _items.where((item) => item.isComplete).toList(),
          notes: _notesCtrl,
          onNotesChanged: () => setState(() {}),
          stockistId: _stockistId,
          stockistName: _stockistName,
          customLines: _customLines,
          onStockistChanged: (party) => setState(() {
            _stockistId = '${party['id']}';
            _stockistName = '${party['name']}';
          }),
          deliveryDate: _deliveryDate,
          onDeliveryDateChanged: (d) => setState(() => _deliveryDate = d),
          schemes: schemes,
          schemeId: _schemeId,
          schemeAutomatic: _schemeMode == 'best',
          onSchemeChanged: (id) => setState(() {
            _schemeId = id;
            _schemeMode = 'specific';
          }),
          error: _error,
        );
    }
  }

  Widget _footer(BuildContext context) {
    final canNext = switch (_step) {
      0 => _chemist != null,
      // Bulk selection may deliberately leave blank quantity rows. Only rows
      // with a positive quantity enter the order.
      1 => _items.any((i) => i.isComplete) || _customLines.isNotEmpty,
      _ => true,
    };

    final baseTotal =
        _items.fold<double>(0.0, (sum, item) => sum + item.lineTotal);
    final selectedScheme = (_applicableSchemes.valueOrNull ?? const <Scheme>[])
        .where((scheme) => scheme.id == _schemeId)
        .firstOrNull;
    final totalValue =
        (baseTotal - (selectedScheme?.payableSavings ?? 0)).clamp(0, double.infinity);
    final totalQty = _items.fold<int>(0, (sum, item) => sum + item.quantity) +
        _customLines.fold<int>(
            0, (sum, item) => sum + (item['quantity'] as num).toInt());

    return Container(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        border: Border(
          top: BorderSide(
            color: Theme.of(context).dividerColor,
          ),
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_items.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.sm),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    'Priced subtotal ($totalQty items):',
                    style: AppTextStyles.labelMd.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                  Text(
                    '₹${NumberFormat('#,##0.00').format(totalValue)}',
                    style: AppTextStyles.headingLg.copyWith(
                      color: AppColors.sales500,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ],
              ),
            ),
          Row(
            children: [
              if (_step > 0)
                PrButton('Back',
                    variant: PrButtonVariant.secondary,
                    onPressed: () => setState(() => _step--)),
              const Spacer(),
              if (_step < 2)
                PrButton('Next',
                    onPressed: canNext ? () => setState(() => _step++) : null)
              else
                PrButton(_isEdit ? 'Save changes' : 'Place Order',
                    loading: _saving, onPressed: _submit),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _submit() async {
    final chemist = _chemist;
    if (chemist == null) return;
    ref.invalidate(productsProvider(''));
    try {
      await ref.read(productsProvider('').future);
    } catch (_) {
      // The API still performs the authoritative stock check on submission.
    }
    if (!mounted) return;
    setState(() {
      _saving = true;
      _error = null;
    });

    final items = _items
        .where((d) => d.isComplete)
        .map((d) => PobLineItem(
              productId: d.productId,
              productName: d.productName,
              units: d.units,
              quantity: d.quantity,
              ptr: d.ptr,
              discount: d.discount,
              freeQty: d.freeQty,
            ))
        .toList();

    try {
      final api = ref.read(pobApiProvider);
      final notes = _notesCtrl.text.trim();
      final result = _isEdit
          ? await api.update(
              widget.initial!.id,
              chemistId: chemist.id,
              customerType: _customerType,
              customLines: _customLines,
              items: items,
              stockistId: _stockistId,
              schemeMode: _schemeMode,
              schemeId: _schemeId,
              notes: notes,
              deliveryDate: _deliveryDate,
            )
          : await api.create(
              replacesOrderId: widget.initial?.status == 'cancelled'
                  ? widget.initial!.id
                  : null,
              sourceVisitId: widget.sourceVisitId,
              chemistId: chemist.id,
              customerType: _customerType,
              customLines: _customLines,
              items: items,
              stockistId: _stockistId,
              schemeMode: _schemeMode,
              schemeId: _schemeId,
              notes: notes,
              deliveryDate: _deliveryDate,
            );
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        ref.invalidate(productsProvider(''));
        widget.onSaved?.call();
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = 'The order could not be saved. Try again.');
      }
    } on OrderDraftQueued {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text(
              'Waiting to sync. This draft is saved on this device and the best eligible offer will be applied during sync. Check Sync issues for any blocked submission.')));
      Navigator.of(context).pop(true);
    } on DioException catch (error) {
      if (!mounted) return;
      final data = error.response?.data;
      final code = data is Map ? data['error']?.toString() : null;
      setState(() {
        _saving = false;
        _error = switch (error.response?.statusCode) {
          // The API auto-picks a stockist from the chemist's territory and
          // fails this way when it cannot — so the fix is to choose one.
          422 when code == 'no_stockist' =>
            'No stockist serves this chemist\'s territory. Choose one below.',
          422 => (data is Map ? data['message']?.toString() : null) ??
              code ??
              'The order was rejected. Check the details.',
          403 => 'You do not have permission to save this order.',
          400 => 'Some details were rejected. Check quantities and rates.',
          _ => 'Could not save the order. Try again.',
        };
      });
    }
  }
}

class _LineItemDraft {
  ProductUnits units = const ProductUnits();
  String productId = '';
  String productName = '';
  int quantity = 0;
  double ptr = 0;
  double discount = 0;
  int freeQty = 0;

  /// A line is only sendable once a real product has been chosen. The old form
  /// had no product picker at all — it took a typed name and posted the literal
  /// string `'unknown'` as the productId, which the API rejected every time.
  bool get isComplete => productId.isNotEmpty && quantity > 0 && ptr > 0;

  double get lineTotal => quantity * ptr * (1 - discount / 100);
}

/// Order lines.
///
/// Products are chosen together from the catalogue, then rendered as a compact
/// order pad. Each line keeps only quantity/discount inputs; PTR is read-only.
class _ProductsStep extends ConsumerWidget {
  const _ProductsStep(
      {required this.items,
      required this.horizontalController,
      required this.onSelect,
      required this.onRemove,
      required this.onChanged});
  final List<_LineItemDraft> items;
  final ScrollController horizontalController;
  final Future<void> Function() onSelect;
  final void Function(int) onRemove;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final products =
        ref.watch(productsProvider('')).valueOrNull ?? const <ProductSummary>[];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text('Add Products', style: AppTextStyles.headingMd),
        const SizedBox(height: AppSpacing.md),
        if (products.isEmpty)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.md),
            child: Text(
              'Loading the product catalogue…',
              style: AppTextStyles.bodySm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
          ),
        FilledButton.icon(
          onPressed: products.isEmpty ? null : onSelect,
          icon: const Icon(Icons.playlist_add_check),
          label: Text(items.isEmpty
              ? 'Select products'
              : 'Change products (${items.length} selected)'),
        ),
        if (items.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: Text(
              'Only products with a quantity above zero are included in the order.',
              style: AppTextStyles.labelSm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
          ),
        if (items.isNotEmpty)
          SingleChildScrollView(
            controller: horizontalController,
            scrollDirection: Axis.horizontal,
            child: SizedBox(
              width: 800,
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                const _SecondaryOrderGridHeader(),
                for (var i = 0; i < items.length; i++)
                  _SecondaryOrderGridLine(
                    line: items[i],
                    products: products,
                    onRemove: () => onRemove(i),
                    onChanged: onChanged,
                  ),
              ]),
            ),
          ),
      ],
    );
  }
}

class _SecondaryOrderGridHeader extends StatelessWidget {
  const _SecondaryOrderGridHeader();

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        child: Row(children: [
          const SizedBox(width: 220, child: Text('PRODUCT')),
          const SizedBox(width: 8),
          const SizedBox(width: 90, child: Text('PTR RATE')),
          const SizedBox(width: 8),
          const SizedBox(width: 80, child: Text('QTY')),
          const SizedBox(width: 8),
          Semantics(
              label: 'Discount percentage',
              child: const SizedBox(
                  width: 100, child: Text('DISC. %', maxLines: 1))),
          const SizedBox(width: 8),
          const SizedBox(width: 80, child: Text('FREE QTY')),
          const SizedBox(width: 8),
          const SizedBox(width: 120, child: Text('NET AMOUNT')),
          const SizedBox(width: 56),
        ]),
      );
}

class _SecondaryOrderGridLine extends StatelessWidget {
  const _SecondaryOrderGridLine(
      {required this.line,
      required this.products,
      required this.onRemove,
      required this.onChanged});
  final _LineItemDraft line;
  final List<ProductSummary> products;
  final VoidCallback onRemove;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final selected = products.where((p) => p.id == line.productId).firstOrNull;
    const decoration = InputDecoration(
        isDense: true,
        contentPadding: EdgeInsets.symmetric(horizontal: 10, vertical: 11));
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
      decoration: BoxDecoration(
          border: Border(
              bottom: BorderSide(color: Theme.of(context).dividerColor))),
      child: Row(children: [
        SizedBox(
            width: 220,
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(line.productName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.labelMd),
                  Text('Quantity (${line.units.plural}) · Rate per ${line.units.singular}',style:AppTextStyles.labelSm.copyWith(color:muted)),
                  if (line.units.contents.isNotEmpty) Text(line.units.contents,style:AppTextStyles.labelSm.copyWith(color:muted)),
                  if (selected != null)
                    Text(
                        '${selected.category} · MRP ${selected.mrp?.toStringAsFixed(2) ?? '—'}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.labelSm.copyWith(color: muted)),
                ])),
        const SizedBox(width: 8),
        SizedBox(
            width: 90,
            child: Text(line.ptr.toStringAsFixed(2),
                style: AppTextStyles.labelMd)),
        const SizedBox(width: 8),
        SizedBox(
            width: 80,
            child: TextFormField(
                key: ValueKey('grid_qty_${line.productId}'),
                initialValue: line.quantity == 0 ? '' : '${line.quantity}',
                decoration: decoration,
                keyboardType: TextInputType.number,
                textInputAction: TextInputAction.next,
                onChanged: (v) {
                  line.quantity = int.tryParse(v) ?? 0;
                  onChanged();
                })),
        const SizedBox(width: 8),
        SizedBox(
            width: 100,
            child: TextFormField(
                key: ValueKey('grid_discount_${line.productId}'),
                initialValue: line.discount == 0 ? '' : '${line.discount}',
                decoration: decoration,
                keyboardType:
                    const TextInputType.numberWithOptions(decimal: true),
                textInputAction: TextInputAction.next,
                onChanged: (v) {
                  line.discount = double.tryParse(v) ?? 0;
                  onChanged();
                })),
        const SizedBox(width: 8),
        SizedBox(
            width: 80,
            child: TextFormField(
                key: ValueKey('grid_free_${line.productId}'),
                initialValue: line.freeQty == 0 ? '' : '${line.freeQty}',
                decoration: decoration,
                keyboardType: TextInputType.number,
                textInputAction: TextInputAction.done,
                onChanged: (v) {
                  line.freeQty = int.tryParse(v) ?? 0;
                  onChanged();
                })),
        const SizedBox(width: 8),
        SizedBox(
            width: 120,
            child: Text(
                line.quantity > 0
                    ? '₹${NumberFormat('#,##0.00').format(line.lineTotal)}'
                    : '—',
                textAlign: TextAlign.right,
                style: AppTextStyles.labelMd.copyWith(
                    color: line.quantity > 0 ? AppColors.sales500 : muted))),
        const SizedBox(width: 8),
        SizedBox(
            width: 48,
            child: IconButton(
                icon: const Icon(Icons.remove_circle_outline,
                    color: AppColors.danger),
                tooltip: 'Remove line',
                onPressed: onRemove)),
      ]),
    );
  }
}

// Kept temporarily for compatibility with older embedded order-form builders.
// ignore: unused_element
class _LineCard extends StatelessWidget {
  const _LineCard({
    required this.line,
    required this.products,
    required this.onRemove,
    required this.onChanged,
  });

  final _LineItemDraft line;
  final List<ProductSummary> products;
  final VoidCallback onRemove;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final selected = products.where((p) => p.id == line.productId).firstOrNull;

    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(line.productName, style: AppTextStyles.headingSm),
                      if (selected != null)
                        Text(
                            '${selected.category} · MRP ${selected.mrp?.toStringAsFixed(2) ?? '—'}',
                            style:
                                AppTextStyles.labelSm.copyWith(color: muted)),
                    ],
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.remove_circle_outline,
                      color: AppColors.danger),
                  tooltip: 'Remove line',
                  onPressed: onRemove,
                ),
              ],
            ),
            if (selected != null)
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                      'PTR ${line.ptr.toStringAsFixed(2)} · fixed master price',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                ),
              ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: TextFormField(
                    key: ValueKey('qty_${line.productId}'),
                    initialValue:
                        line.quantity == 0 ? '' : line.quantity.toString(),
                    decoration:
                        const InputDecoration(labelText: 'Qty', isDense: true),
                    keyboardType: TextInputType.number,
                    textInputAction: TextInputAction.next,
                    onChanged: (v) {
                      // The API requires a positive integer, so an empty or
                      // zero box would 400 rather than silently mean one.
                      line.quantity = int.tryParse(v) ?? 0;
                      onChanged();
                    },
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: TextFormField(
                    initialValue:
                        line.discount == 0 ? '' : line.discount.toString(),
                    decoration: const InputDecoration(
                        labelText: 'Discount %', isDense: true),
                    keyboardType:
                        const TextInputType.numberWithOptions(decimal: true),
                    textInputAction: TextInputAction.next,
                    onChanged: (v) {
                      line.discount = double.tryParse(v) ?? 0;
                      onChanged();
                    },
                  ),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Expanded(
                  child: TextFormField(
                    initialValue:
                        line.freeQty == 0 ? '' : line.freeQty.toString(),
                    decoration: const InputDecoration(
                        labelText: 'Free qty (optional)', isDense: true),
                    keyboardType: TextInputType.number,
                    onChanged: (v) {
                      line.freeQty = int.tryParse(v) ?? 0;
                      onChanged();
                    },
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Align(
                    alignment: Alignment.centerRight,
                    child: Text(
                      line.quantity > 0
                          ? '₹${NumberFormat('#,##0.00').format(line.lineTotal)}'
                          : 'Enter quantity',
                      style: AppTextStyles.labelMd.copyWith(
                        color: line.quantity > 0 ? AppColors.sales500 : muted,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Picks the scheme to apply, from what the server says is eligible.
///
/// Eligibility is deliberately the server's answer rather than a client-side
/// filter over every scheme: the rules (date window, active flag, order/line
/// thresholds, product scope, chemist tier, primary-vs-secondary) live with the
/// scheme definition, and `POST /secondary-orders` enforces exactly the same
/// set. Anything offered here will save; anything not offered would be refused.
class _SchemePicker extends ConsumerWidget {
  const _SchemePicker({
    required this.schemes,
    required this.selectedId,
    required this.automatic,
    required this.onChanged,
  });

  final AsyncValue<List<Scheme>> schemes;
  final String? selectedId;
  final bool automatic;
  final ValueChanged<String?> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final available = schemes.valueOrNull ?? const <Scheme>[];
    final selected = available.where((s) => s.id == selectedId).firstOrNull;

    if (schemes.isLoading && available.isEmpty) {
      return Row(children: [
        const SizedBox.square(
            dimension: 14, child: CircularProgressIndicator(strokeWidth: 2)),
        const SizedBox(width: AppSpacing.sm),
        Text('Checking for schemes…',
            style: AppTextStyles.labelSm.copyWith(color: muted)),
      ]);
    }

    if (schemes.hasError) {
      return Row(children: [
        const Expanded(
            child: Text(
                'Offers could not be checked. The best eligible offer will still be applied when this order syncs.')),
        TextButton(
            onPressed: () => ref.invalidate(applicableSchemesProvider),
            child: const Text('Retry')),
      ]);
    }

    if (available.isEmpty) {
      // Said rather than hidden. An absent picker reads as "this app has no
      // schemes"; this reads as "none of yours fits this order", which is a
      // different thing and the rep can act on it.
      return Row(children: [
        Icon(Icons.local_offer_outlined, size: 14, color: muted),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          child: Text(
            'No scheme applies to this order.',
            style: AppTextStyles.labelSm.copyWith(color: muted),
          ),
        ),
      ]);
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _PobPickerField(
          label: 'Scheme',
          value: selected?.name,
          placeholder: '${available.length} eligible offer(s)',
          onTap: () async {
            final picked = await showModalBottomSheet<Object?>(
              context: context,
              useRootNavigator: true,
              isScrollControlled: true,
              useSafeArea: true,
              builder: (_) => _PobOptionSheet<Scheme>(
                title: 'Apply a scheme',
                options: available,
                labelOf: (s) => s.name,
                idOf: (s) => s.id,
                // The one-liner is what tells a rep whether this is the right
                // scheme; the name alone rarely does.
                subtitleOf: (s) => s.summary,
                allowClear: false,
              ),
            );
            if (picked != _pobUnset) onChanged(picked as String?);
          },
        ),
        if (selected != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Row(
              children: [
                const Icon(Icons.local_offer,
                    size: 13, color: AppColors.sales500),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(
                    selected.summary,
                    style: AppTextStyles.labelSm
                        .copyWith(color: AppColors.sales600),
                  ),
                ),
              ],
            ),
          ),
        if (selected != null)
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Text(
              '${automatic ? 'Best offer applied automatically. ' : 'Alternative eligible offer selected. '}Invoice savings ₹${selected.payableSavings.toStringAsFixed(2)}${selected.freeGoodsValue > 0 ? ' · Free goods value ₹${selected.freeGoodsValue.toStringAsFixed(2)}' : ''}',
              style: AppTextStyles.labelSm.copyWith(color: muted),
            ),
          ),
      ],
    );
  }
}

class _ConfirmStep extends ConsumerWidget {
  const _ConfirmStep({
    this.stockistName,
    this.customLines = const [],
    required this.chemist,
    required this.items,
    required this.notes,
    required this.onNotesChanged,
    required this.stockistId,
    required this.onStockistChanged,
    required this.deliveryDate,
    required this.onDeliveryDateChanged,
    required this.schemes,
    required this.schemeId,
    required this.schemeAutomatic,
    required this.onSchemeChanged,
    this.error,
  });

  final Chemist chemist;
  final List<_LineItemDraft> items;
  final TextEditingController notes;
  final VoidCallback onNotesChanged;
  final String? stockistId;
  final ValueChanged<Map<String, dynamic>> onStockistChanged;
  final String? stockistName;
  final List<Map<String, dynamic>> customLines;
  final DateTime? deliveryDate;
  final ValueChanged<DateTime?> onDeliveryDateChanged;
  final AsyncValue<List<Scheme>> schemes;
  final String? schemeId;
  final bool schemeAutomatic;
  final ValueChanged<String?> onSchemeChanged;
  final String? error;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final selectedScheme = (schemes.valueOrNull ?? const <Scheme>[])
        .where((scheme) => scheme.id == schemeId)
        .firstOrNull;
    final baseTotal = items.fold<double>(0, (s, i) => s + i.lineTotal);
    final total =
        (baseTotal - (selectedScheme?.payableSavings ?? 0)).clamp(0, double.infinity);
    final freeUnits = items.fold<int>(0, (sum, item) {
      final schemeFree = selectedScheme?.linePreviews
              .where((preview) => preview.productId == item.productId)
              .firstOrNull
              ?.freeQty ??
          0;
      return sum + (schemeFree > 0 ? schemeFree : item.freeQty);
    });
    final stockists = ref.watch(stockistOptionsProvider).valueOrNull ??
        const <StockistOption>[];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Text('Confirm Order', style: AppTextStyles.headingMd),
        if (customLines.isNotEmpty) ...[
          Text(
              '${customLines.length} custom product(s) awaiting a Stockist quote. The priced subtotal is not the final order value.'),
          ...customLines.map((line) => Text(
              '${line['name']} (${line['pack']}) · Qty ${line['quantity']} · To be confirmed by stockist')),
        ],
        const SizedBox(height: AppSpacing.md),
        PrCard(
          elevated: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(chemist.name, style: AppTextStyles.headingMd),
              if (chemist.city != null)
                Text(chemist.city!,
                    style: AppTextStyles.bodySm.copyWith(color: muted)),
              const Divider(height: AppSpacing.xl),
              for (final item in items)
                Padding(
                  padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                          child: Text(item.productName,
                              style: AppTextStyles.bodyMd)),
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: [
                          Text(
                              '${item.units.quantity(item.quantity)} × ₹${item.ptr.toStringAsFixed(2)} per ${item.units.singular}',
                              style:
                                  AppTextStyles.bodySm.copyWith(color: muted)),
                          if (item.freeQty > 0)
                            Text('+${item.freeQty} free',
                                style: AppTextStyles.labelSm
                                    .copyWith(color: AppColors.success)),
                          if (item.discount > 0)
                            Text('−${item.discount.toStringAsFixed(0)}%',
                                style: AppTextStyles.labelSm
                                    .copyWith(color: muted)),
                          if (selectedScheme != null)
                            Builder(builder: (_) {
                              final benefit = selectedScheme.linePreviews
                                  .where((preview) => preview.productId == item.productId)
                                  .firstOrNull;
                              if (benefit == null ||
                                  (benefit.schemeDiscount <= 0 && benefit.freeQty <= 0)) {
                                return const SizedBox.shrink();
                              }
                              return Text(
                                  '${benefit.schemeDiscount > 0 ? 'Scheme −${benefit.schemeDiscount.toStringAsFixed(0)}%' : ''}${benefit.schemeDiscount > 0 && benefit.freeQty > 0 ? ' · ' : ''}${benefit.freeQty > 0 ? '+${benefit.freeQty} free' : ''}',
                                  style: AppTextStyles.labelSm
                                      .copyWith(color: AppColors.success));
                            }),
                        ],
                      ),
                    ],
                  ),
                ),
              const Divider(height: AppSpacing.xl),
              Row(
                children: [
                  Expanded(
                      child: Text(
                          customLines.isEmpty ? 'Total' : 'Priced subtotal',
                          style: AppTextStyles.headingMd)),
                  Text('₹${NumberFormat('#,##0.00').format(total)}',
                      style: AppTextStyles.headingMd
                          .copyWith(color: AppColors.sales500)),
                ],
              ),
              // GST is computed server-side from each product, so the figure
              // here is the pre-tax value — saying so avoids it reading as the
              // invoice total.
              Text('GST is added by the server on top of this value.',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
              if (freeUnits > 0)
                Text(
                    '$freeUnits free unit${freeUnits == 1 ? '' : 's'} included, not charged.',
                    style: AppTextStyles.labelSm.copyWith(color: muted)),
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        _SchemePicker(
          schemes: schemes,
          selectedId: schemeId,
          automatic: schemeAutomatic,
          onChanged: onSchemeChanged,
        ),
        const SizedBox(height: AppSpacing.md),
        // Optional: left blank, the API picks the stockist serving the
        // chemist's territory. It is only mandatory when that lookup fails.
        //
        // Searchable rather than a dropdown menu, for the same reason as the
        // product field: a distributor-heavy tenant carries hundreds, and
        // scrolling a menu past all of them is the slowest part of the form.
        _PobPickerField(
          label: 'Stockist',
          value: stockistName ??
              stockists.where((s) => s.id == stockistId).firstOrNull?.label,
          // "Automatic" is the real default here, not an absent value — the
          // API resolves one from the chemist's territory.
          placeholder:
              stockistId == null ? 'Select Stockist' : 'Selected Stockist',
          onTap: () async {
            final picked = await pickOrderParty(context, 'stockist',
                territoryId: chemist.territoryId);
            if (picked != null) onStockistChanged(picked);
          },
        ),
        const SizedBox(height: AppSpacing.md),
        InputDecorator(
          decoration: const InputDecoration(labelText: 'Expected delivery'),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  deliveryDate == null
                      ? 'Not set'
                      : DateFormat('d MMM yyyy').format(deliveryDate!),
                  style: AppTextStyles.bodyMd.copyWith(
                    color: deliveryDate == null ? muted : null,
                  ),
                ),
              ),
              if (deliveryDate != null)
                IconButton(
                  icon: const Icon(Icons.clear, size: 18),
                  tooltip: 'Clear delivery date',
                  onPressed: () => onDeliveryDateChanged(null),
                ),
              TextButton(
                onPressed: () async {
                  final now = DateTime.now();
                  final picked = await showDatePicker(
                    context: context,
                    initialDate: deliveryDate ?? now,
                    // Web sets `min` to the order date; a delivery cannot be
                    // scheduled before the order exists.
                    firstDate: now,
                    lastDate: now.add(const Duration(days: 365)),
                  );
                  if (picked != null) onDeliveryDateChanged(picked);
                },
                child: const Text('Pick'),
              ),
            ],
          ),
        ),
        const SizedBox(height: AppSpacing.md),
        TextField(
          controller: notes,
          decoration: const InputDecoration(labelText: 'Notes (optional)'),
          maxLines: 2,
          onChanged: (_) => onNotesChanged(),
        ),
        if (error != null) ...[
          const SizedBox(height: AppSpacing.md),
          Text(error!,
              style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
        ],
      ],
    );
  }
}

/// Read-only view of a saved order, including everything the list row cannot
/// show: stockist, invoice number, scheme, GST, free goods and cancel reason.
class _PobDetailSheet extends StatelessWidget {
  const _PobDetailSheet({required this.order});
  final PobOrder order;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final currency = NumberFormat('#,##0.00');

    Widget row(String label, String value) => Padding(
          padding: const EdgeInsets.only(bottom: AppSpacing.sm),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(
                  width: 120,
                  child: Text(label,
                      style: AppTextStyles.labelMd.copyWith(color: muted))),
              Expanded(child: Text(value, style: AppTextStyles.bodyMd)),
            ],
          ),
        );

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.7,
      maxChildSize: 0.95,
      builder: (context, controller) => Material(
        color: Theme.of(context).colorScheme.surface,
        borderRadius:
            const BorderRadius.vertical(top: Radius.circular(AppRadius.xxl)),
        clipBehavior: Clip.antiAlias,
        child: ListView(
          controller: controller,
          padding:
              EdgeInsets.fromLTRB(20, 12, 20, 20 + sheetBottomInset(context)),
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                decoration: BoxDecoration(
                  color: Theme.of(context).dividerColor,
                  borderRadius: BorderRadius.circular(AppRadius.full),
                ),
              ),
            ),
            Text(order.chemistName, style: AppTextStyles.headingLg),
            Text(_humanizeStatus(order.customerType)),
            for (final line in order.customLines)
              Text(
                  '${line['name']} (${line['pack']}) · ${line['quantity']} · To be confirmed by stockist'),
            if (order.customLines.isNotEmpty)
              const Text('Amounts shown are the priced subtotal only.'),
            const SizedBox(height: AppSpacing.md),
            row('Status', _humanizeStatus(order.status)),
            row('Order date', DateFormat('d MMM yyyy').format(order.orderDate)),
            if (order.deliveryDate != null)
              row('Delivery',
                  DateFormat('d MMM yyyy').format(order.deliveryDate!)),
            if (order.stockistName != null)
              row('Stockist', order.stockistName!),
            if (order.repName != null) row('Rep', order.repName!),
            if (order.invoiceNo != null) row('Invoice no.', order.invoiceNo!),
            if (order.schemeName != null)
              row('Scheme',
                  '${order.schemeName}${order.schemeVersion == null ? '' : ' · v${order.schemeVersion}'}'),
            if (order.schemeName != null &&
                (order.schemePayableSavings > 0 ||
                    order.schemeFreeGoodsValue > 0))
              row('Offer benefit',
                  '₹${NumberFormat('#,##0.00').format(order.schemePayableSavings)} invoice savings${order.schemeFreeGoodsValue > 0 ? ' · ₹${NumberFormat('#,##0.00').format(order.schemeFreeGoodsValue)} free goods' : ''}'),
            if (order.cancelReason != null)
              row('Cancelled', order.cancelReason!),
            if (order.notes != null && order.notes!.isNotEmpty)
              row('Notes', order.notes!),
            const Divider(height: AppSpacing.xl),
            const Text('Items', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            for (final item in order.items)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                        child: Text(item.productName,
                            style: AppTextStyles.bodyMd)),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text('${item.units.quantity(item.quantity)} × ₹${currency.format(item.ptr)} per ${item.units.singular}',
                            style: AppTextStyles.bodySm.copyWith(color: muted)),
                        if (item.freeQty > 0)
                          Text('+${item.freeQty} free',
                              style: AppTextStyles.labelSm
                                  .copyWith(color: AppColors.success)),
                        if (item.schemeDiscount > 0)
                          Text(
                              'scheme −${item.schemeDiscount.toStringAsFixed(0)}%',
                              style: AppTextStyles.labelSm
                                  .copyWith(color: AppColors.success)),
                        Text('₹${currency.format(item.lineTotal)}',
                            style: AppTextStyles.labelMd),
                      ],
                    ),
                  ],
                ),
              ),
            const Divider(height: AppSpacing.xl),
            row('Value', '₹${currency.format(order.total)}'),
            if (order.totalGst != null)
              row('GST', '₹${currency.format(order.totalGst!)}'),
            if (order.totalGst != null)
              row('Total with GST',
                  '₹${currency.format(order.total + order.totalGst!)}'),
          ],
        ),
      ),
    );
  }
}
