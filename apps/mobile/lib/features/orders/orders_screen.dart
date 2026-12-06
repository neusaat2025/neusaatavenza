import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import '../../core/api/order_draft_writer.dart';
import 'order_party_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/doctor_inventory_api.dart';
import '../../core/api/api_failure.dart';
import '../../core/api/order_otp_api.dart';
import '../../core/api/orders_api.dart';
import '../../core/models/product_units.dart';
import '../../core/api/schemes_api.dart';
import 'order_confirmation_sheet.dart';
import 'order_share.dart';
import 'order_fulfilment_screen.dart';
import '../../core/api/rep_options_api.dart';
import '../../core/api/stockists_api.dart';
import '../../core/branding/tenant_branding.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/pr_filter_chips.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/product_multi_picker_sheet.dart';
import '../../shared/widgets/record_action_sheet.dart';
import '../../shared/widgets/whatsapp_mark.dart';
import '../../shared/widgets/skeleton.dart';

import '../../shared/widgets/unsaved_changes_guard.dart';

final _currency =
    NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final _currency2 =
    NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 2);
final _shortDate = DateFormat('d MMM yy');
final _longDate = DateFormat('d MMM yyyy');

/// Primary orders — MRs booking stock at stockists/distributors.
///
/// This module was list-only on mobile: no create, no edit, no status
/// workflow, no payment recording, and a filter bar limited to whatever the
/// generic module screen offers (a single search box). Every one of those is
/// present on web (apps/web/app/(app)/orders/page.tsx) and is rebuilt here,
/// including the two things easy to miss on a second pass: the credit-limit
/// warning while building an order, and that "Record payment" is gated
/// server-side to manager/admin regardless of the `orders` module permission.
class OrdersScreen extends ConsumerStatefulWidget {
  const OrdersScreen({this.orderId, super.key});
  final String? orderId;

  @override
  ConsumerState<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends ConsumerState<OrdersScreen> {
  OrderFilters _filters = const OrderFilters();
  PaymentStatus? _paymentFilter;
  String _query = '';

  /// True while the catch-up run is gathering what still needs sending.
  bool _loadingPending = false;

  /// Pages already loaded, appended as the list is scrolled.
  ///
  /// Held here rather than in the list sliver because the scroll view lives
  /// here — and because a filter change has to clear it, which the sliver
  /// cannot see.
  final List<Order> _loaded = [];
  int _loadedThrough = 0;
  bool _loadingMore = false;
  bool _openingLinkedOrder = false;

  @override
  void initState() {
    super.initState();
    if (widget.orderId != null) {
      Future<void>.microtask(_openLinkedOrder);
    }
  }

  @override
  void didUpdateWidget(covariant OrdersScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.orderId != null && widget.orderId != oldWidget.orderId) {
      Future<void>.microtask(_openLinkedOrder);
    }
  }

  Future<void> _openLinkedOrder() async {
    final id = widget.orderId;
    if (id == null || id.isEmpty || _openingLinkedOrder || !mounted) return;
    _openingLinkedOrder = true;
    ref.invalidate(orderListProvider);
    ref.invalidate(orderSummaryProvider);
    try {
      final order = await ref.read(ordersApiProvider).byId(id);
      if (!mounted) return;
      if (order == null) {
        showAppSnack(context,
            'This order is no longer available or you no longer have access.',
            error: true);
        return;
      }
      await _openOrderDetail(order);
    } catch (_) {
      if (mounted)
        showAppSnack(
            context, 'Could not open this order. Refresh and try again.',
            error: true);
    } finally {
      _openingLinkedOrder = false;
    }
  }

  /// Any filter change starts the list again. Page 3 of an old result set
  /// describes nothing in a new one.
  void _resetPaging() {
    _loaded.clear();
    _loadedThrough = 0;
  }

  List<Order> _accumulate(OrderPage page, int pageNumber) {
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

  void _loadMore(OrderPage page) {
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

  bool get _hasFilters => !_filters.isEmpty || _paymentFilter != null;

  bool get _canWrite {
    final permissions =
        ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.can('orders', AccessLevel.write);
  }

  /// Recording a payment is not gated by the `orders` module permission at
  /// all — the API hardcodes `requireRole(["admin","super_admin","manager"])`
  /// on `POST /:id/payment` regardless of what the RBAC matrix grants. Web
  /// shows the button to everyone and lets it 403; mobile checks the role up
  /// front instead, consistent with how every other write action here hides
  /// rather than offers something that will fail.
  bool get _canRecordPayment {
    final permissions =
        ref.watch(permissionsProvider).valueOrNull ?? const PermissionState();
    return permissions.isWarehouse ||
        permissions.can('orders', AccessLevel.full);
  }

  /// Share one order's status with its customer.
  ///
  /// WhatsApp first, because that is how these conversations actually happen
  /// and it is one tap; the system sheet is offered alongside for SMS, email or
  /// anything else installed. If WhatsApp is not on the device the sheet takes
  /// over rather than leaving a dead button.
  /// The name a customer-facing message is signed with.
  ///
  /// The tenant's own name, not the product's: a stockist reading "Thank you,
  /// Neusaat Avenza" has no idea who wrote to them. Null while branding is still
  /// loading, in which case the message simply ends at "Thank you" rather than
  /// blocking the share on a request the rep did not ask for.
  String? get _companyName =>
      ref.read(tenantBrandingProvider).valueOrNull?.companyName;

  Future<void> _shareOrder(Order order) async {
    final phone = normalisePhone(order.stockistPhone);
    final message = composeOrderMessage(order, companyName: _companyName);

    final route = await showModalBottomSheet<ShareRoute>(
      context: context,
      useRootNavigator: true,
      showDragHandle: true,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              title: Text('Update ${order.stockistName}',
                  style: AppTextStyles.headingSm),
              subtitle:
                  Text('Order ${orderRef(order)} · ${order.status.label}'),
            ),
            if (phone != null)
              ListTile(
                leading: const WhatsAppMark(size: 26),
                title: const Text('WhatsApp'),
                subtitle: Text(order.stockistPhone!),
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
        await shareViaSystemSheet(message, subject: 'Order ${orderRef(order)}');
      }
    } else {
      await shareViaSystemSheet(message, subject: 'Order ${orderRef(order)}');
    }

    if (!mounted) return;

    // Confirmed, never assumed. Neither route reports whether send was pressed,
    // and a ledger that records unsent messages is worse than no ledger.
    final sent = await confirmSent(context, customerName: order.stockistName);
    if (!sent || !mounted) return;

    try {
      await ref.read(ordersApiProvider).markShared(order.id);
      if (!mounted) return;
      ref.invalidate(orderListProvider);
      showAppSnack(context, '${order.stockistName} marked as updated');
    } catch (e) {
      if (mounted) {
        showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
      }
    }
  }

  /// Work through everyone owed an update, one customer at a time.
  ///
  /// Grouped by customer rather than by order: a distributor with four open
  /// orders should get one message listing all four, not four notifications.
  /// That is fewer taps for the rep and a more useful read for the customer.
  ///
  /// Sequential by necessity — Android will only foreground one share at a
  /// time — so each customer is confirmed before moving to the next, and the
  /// rep can stop part-way with everything already sent still recorded.
  Future<void> _shareAllPending() async {
    // Everything matching the current filters, not just the visible page: a rep
    // with four pages of orders would otherwise "update all" and silently leave
    // three pages untouched.
    setState(() => _loadingPending = true);
    ({List<Order> orders, bool truncated}) fetched;
    try {
      fetched = await ref.read(ordersApiProvider).pendingShare(
            status: _filters.status,
            stockistId: _filters.stockistId,
            repId: _filters.repId,
            from: _filters.from,
            to: _filters.to,
            q: _filters.q,
          );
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
      showAppSnack(context, 'Every customer is up to date');
      return;
    }

    final byCustomer = <String, List<Order>>{};
    for (final o in pending) {
      byCustomer.putIfAbsent(o.stockistId, () => []).add(o);
    }

    final proceed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text('Update ${byCustomer.length} customer'
            '${byCustomer.length == 1 ? '' : 's'}?'),
        content: Text(
          'WhatsApp opens once per customer, covering all their pending orders '
          '(${pending.length} in total). You confirm each one after sending.'
          // Said plainly rather than quietly stopping: a rep who thinks the run
          // was complete will not come back for the rest.
          '${fetched.truncated ? '\n\nMore remain beyond this batch — run it again afterwards.' : ''}',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Start'),
          ),
        ],
      ),
    );
    if (proceed != true || !mounted) return;

    var sentCount = 0;
    for (final entry in byCustomer.entries) {
      if (!mounted) return;
      final orders = entry.value;
      final first = orders.first;
      final phone = normalisePhone(first.stockistPhone);
      if (phone == null) continue;

      final company = _companyName;
      final message = orders.length == 1
          ? composeOrderMessage(first, companyName: company)
          : composeBulkMessage(orders, companyName: company);

      final opened = await shareViaWhatsApp(phone: phone, message: message);
      if (!mounted) return;
      if (!opened) {
        await shareViaSystemSheet(message, subject: 'Order update');
        if (!mounted) return;
      }

      final sent = await confirmSent(context, customerName: first.stockistName);
      if (!mounted) return;
      if (!sent) continue;

      // Each order in the group is marked, because the digest told the customer
      // about all of them.
      for (final o in orders) {
        try {
          await ref.read(ordersApiProvider).markShared(o.id);
          sentCount++;
        } catch (_) {
          // One failure must not abandon the rest of the run; the order simply
          // stays on the pending list to be retried.
        }
      }
    }

    if (!mounted) return;
    ref.invalidate(orderListProvider);
    showAppSnack(
        context,
        sentCount == 0
            ? 'Nothing was marked as sent'
            : '$sentCount order${sentCount == 1 ? '' : 's'} marked as updated');
  }

  void _clearFilters() {
    setState(() {
      _filters = const OrderFilters();
      _paymentFilter = null;
      _query = '';
      _resetPaging();
    });
  }

  @override
  Widget build(BuildContext context) {
    final summary = ref.watch(orderSummaryProvider);
    final canWrite = _canWrite;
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
      floatingActionButton: canWrite
          ? FloatingActionButton.extended(
              onPressed: () => _openForm(),
              icon: const Icon(Icons.add_rounded),
              label: const Text('New order'),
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
          ref.invalidate(orderSummaryProvider);
          ref.invalidate(orderListProvider);
        },
        child: NotificationListener<ScrollNotification>(
          onNotification: (n) {
            final page = ref.read(orderListProvider(_filters)).valueOrNull;
            if (page != null &&
                n.metrics.pixels >= n.metrics.maxScrollExtent - 400) {
              _loadMore(page);
            }
            return false;
          },
          child: CustomScrollView(
            slivers: [
              SliverToBoxAdapter(
                child: _OrdersHero(
                  summary: summary,
                  selected: _filters.status,
                  onSelected: (status) => setState(() {
                    _filters = _filters.copyWith(
                      status: () => _filters.status == status ? null : status,
                      page: 1,
                    );
                    _resetPaging();
                  }),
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
                    onToggleFilter: () => setState(() {
                      _filters = _filters.copyWith(
                        needsShare: !_filters.needsShare,
                        page: 1,
                      );
                      _resetPaging();
                    }),
                  ),
                ),
              ),
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(
                    AppSpacing.lg, AppSpacing.md, AppSpacing.lg, AppSpacing.sm),
                sliver: SliverToBoxAdapter(
                  child: _FilterBar(
                    filters: _filters,
                    paymentFilter: _paymentFilter,
                    query: _query,
                    canPickRep: canWrite,
                    hasFilters: _hasFilters,
                    onQueryChanged: (v) => setState(() {
                      _query = v;
                      _filters = _filters.copyWith(
                          q: () => v.isEmpty ? null : v, page: 1);
                      _resetPaging();
                    }),
                    onPaymentChanged: (v) => setState(() {
                      _paymentFilter = v;
                      _filters =
                          _filters.copyWith(paymentStatus: () => v, page: 1);
                      _resetPaging();
                    }),
                    onStockistChanged: (id) => setState(() => _filters =
                        _filters.copyWith(stockistId: () => id, page: 1)),
                    onRepChanged: (id) => setState(() =>
                        _filters = _filters.copyWith(repId: () => id, page: 1)),
                    onFromChanged: (d) => setState(() =>
                        _filters = _filters.copyWith(from: () => d, page: 1)),
                    onToChanged: (d) => setState(() =>
                        _filters = _filters.copyWith(to: () => d, page: 1)),
                    onClear: _clearFilters,
                  ),
                ),
              ),
              _OrderListSliver(
                filters: _filters,
                paymentFilter: _paymentFilter,
                hasFilters: _hasFilters,
                canWrite: canWrite,
                canRecordPayment: _canRecordPayment,
                onCreate: () => _openForm(),
                onOpenActions: (order) =>
                    _openActions(order, canWrite: canWrite),
                onShare: _shareOrder,
                accumulate: (page) => _accumulate(page, _filters.page),
              ),
              const SliverPadding(
                  padding: EdgeInsets.only(bottom: AppSpacing.xxl)),
            ],
          ),
        ),
      ),
    );
  }

  void _openActions(Order order, {required bool canWrite}) {
    RecordActionSheet.show(
      context,
      title: order.stockistName,
      subtitle: [
        if (order.stockistCity != null) order.stockistCity!,
        _shortDate.format(order.orderDate),
      ].join(' · '),
      badge: _StatusChipBadge(order.status),
      actions: [
        if (canWrite && order.status == OrderStatus.cancelled)
          RecordAction(
              icon: Icons.copy_outlined,
              label: 'Copy to new draft',
              onTap: () => _openForm(initial: order)),
        if (order.allowedActions.any({
          'approve',
          'return',
          'reject',
          'allocate',
          'dispatch',
          'deliver'
        }.contains))
          RecordAction(
              icon: Icons.local_shipping_outlined,
              label: 'Approval & shipments',
              onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(
                  builder: (_) => OrderFulfilmentScreen(orderId: order.id)))),
        RecordAction(
          icon: Icons.receipt_long_outlined,
          label: 'View order',
          onTap: () => _openOrderDetail(order),
        ),
        if (order.allowedActions.contains('edit')) ...[
          RecordAction(
            icon: Icons.edit_outlined,
            label: 'Edit order',
            onTap: () => _openForm(initial: order),
          ),
          if (order.paidAmount <= 0)
            RecordAction(
              icon: Icons.delete_outline_rounded,
              label: 'Delete draft',
              destructive: true,
              onTap: () => _confirmDelete(order),
            ),
        ],
        if (order.allowedActions.contains('cancel_draft'))
          RecordAction(
            icon: Icons.block_outlined,
            label: 'Cancel order',
            destructive: true,
            onTap: () => _cancel(order),
          ),
        if (order.allowedActions.contains('request_cancellation'))
          RecordAction(
            icon: Icons.undo_rounded,
            label: 'Request cancellation',
            destructive: true,
            onTap: () => _requestCancellation(order),
          ),
        if (order.allowedActions.contains('record_payment'))
          RecordAction(
            icon: Icons.credit_card_outlined,
            label: 'Record payment',
            onTap: () => _recordPayment(order),
          ),
        if (order.allowedActions.contains('confirm'))
          RecordAction(
            icon: Icons.arrow_forward_rounded,
            label: 'Submit for manager approval',
            onTap: () => _advance(order, OrderStatus.confirmed),
          ),
      ],
    );
  }

  Future<void> _openForm({Order? initial}) async {
    final createsDraft =
        initial == null || initial.status == OrderStatus.cancelled;
    if (initial?.isDraft == true) {
      initial = await _refreshDraftReservation(initial!);
      if (!mounted) return;
    }
    final saveResult = await showAdaptiveOrderWorkspace<String>(
      guarded: true,
      context: context,
      builder: (_) => OrderFormSheet(initial: initial),
    );
    if (saveResult != null) {
      setState(() {
        // A newly created order is deliberately a draft. Take the user to the
        // draft list immediately instead of leaving it hidden by an old
        // status/search/date/page selection and a stale accumulated page.
        _filters = createsDraft
            ? const OrderFilters(status: OrderStatus.draft)
            : _filters.copyWith(page: 1);
        if (createsDraft) {
          _paymentFilter = null;
          _query = '';
        }
        _resetPaging();
      });
      ref.invalidate(orderListProvider);
      ref.invalidate(orderSummaryProvider);
      if (mounted && createsDraft && saveResult == 'saved') {
        showAppSnack(context, 'Draft saved · Stock reserved for 24 hours');
      }
    }
  }

  Future<Order> _refreshDraftReservation(Order order) async {
    try {
      final refreshed =
          await ref.read(ordersApiProvider).refreshDraftReservation(order);
      ref.invalidate(orderListProvider);
      ref.invalidate(orderSummaryProvider);
      return refreshed;
    } catch (error) {
      if (mounted) {
        showAppSnack(
          context,
          'The draft remains saved, but its stock hold could not be renewed. Reduce or remove unavailable items before confirming.',
          error: true,
        );
      }
      return order;
    }
  }

  Future<void> _openOrderDetail(Order order) async {
    final current =
        order.isDraft ? await _refreshDraftReservation(order) : order;
    if (!mounted) return;
    await showAdaptiveSheet<void>(
      context: context,
      builder: (_) => _OrderDetailSheet(order: current),
    );
  }

  Future<void> _advance(Order order, OrderStatus next) async {
    String? invoiceNo;
    if (next == OrderStatus.dispatched) {
      invoiceNo = await _promptInvoice(order, next);
      if (invoiceNo == null) return; // dismissed
    }
    if (!mounted) return;

    // Tried without a code first, and the server says whether one is needed.
    //
    // That decision belongs there: the tenant setting, which transitions are
    // gated, and whether the SMS provider is even usable all live server-side, so
    // a client that decided for itself would be wrong the moment any of them
    // changed — and would either prompt for a code nobody can supply or skip a
    // control an admin switched on.
    try {
      final ok = await ref
          .read(ordersApiProvider)
          .updateStatus(order.id, next, invoiceNo: invoiceNo);
      if (!mounted) return;
      showAppSnack(
          context,
          ok
              ? (next == OrderStatus.confirmed
                  ? 'Order submitted for manager approval'
                  : 'Order marked ${next.label.toLowerCase()}')
              : 'Could not update the order.',
          error: !ok);
      ref.invalidate(orderListProvider);
      ref.invalidate(orderSummaryProvider);
      return;
    } catch (error) {
      if (!mounted) return;
      if (!needsCustomerConfirmation(error)) {
        // Anything else keeps the existing handling, message for message.
        await _run(
          () => ref
              .read(ordersApiProvider)
              .updateStatus(order.id, next, invoiceNo: invoiceNo),
          success: next == OrderStatus.confirmed
              ? 'Order submitted for manager approval'
              : 'Order marked ${next.label.toLowerCase()}',
        );
        return;
      }
    }

    final confirmed = await OrderConfirmationSheet.show(
      context,
      kind: OrderOtpKind.primary,
      orderId: order.id,
      targetStatus: next.wire,
      actionLabel: next == OrderStatus.confirmed
          ? 'Submit for manager approval'
          : 'Mark ${next.label.toLowerCase()}',
      // Rethrows on refusal so the sheet stays open with the server's message
      // and its attempt count, rather than closing on a failure.
      onConfirm: (otp) => ref
          .read(ordersApiProvider)
          .updateStatus(order.id, next, invoiceNo: invoiceNo, otp: otp),
    );
    if (!mounted || !confirmed) return;
    showAppSnack(
        context,
        next == OrderStatus.confirmed
            ? 'Order submitted for manager approval'
            : 'Order marked ${next.label.toLowerCase()}');
    ref.invalidate(orderListProvider);
    ref.invalidate(orderSummaryProvider);
  }

  Future<String?> _promptInvoice(Order order, OrderStatus next) {
    final controller = TextEditingController(text: order.invoiceNo ?? '');
    return showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Mark as ${next.label}'),
        content: TextField(
          controller: controller,
          autofocus: true,
          decoration: const InputDecoration(
              labelText: 'Invoice number', hintText: 'INV-2026-001'),
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, controller.text.trim()),
            child: Text('Mark ${next.label}'),
          ),
        ],
      ),
    );
  }

  Future<void> _cancel(Order order) async {
    final controller = TextEditingController();
    final reason = await showDialog<String>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Text('Cancel order'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '${order.stockistName} · ${_shortDate.format(order.orderDate)} · '
                '${_currency.format(order.grandTotal)}',
                style: AppTextStyles.bodySm,
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: controller,
                autofocus: true,
                maxLines: 3,
                decoration: const InputDecoration(
                  labelText: 'Reason for cancellation *',
                  hintText: 'e.g. Stockist rejected delivery, duplicate order…',
                ),
                onChanged: (_) => setDialogState(() {}),
              ),
            ],
          ),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Go back')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
              onPressed: controller.text.trim().length < 3
                  ? null
                  : () => Navigator.pop(ctx, controller.text.trim()),
              child: const Text('Cancel order'),
            ),
          ],
        ),
      ),
    );
    if (reason == null || !mounted) return;
    await _run(
      () async {
        await ref
            .read(ordersApiProvider)
            .workflowAction(order, 'cancel_draft', reason: reason);
        return true;
      },
      success: 'Order cancelled',
    );
  }

  Future<void> _requestCancellation(Order order) async {
    final controller = TextEditingController();
    final reason = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Request cancellation'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('${order.orderNumber} · ${order.stockistName}',
                style: AppTextStyles.bodySm),
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: controller,
              autofocus: true,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'Reason *',
                hintText: 'Explain why this pending order should be withdrawn',
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Keep order')),
          FilledButton(
            onPressed: () {
              final value = controller.text.trim();
              if (value.isNotEmpty) Navigator.pop(ctx, value);
            },
            child: const Text('Send request'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (reason == null || !mounted) return;
    await _run(
      () async {
        await ref
            .read(ordersApiProvider)
            .workflowAction(order, 'request_cancellation', reason: reason);
        return true;
      },
      success: 'Cancellation request sent to the fulfilment team.',
    );
  }

  Future<void> _confirmDelete(Order order) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete draft order'),
        content: Text(
          'Delete draft order for "${order.stockistName}"? This will be permanently '
          'deleted and cannot be undone.',
        ),
        actions: [
          TextButton(
              onPressed: () => Navigator.of(ctx).pop(false),
              child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    await _run(() => ref.read(ordersApiProvider).delete(order.id),
        success: 'Draft deleted');
  }

  Future<void> _recordPayment(Order order) async {
    final saved = await showModalBottomSheet<bool>(
      enableDrag: false,
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _RecordPaymentSheet(order: order),
    );
    if (saved == true) {
      ref.invalidate(orderListProvider);
      ref.invalidate(orderSummaryProvider);
    }
  }

  Future<void> _run(Future<bool> Function() action,
      {required String success}) async {
    try {
      final ok = await action();
      if (!mounted) return;
      showAppSnack(context, ok ? success : 'Could not update the order.',
          error: !ok);
      ref.invalidate(orderListProvider);
      ref.invalidate(orderSummaryProvider);
    } on DioException catch (error) {
      if (!mounted) return;
      final status = error.response?.statusCode;
      final response = error.response?.data;
      final serverMessage = response is Map
          ? (response['message'] ?? response['error'])?.toString()
          : null;
      showAppSnack(
        context,
        switch (status) {
          403 => 'You do not have permission to make this change.',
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

/// "Three customers are waiting to hear from you", and the way to deal with it.
///
/// Only appears when there is something to act on. A permanent zero-state strip
/// would be one more thing to read past on a screen that already carries a KPI
/// grid and a status pipeline.
class _PendingShareBanner extends ConsumerWidget {
  const _PendingShareBanner({
    required this.filters,
    required this.showingPendingOnly,
    required this.busy,
    required this.onShareAll,
    required this.onToggleFilter,
  });

  final OrderFilters filters;
  final bool showingPendingOnly;
  final bool busy;
  final VoidCallback onShareAll;
  final VoidCallback onToggleFilter;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final page = ref.watch(orderListProvider(filters)).valueOrNull;
    if (page == null) return const SizedBox.shrink();

    final pending = page.items.where((o) => o.awaitingShare).toList();
    if (pending.isEmpty) return const SizedBox.shrink();

    // Customers, not orders: that is the unit of work, because one message
    // covers everything outstanding for a customer.
    final customers = pending.map((o) => o.stockistId).toSet().length;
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
                  // One sentence carrying both figures, because the two used to
                  // sit on separate lines as bare numbers ("4 customers not
                  // updated" over "10 on this page") with nothing saying how
                  // they related to each other.
                  '$customers customer${customers == 1 ? '' : 's'} waiting on '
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
                  // WhatsApp's own colour and mark, because that is the app
                  // this opens. A neutral primary button gave no clue.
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
                      // Natural colours, not a white tint: the asset is a
                      // green bubble with a white handset drawn on top rather
                      // than a punched-out transparent cutout, so tinting the
                      // whole shape to a single colour flattened it to a
                      // blank disc. Left alone, the bubble blends into this
                      // button's own green and the white handset shows
                      // through exactly as intended.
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

/// The header, in the same language as My Day and the Daily Plan.
///
/// This replaced two separate blocks: a 2x2 grid of bordered KPI tiles and,
/// below it, a row of five bordered boxes for the status pipeline. Seven boxed
/// numbers before a single order came into view, each in its own outlined
/// container, none of them ranked against the others.
///
/// One gradient panel instead, ordered the way the question is actually asked:
/// what is the book worth, then how it splits, then the pipeline — which is
/// still the status filter, exactly as web's is. Tapping a stage narrows the
/// list; tapping it again clears it.
class _OrdersHero extends StatelessWidget {
  const _OrdersHero(
      {required this.summary,
      required this.selected,
      required this.onSelected});

  final AsyncValue<OrderSummary> summary;
  final OrderStatus? selected;
  final ValueChanged<OrderStatus> onSelected;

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
            'Order value',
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
            // Said rather than left blank. The old strip returned an empty box
            // on error, so a failed summary looked identical to a tenant with
            // no orders at all.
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
                  icon: Icons.shopping_cart_outlined,
                  label:
                      '${s?.totalOrders ?? 0} order${(s?.totalOrders ?? 0) == 1 ? '' : 's'}',
                ),
                _HeroStat(
                  icon: Icons.calendar_today_outlined,
                  label: '${s?.monthOrders ?? 0} this month',
                ),
                // Only when money is actually owed. A permanent "₹0 outstanding"
                // is a line to read past; a figure that appears when it is
                // non-zero is one worth looking at.
                if ((s?.totalOutstanding ?? 0) > 0)
                  _HeroStat(
                    icon: Icons.credit_card_outlined,
                    label:
                        '${_currency.format(s!.totalOutstanding)} outstanding',
                  ),
              ],
            ),
          const SizedBox(height: AppSpacing.md),
          _StatusPipeline(
            breakdown: s?.statusBreakdown ?? const <OrderStatusCount>[],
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

/// The pipeline, and the status filter — one control, as on web.
///
/// Scrolls horizontally rather than dividing the width five ways: at five
/// equal columns on a phone, "Dispatched" ellipsised and the values under each
/// count were unreadable. A chip sizes to its own contents instead.
class _StatusPipeline extends StatelessWidget {
  const _StatusPipeline({
    required this.breakdown,
    required this.loading,
    required this.selected,
    required this.onSelected,
  });

  final List<OrderStatusCount> breakdown;
  final bool loading;
  final OrderStatus? selected;
  final ValueChanged<OrderStatus> onSelected;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 58,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: EdgeInsets.zero,
        itemCount: OrderStatus.values.length,
        separatorBuilder: (_, __) => const SizedBox(width: AppSpacing.sm),
        itemBuilder: (context, i) {
          final status = OrderStatus.values[i];
          final match = breakdown.where((b) => b.status == status).firstOrNull;
          final isSelected = selected == status;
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
                label: '${status.label}, ${match?.count ?? 0} orders',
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
                        status.label.toUpperCase(),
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
                            loading ? '—' : '${match?.count ?? 0}',
                            style: AppTextStyles.headingSm.copyWith(
                              color: isSelected
                                  ? AppColors.brand600
                                  : Colors.white,
                            ),
                          ),
                          if (match != null && match.value > 0) ...[
                            const SizedBox(width: 5),
                            Text(
                              _currency.format(match.value),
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

class _FilterBar extends ConsumerWidget {
  const _FilterBar({
    required this.filters,
    required this.paymentFilter,
    required this.query,
    required this.canPickRep,
    required this.hasFilters,
    required this.onQueryChanged,
    required this.onPaymentChanged,
    required this.onStockistChanged,
    required this.onRepChanged,
    required this.onFromChanged,
    required this.onToChanged,
    required this.onClear,
  });

  final OrderFilters filters;
  final PaymentStatus? paymentFilter;
  final String query;
  final bool canPickRep;
  final bool hasFilters;
  final ValueChanged<String> onQueryChanged;
  final ValueChanged<PaymentStatus?> onPaymentChanged;
  final ValueChanged<String?> onStockistChanged;
  final ValueChanged<String?> onRepChanged;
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
    final reps = canPickRep
        ? (ref.watch(repOptionsProvider).valueOrNull ?? const <RepOption>[])
        : const <RepOption>[];
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PrSearchField(
          hintText: 'Search stockist, invoice, rep…',
          recentKey: 'orders',
          initialValue: query,
          onChanged: onQueryChanged,
        ),
        const SizedBox(height: AppSpacing.sm),
        PrFilterChips<PaymentStatus>(
          options: [
            const PrFilterOption(value: null, label: 'All payments'),
            for (final status in PaymentStatus.values)
              PrFilterOption(value: status, label: status.label),
          ],
          selected: paymentFilter,
          onSelected: onPaymentChanged,
        ),
        const SizedBox(height: AppSpacing.sm),
        Row(
          children: [
            Expanded(
              child: _PickerField(
                label: 'Stockist',
                value: stockists
                    .where((s) => s.id == filters.stockistId)
                    .firstOrNull
                    ?.label,
                placeholder: 'All stockists',
                onTap: () => _pickStockist(context, stockists),
              ),
            ),
            if (canPickRep) ...[
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: _PickerField(
                  label: 'Rep',
                  value: reps
                      .where((r) => r.id == filters.repId)
                      .firstOrNull
                      ?.name,
                  placeholder: 'All reps',
                  onTap: () => _pickRep(context, reps),
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: AppSpacing.sm),
        Row(
          children: [
            Expanded(
              child: _PickerField(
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
              child: _PickerField(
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

  Future<void> _pickStockist(
      BuildContext context, List<StockistOption> stockists) async {
    final picked = await showModalBottomSheet<String?>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _OptionPickerSheet<StockistOption>(
        title: 'Filter by stockist',
        options: stockists,
        labelOf: (s) => s.label,
        idOf: (s) => s.id,
      ),
    );
    if (picked != _unset) onStockistChanged(picked);
  }

  Future<void> _pickRep(BuildContext context, List<RepOption> reps) async {
    final picked = await showModalBottomSheet<String?>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _OptionPickerSheet<RepOption>(
        title: 'Filter by rep',
        options: reps,
        labelOf: (r) => r.name,
        idOf: (r) => r.id,
      ),
    );
    if (picked != _unset) onRepChanged(picked);
  }
}

/// Sentinel distinguishing "sheet dismissed" (no change) from "All selected"
/// (explicit clear, which is `null`).
const Object _unset = Object();

class _PickerField extends StatelessWidget {
  const _PickerField(
      {required this.label,
      required this.value,
      required this.placeholder,
      required this.onTap});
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

/// A searchable list in a bottom sheet — the one place in this screen a
/// picker needs to scale past a couple of dozen options.
///
/// Two shapes share this: a filter, where "All" clears the filter and the
/// sheet can be dismissed with nothing chosen either way; and a required
/// field in the order form, where there is no "All" and dismissing without a
/// tap must not silently count as a selection. [allowClear] switches between
/// them rather than forking the widget, since the list, the search field and
/// the scrolling behaviour are identical either way.
class _OptionPickerSheet<T> extends StatefulWidget {
  const _OptionPickerSheet({
    required this.title,
    required this.options,
    required this.labelOf,
    required this.idOf,
    this.allowClear = true,
    this.subtitleOf,
    this.trailingBuilder,
    this.emptyLabel = 'Nothing matches that search.',
    super.key,
  });

  final String title;
  final List<T> options;
  final String Function(T) labelOf;
  final String Function(T) idOf;
  final bool allowClear;
  final String? Function(T)? subtitleOf;
  final Widget? Function(BuildContext, T)? trailingBuilder;
  final String emptyLabel;

  @override
  State<_OptionPickerSheet<T>> createState() => _OptionPickerSheetState<T>();
}

class _OptionPickerSheetState<T> extends State<_OptionPickerSheet<T>> {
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
              padding: EdgeInsets.fromLTRB(
                  20, 16, 20, 8 + sheetBottomInset(context) * 0),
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
                            title: const Text('All'),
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

class _OrderListSliver extends ConsumerWidget {
  const _OrderListSliver({
    required this.filters,
    required this.paymentFilter,
    required this.hasFilters,
    required this.canWrite,
    required this.canRecordPayment,
    required this.onCreate,
    required this.onOpenActions,
    required this.onShare,
    required this.accumulate,
  });

  final OrderFilters filters;
  final PaymentStatus? paymentFilter;
  final bool hasFilters;
  final bool canWrite;
  final bool canRecordPayment;
  final VoidCallback onCreate;
  final ValueChanged<Order> onShare;

  /// Folds the freshly-loaded page into everything already scrolled past. The
  /// parent owns that list because the parent owns the scroll view.
  final List<Order> Function(OrderPage page) accumulate;
  final ValueChanged<Order> onOpenActions;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final page = ref.watch(orderListProvider(filters));

    return page.when(
      loading: () => const SliverPadding(
        padding: EdgeInsets.all(AppSpacing.lg),
        sliver: SliverToBoxAdapter(
          child: Column(
              children: [SkeletonCard(height: 88), SkeletonCard(height: 88)]),
        ),
      ),
      error: (error, _) => SliverToBoxAdapter(
        child: EmptyStateView(
          icon: Icons.cloud_off_outlined,
          title: 'Could not load orders',
          description:
              error is DioException && error.response?.statusCode == 403
                  ? 'Your role does not have access to orders.'
                  : 'Check your connection and try again.',
        ),
      ),
      data: (result) {
        // No post-filtering. The payment status is now part of the query, so
        // this page is already the correct page — filtering it here again meant
        // "unpaid" searched the twenty rows that had loaded and treated the rest
        // of the result set as paid.
        final items = accumulate(result);

        if (items.isEmpty) {
          return SliverToBoxAdapter(
            child: EmptyStateView(
              icon: Icons.shopping_cart_outlined,
              title: 'No orders found',
              description: hasFilters
                  ? 'Try adjusting your filters.'
                  : 'Create your first stockist order to start tracking primary sales.',
              action: !hasFilters
                  ? FilledButton.icon(
                      onPressed: onCreate,
                      icon: const Icon(Icons.add),
                      label: const Text('New order'),
                    )
                  : null,
            ),
          );
        }

        final hasMore = filters.page < result.totalPages;

        return SliverList.separated(
          itemCount: items.length + 1,
          separatorBuilder: (_, i) => const SizedBox(height: AppSpacing.sm),
          itemBuilder: (context, i) {
            if (i >= items.length) {
              // Infinite scroll replaces the page buttons: paging a list of
              // orders one screen at a time is not how anyone reads one.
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
            return Padding(
              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
              child: _OrderCard(
                order: items[i],
                onTap: () => onOpenActions(items[i]),
                onShare: () => onShare(items[i]),
              ),
            );
          },
        );
      },
    );
  }
}

class _OrderCard extends StatelessWidget {
  const _OrderCard(
      {required this.order, required this.onTap, required this.onShare});
  final Order order;
  final VoidCallback onTap;
  final VoidCallback onShare;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return PrCard(
      accentColor: _statusColor(order.status),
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
                      Text(order.stockistName, style: AppTextStyles.headingSm),
                      Text(order.orderNumber,
                          style: AppTextStyles.labelSm
                              .copyWith(color: muted, fontFamily: 'monospace')),
                      if (order.stockistCity != null)
                        Text(order.stockistCity!,
                            style:
                                AppTextStyles.labelSm.copyWith(color: muted)),
                    ],
                  ),
                ),
                _StatusChipBadge(order.status),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(order.workflowLabel,
                style: AppTextStyles.labelMd
                    .copyWith(color: Theme.of(context).colorScheme.primary)),
            if (order.workflowHolderName != null)
              Text('Pending with ${order.workflowHolderName}',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
            if (order.workflowReason != null)
              Text(order.workflowReason!,
                  style:
                      AppTextStyles.labelSm.copyWith(color: AppColors.warning)),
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
                if (order.repName != null)
                  Text(order.repName!,
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                PrBadge(
                    '${order.items.length} SKU${order.items.length == 1 ? '' : 's'}',
                    tone: PrBadgeTone.neutral),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            Row(
              children: [
                Text(_currency.format(order.grandTotal),
                    style: AppTextStyles.headingSm),
                if (order.totalGst != null && order.totalGst! > 0) ...[
                  const SizedBox(width: 4),
                  Text('+${_currency.format(order.totalGst!)} GST',
                      style: AppTextStyles.labelSm.copyWith(color: muted)),
                ],
                const Spacer(),
                _PaymentBadge(order.paymentStatus),
              ],
            ),

            // Whether the customer knows where this order stands, and the way
            // to tell them. A draft is excluded: there is nothing to report yet.
            if (!order.isDraft) ...[
              const Divider(height: AppSpacing.lg),
              Row(
                children: [
                  Expanded(child: _ShareState(order: order)),
                  // The button only exists when a phone is on file, so WhatsApp
                  // is always one of the routes it offers — hence its mark
                  // rather than a generic share glyph.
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

  static Color _statusColor(OrderStatus status) => switch (status) {
        OrderStatus.draft => AppColors.textMutedLight,
        OrderStatus.submitted => AppColors.info,
        OrderStatus.confirmed => AppColors.info,
        OrderStatus.billed => AppColors.sales500,
        OrderStatus.dispatched => AppColors.brand500,
        OrderStatus.inTransit => AppColors.brand600,
        OrderStatus.delivered => AppColors.success,
        OrderStatus.cancelled => AppColors.danger,
      };
}

/// Says whether the customer has been told about the *current* status.
///
/// Three distinct things worth telling apart, because the action differs:
/// nothing to send to (no number on file), owed an update, and already told.
class _ShareState extends StatelessWidget {
  const _ShareState({required this.order});
  final Order order;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;

    if ((order.stockistPhone ?? '').isEmpty) {
      // Surfaced here rather than at the moment of tapping share, so the rep
      // learns it while at a desk instead of in front of the customer.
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
        Text('Customer not updated',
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
              ? 'Customer updated'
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

class _StatusChipBadge extends StatelessWidget {
  const _StatusChipBadge(this.status);
  final OrderStatus status;

  @override
  Widget build(BuildContext context) => PrBadge(
        status.label,
        tone: switch (status) {
          OrderStatus.draft => PrBadgeTone.neutral,
          OrderStatus.submitted => PrBadgeTone.info,
          OrderStatus.confirmed => PrBadgeTone.info,
          OrderStatus.billed => PrBadgeTone.sales,
          OrderStatus.dispatched => PrBadgeTone.brand,
          OrderStatus.inTransit => PrBadgeTone.brand,
          OrderStatus.delivered => PrBadgeTone.success,
          OrderStatus.cancelled => PrBadgeTone.danger,
        },
      );
}

class _PaymentBadge extends StatelessWidget {
  const _PaymentBadge(this.status);
  final PaymentStatus status;

  @override
  Widget build(BuildContext context) => PrBadge(
        status.label,
        tone: switch (status) {
          PaymentStatus.paid => PrBadgeTone.success,
          PaymentStatus.partial => PrBadgeTone.warning,
          PaymentStatus.unpaid => PrBadgeTone.danger,
        },
      );
}

/// Full read-only view: items with per-line pricing, GST breakdown, and the
/// payment progress bar web shows in its drawer.
class _OrderDetailSheet extends StatelessWidget {
  const _OrderDetailSheet({required this.order});
  final Order order;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final paidPct = order.grandTotal > 0
        ? (order.paidAmount / order.grandTotal).clamp(0, 1).toDouble()
        : 0.0;

    Widget row(String label, String value) => Padding(
          padding: const EdgeInsets.only(bottom: AppSpacing.sm),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(
                  width: 100,
                  child: Text(label,
                      style: AppTextStyles.labelMd.copyWith(color: muted))),
              Expanded(child: Text(value, style: AppTextStyles.bodyMd)),
            ],
          ),
        );

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.85,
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
            Text(order.stockistName, style: AppTextStyles.headingLg),
            Text(order.orderNumber,
                style: AppTextStyles.labelMd
                    .copyWith(color: muted, fontFamily: 'monospace')),
            if (order.stockistCity != null)
              Text(order.stockistCity!,
                  style: AppTextStyles.bodyMd.copyWith(color: muted)),
            const SizedBox(height: AppSpacing.md),
            row('Date', _longDate.format(order.orderDate)),
            row('Workflow', order.workflowLabel),
            if (order.workflowHolderName != null)
              row('Pending with', order.workflowHolderName!),
            if (order.repName != null) row('Rep', order.repName!),
            if (order.schemeName != null)
              row('Scheme',
                  '${order.schemeName}${order.schemeVersion == null ? '' : ' · v${order.schemeVersion}'}'),
            if (order.schemeName != null &&
                (order.schemePayableSavings > 0 ||
                    order.schemeFreeGoodsValue > 0))
              row('Offer benefit',
                  '${_currency2.format(order.schemePayableSavings)} invoice savings${order.schemeFreeGoodsValue > 0 ? ' · ${_currency2.format(order.schemeFreeGoodsValue)} free goods' : ''}'),
            if (order.isDraft)
              row(
                'Stock hold',
                order.reservationExpiresAt == null
                    ? 'Not reserved until synced or refreshed'
                    : 'Reserved until ${_longDate.format(order.reservationExpiresAt!)} ${DateFormat.jm().format(order.reservationExpiresAt!)}',
              ),
            if (order.invoiceNo != null)
              row('Invoice #', '#${order.invoiceNo}'),
            if (order.deliveryDate != null)
              row('Delivered', _longDate.format(order.deliveryDate!)),
            if (order.cancelReason != null)
              Container(
                margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: AppColors.danger.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Text('Cancelled: ${order.cancelReason}',
                    style:
                        AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ),
            if (order.notes != null && order.notes!.isNotEmpty)
              Container(
                margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: Theme.of(context)
                      .colorScheme
                      .surfaceContainerHighest
                      .withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Text(order.notes!,
                    style: AppTextStyles.bodySm.copyWith(color: muted)),
              ),
            const Divider(height: AppSpacing.xl),
            const Text('Items', style: AppTextStyles.headingSm),
            const SizedBox(height: AppSpacing.sm),
            for (final item in order.items)
              Container(
                margin: const EdgeInsets.only(bottom: AppSpacing.sm),
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: Theme.of(context)
                      .colorScheme
                      .surfaceContainerHighest
                      .withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(item.productName, style: AppTextStyles.bodyMd),
                          if (item.productCategory != null)
                            Text(item.productCategory!,
                                style: AppTextStyles.labelSm
                                    .copyWith(color: muted)),
                        ],
                      ),
                    ),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text(_currency2.format(item.lineTotal),
                            style: AppTextStyles.labelMd),
                        Text(
                          '${item.units.quantity(item.quantity)} @ ${_currency2.format(item.unitPrice)} per ${item.units.singular}'
                          '${item.discount > 0 ? ' − ${item.discount.toStringAsFixed(0)}%' : ''}'
                          '${item.schemeDiscount > 0 ? ' · − ${item.schemeDiscount.toStringAsFixed(0)}% scheme' : ''}'
                          '${item.freeQty > 0 ? ' · +${item.units.quantity(item.freeQty)} free' : ''}',
                          style: AppTextStyles.labelSm.copyWith(color: muted),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            const Divider(height: AppSpacing.lg),
            if (order.taxableValue != null)
              row('Taxable', _currency2.format(order.taxableValue!)),
            if (order.totalGst != null && order.totalGst! > 0)
              row('GST', _currency2.format(order.totalGst!)),
            row('Total', _currency2.format(order.grandTotal)),
            const Divider(height: AppSpacing.xl),
            Row(
              children: [
                const Text('Payment', style: AppTextStyles.headingSm),
                const Spacer(),
                _PaymentBadge(order.paymentStatus),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
            ClipRRect(
              borderRadius: BorderRadius.circular(AppRadius.full),
              child: LinearProgressIndicator(
                value: paidPct,
                minHeight: 8,
                backgroundColor:
                    Theme.of(context).colorScheme.surfaceContainerHighest,
                color: switch (order.paymentStatus) {
                  PaymentStatus.paid => AppColors.success,
                  PaymentStatus.partial => AppColors.warning,
                  PaymentStatus.unpaid => AppColors.danger,
                },
              ),
            ),
            const SizedBox(height: AppSpacing.xs),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text('Paid: ${_currency.format(order.paidAmount)}',
                    style: AppTextStyles.labelSm.copyWith(color: muted)),
                Text('Outstanding: ${_currency.format(order.outstanding)}',
                    style: AppTextStyles.labelSm.copyWith(color: muted)),
              ],
            ),
            Text(
                'Stockist credit available: ${_currency.format(order.stockistCreditBalance)}',
                style: AppTextStyles.labelSm.copyWith(color: muted)),
            if (order.paymentMode != null)
              Padding(
                padding: const EdgeInsets.only(top: AppSpacing.xs),
                child: Text(
                  'Mode: ${order.paymentMode!.label}'
                  '${order.paymentRef != null ? ' · Ref: ${order.paymentRef}' : ''}'
                  '${order.paymentDate != null ? ' · ${_shortDate.format(order.paymentDate!)}' : ''}',
                  style: AppTextStyles.labelSm.copyWith(color: muted),
                ),
              ),
            if (order.payments.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.md),
              const Divider(),
              const Text('Payment history', style: AppTextStyles.headingSm),
              const SizedBox(height: AppSpacing.xs),
              for (final payment in order.payments)
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text(
                    '${payment.mode.label}${payment.reference?.isNotEmpty == true ? ' · ${payment.reference}' : ''}',
                    style: AppTextStyles.labelMd,
                  ),
                  subtitle: Text(
                    '${_shortDate.format(payment.collectionDate)} · Applied ${_currency.format(payment.appliedAmount)}'
                    '${payment.creditAmount > 0 ? ' · Credit ${_currency.format(payment.creditAmount)}' : ''}',
                    style: AppTextStyles.labelSm.copyWith(color: muted),
                  ),
                  trailing: Text(_currency.format(payment.amount),
                      style: AppTextStyles.labelMd),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Record a payment against an order. Warehouse/Full Orders only — callers must have
/// already checked `_canRecordPayment` before opening this.
class _RecordPaymentSheet extends ConsumerStatefulWidget {
  const _RecordPaymentSheet({required this.order});
  final Order order;

  @override
  ConsumerState<_RecordPaymentSheet> createState() =>
      _RecordPaymentSheetState();
}

class _RecordPaymentSheetState extends ConsumerState<_RecordPaymentSheet> {
  late final TextEditingController _amount;
  PaymentMode _mode = PaymentMode.cash;
  DateTime _date = DateTime.now();
  final _ref = TextEditingController();
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _amount = TextEditingController(
        text: widget.order.outstanding.round().toString());
  }

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    super.dispose();
  }

  double get _amountValue => double.tryParse(_amount.text) ?? 0;

  Future<void> _submit() async {
    if (_amountValue <= 0) {
      setState(() => _error = 'Enter a positive received amount.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final ok = await ref.read(ordersApiProvider).recordPayment(
            widget.order.id,
            amount: _amountValue,
            mode: _mode,
            date: _date,
            ref: _ref.text.trim().isEmpty ? null : _ref.text.trim(),
          );
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() {
          _saving = false;
          _error = 'Failed to record payment. Please try again.';
        });
      }
    } on DioException catch (error) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        final data = error.response?.data;
        _error = data is Map && data['message'] != null
            ? data['message'].toString()
            : error.response?.statusCode == 403
                ? 'Only warehouse custodians or administrators with Full Orders access can record payments.'
                : 'Failed to record payment. Please try again.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final order = widget.order;
    final appliedAmount = _amountValue.clamp(0, order.outstanding).toDouble();
    final creditAmount =
        (_amountValue - appliedAmount).clamp(0, double.infinity).toDouble();
    final remainingOutstanding = (order.outstanding - appliedAmount)
        .clamp(0, double.infinity)
        .toDouble();

    return UnsavedChangesGuard(
      controllers: [_ref],
      child: Padding(
        padding: EdgeInsets.only(bottom: sheetBottomInset(context)),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 16, 20, 20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 40,
                  height: 4,
                  margin: const EdgeInsets.only(bottom: AppSpacing.md),
                  decoration: BoxDecoration(
                    color: theme.dividerColor,
                    borderRadius: BorderRadius.circular(AppRadius.full),
                  ),
                ),
              ),
              const Text('Record payment', style: AppTextStyles.headingLg),
              const SizedBox(height: AppSpacing.md),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: theme.colorScheme.surfaceContainerHighest
                      .withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                  border: Border.all(color: theme.dividerColor),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(order.stockistName, style: AppTextStyles.labelMd),
                    Text(
                      'Total: ${_currency.format(order.grandTotal)} · Outstanding: ${_currency.format(order.outstanding)}',
                      style: AppTextStyles.labelSm
                          .copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: _amount,
                keyboardType:
                    const TextInputType.numberWithOptions(decimal: true),
                decoration: const InputDecoration(labelText: 'Amount (₹) *'),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: AppSpacing.sm),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                    color: theme.colorScheme.primaryContainer
                        .withValues(alpha: 0.35),
                    borderRadius: BorderRadius.circular(AppRadius.sm)),
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                          'Applied to this order: ${_currency.format(appliedAmount)}',
                          style: AppTextStyles.labelMd),
                      Text(
                          'Excess added to Stockist credit: ${_currency.format(creditAmount)}',
                          style: AppTextStyles.labelSm),
                      Text(
                          'Remaining outstanding: ${_currency.format(remainingOutstanding)}',
                          style: AppTextStyles.labelSm),
                      Text(
                          'Stockist credit after collection: ${_currency.format(order.stockistCreditBalance + creditAmount)}',
                          style: AppTextStyles.labelSm),
                    ]),
              ),
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<PaymentMode>(
                initialValue: _mode,
                decoration: const InputDecoration(labelText: 'Payment mode *'),
                items: [
                  for (final mode in PaymentMode.values)
                    DropdownMenuItem(value: mode, child: Text(mode.label)),
                ],
                onChanged: (v) => setState(() => _mode = v ?? _mode),
              ),
              const SizedBox(height: AppSpacing.md),
              InkWell(
                onTap: () async {
                  final picked = await showDatePicker(
                    context: context,
                    initialDate: _date,
                    firstDate: DateTime(DateTime.now().year - 1),
                    lastDate: DateTime.now(),
                  );
                  if (picked != null) setState(() => _date = picked);
                },
                child: InputDecorator(
                  decoration:
                      const InputDecoration(labelText: 'Payment date *'),
                  child: Text(_longDate.format(_date)),
                ),
              ),
              if (_mode.needsReference) ...[
                const SizedBox(height: AppSpacing.md),
                TextField(
                  controller: _ref,
                  decoration: InputDecoration(
                    labelText:
                        _mode == PaymentMode.cheque || _mode == PaymentMode.dd
                            ? 'Cheque/DD number'
                            : 'UTR / transaction ref',
                  ),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: AppSpacing.md),
                Text(_error!,
                    style:
                        AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ],
              const SizedBox(height: AppSpacing.lg),
              FilledButton(
                onPressed: _saving || _amountValue <= 0 ? null : _submit,
                child: _saving
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                            strokeWidth: 2, color: Colors.white),
                      )
                    : Text('Record ${_currency.format(_amountValue)}'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Create or amend a draft order.
///
/// The stockist is fixed once set on edit (the API's `PATCH /:id` never
/// accepts a new one), and the credit-limit warning recomputes on every line
/// change from the selected stockist's live `creditLimit`/`outstandingBalance`
/// — the same figures the API itself checks before rejecting a create with a
/// 422 `CREDIT_LIMIT_EXCEEDED`.
class OrderFormSheet extends ConsumerStatefulWidget {
  const OrderFormSheet(
      {this.initial,
      this.initialStockistId,
      this.initialStockistName,
      this.sourceVisitId,
      super.key});
  final Order? initial;
  final String? initialStockistId;
  final String? initialStockistName;
  final String? sourceVisitId;

  @override
  ConsumerState<OrderFormSheet> createState() => _OrderFormSheetState();
}

class _OrderLineDraft {
  ProductUnits units = const ProductUnits();
  String productId = '';
  String productName = '';
  int quantity = 0;
  int freeQty = 0;
  double unitPrice = 0;
  double discount = 0;

  bool get isComplete => productId.isNotEmpty && quantity > 0 && unitPrice > 0;
  double get lineTotal => quantity * unitPrice * (1 - discount / 100);
}

class _OrderFormSheetState extends ConsumerState<OrderFormSheet>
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
        _stockistId,
        _orderDate,
        _schemeId,
        // Drafts are mutated in place; compare their contents, not the list.
        _lines
            .map((l) =>
                '${l.productId}/${l.quantity}/${l.freeQty}/${l.unitPrice}/${l.discount}')
            .join('|'),
      ]);

  String _stockistId = '';
  DateTime _orderDate = DateTime.now();
  bool _orderDateChanged = false;
  final _notes = TextEditingController();
  final List<_OrderLineDraft> _lines = [];
  String? _schemeId;
  String _schemeMode = 'best';
  bool _saving = false;
  String? _error;

  bool get _isEdit =>
      widget.initial != null && widget.initial!.status != OrderStatus.cancelled;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _catalogueRefresh = Timer.periodic(const Duration(seconds: 30), (_) {
      if (mounted) ref.invalidate(productsProvider(''));
    });
    final initial = widget.initial;
    if (initial == null) {
      _stockistId = widget.initialStockistId ?? '';
      _pickedStockistName = widget.initialStockistName;
      return;
    }
    _stockistId = initial.stockistId;
    _schemeId = initial.schemeId;
    _schemeMode = initial.schemeId == null ? 'best' : 'specific';
    _orderDate = initial.orderDate;
    _notes.text = initial.status == OrderStatus.cancelled
        ? 'Copied from order ${initial.id}. ${initial.notes ?? ''}'
        : initial.notes ?? '';
    for (final item in initial.items) {
      _lines.add(_OrderLineDraft()
        ..units = item.units
        ..productId = item.productId
        ..productName = item.productName
        ..quantity = item.quantity
        ..freeQty = item.freeQty
        ..unitPrice = item.unitPrice
        ..discount = item.discount);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _catalogueRefresh?.cancel();
    _productHorizontalScroll.dispose();
    _notes.dispose();
    super.dispose();
  }

  String? _pickedStockistName;

  double get _total => _lines.fold(0.0, (s, l) => s + l.lineTotal);

  Future<void> _pickOrderStockist(
      BuildContext context, List<StockistOption> stockists) async {
    final picked = await pickOrderParty(context, 'stockist', primary: true);
    if (picked != null && mounted) {
      setState(() {
        _stockistId = '${picked['id']}';
        _pickedStockistName = '${picked['name']}';
        _schemeId = null;
        _schemeMode = 'best';
      });
    }
  }

  ({double used, double limit, bool over})? _creditWarning(
      StockistOption? stockist, double orderTotal) {
    final limit = stockist?.creditLimit;
    if (stockist == null || limit == null || limit <= 0) return null;
    final used = (stockist.outstandingBalance ?? 0) + orderTotal;
    if (used > limit) return (used: used, limit: limit, over: true);
    if (used > limit * 0.8) return (used: used, limit: limit, over: false);
    return null;
  }

  /// Names which products came up short, rather than a bare "insufficient
  /// stock" — the rep is looking at a form with several lines and needs to
  /// know which one to change. The API only has product ids to hand back; the
  /// name comes from the same catalogue the form's own picker just used.
  String _shortfallMessage(dynamic data) {
    final details = data is Map ? data['details'] : null;
    final shortfalls = data is Map
        ? (data['shortfalls'] ?? (details is Map ? [details] : null))
        : null;
    if (shortfalls is! List || shortfalls.isEmpty) {
      return 'One or more products no longer have enough stock for this order.';
    }
    final products =
        ref.read(productsProvider('')).valueOrNull ?? const <ProductSummary>[];
    final parts = shortfalls
        .take(3)
        .map((s) {
          if (s is! Map) return null;
          final id = s['productId']?.toString();
          final available = (s['available'] as num?)?.toInt() ?? 0;
          final name = products.where((p) => p.id == id).firstOrNull?.name ??
              'A product';
          return '$name (only $available left)';
        })
        .whereType<String>()
        .toList();
    if (parts.isEmpty) {
      return 'One or more products no longer have enough stock for this order.';
    }
    return 'Not enough stock: ${parts.join(', ')}'
        '${shortfalls.length > parts.length ? ', and more' : ''}. Reduce the quantity or remove the line.';
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      ref.invalidate(productsProvider(''));
    }
  }

  Future<void> _selectProducts() async {
    ref.invalidate(productsProvider(''));
    final products = await ref.read(productsProvider('').future);
    if (!mounted || products.isEmpty) return;
    final picked = await showProductMultiPickerSheet(
      context,
      products: products,
      selectedIds: _lines.map((line) => line.productId).toSet(),
      priceLabel: 'PTS',
      priceOf: (product) => product.pts,
      showCompanyStock: true,
    );
    if (picked == null || !mounted) return;

    final existing = {for (final line in _lines) line.productId: line};
    setState(() {
      _schemeId = null;
      _schemeMode = 'best';
      _lines
        ..clear()
        ..addAll(picked.map((product) {
          final retained = existing[product.id];
          if (retained != null) {
            if (product.pts != null) retained.unitPrice = product.pts!;
            return retained;
          }
          return _OrderLineDraft()
            ..units = product.units
            ..productId = product.id
            ..productName = product.name
            ..unitPrice = product.pts ?? 0;
        }));
    });
  }

  Future<void> _save() async {
    final validLines = _lines.where((l) => l.isComplete).toList();
    if (_stockistId.isEmpty || validLines.isEmpty) {
      setState(() {}); // surface the inline errors below
      return;
    }
    ref.invalidate(productsProvider(''));
    try {
      await ref.read(productsProvider('').future);
    } catch (_) {
      // Submission remains authoritative and returns named stock shortfalls.
    }
    if (!mounted) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    final items = validLines
        .map((l) => OrderLineItem(
              units:l.units,
              productId: l.productId,
              productName: l.productName,
              quantity: l.quantity,
              freeQty: l.freeQty,
              unitPrice: l.unitPrice,
              discount: l.discount,
            ))
        .toList();
    try {
      final api = ref.read(ordersApiProvider);
      final result = _isEdit
          ? await api.update(widget.initial!.id,
              items: items,
              // Product/quantity edits must not rewrite the business date.
              // In particular, serialising a parsed server timestamp again
              // allowed a timezone conversion to move the stored date to the
              // following day. PATCH omits it unless the user picked a date.
              orderDate: _orderDateChanged ? _orderDate : null,
              notes: _notes.text.trim(),
              schemeMode: _schemeMode,
              schemeId: _schemeId)
          : await api.create(
              stockistId: _stockistId,
              sourceVisitId: widget.sourceVisitId,
              items: items,
              orderDate: _orderDate,
              notes: _notes.text.trim(),
              schemeMode: _schemeMode,
              schemeId: _schemeId,
            );
      if (!mounted) return;
      setState(() => _saving = false);
      if (result != null) {
        ref.invalidate(productsProvider(''));
        Navigator.of(context).pop('saved');
      } else {
        setState(() => _error = 'The order could not be saved. Try again.');
      }
    } on OrderDraftQueued {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text(
              'Waiting to sync. This draft is saved on this device and the best eligible offer will be applied during sync. Check Sync issues for any blocked submission.')));
      Navigator.of(context).pop('queued');
    } on DioException catch (error) {
      if (!mounted) return;
      final data = error.response?.data;
      final code = data is Map ? data['error']?.toString() : null;
      setState(() {
        _saving = false;
        _error = switch (error.response?.statusCode) {
          422 when code == 'CREDIT_LIMIT_EXCEEDED' =>
            'This order would exceed the stockist\'s credit limit. Reduce the order or record a payment first.',
          422 when code == 'INSUFFICIENT_STOCK' => _shortfallMessage(data),
          409 when code == 'reservation_shortfall' => _shortfallMessage(data),
          422 when code == 'PRICE_NOT_CONFIGURED' =>
            'One or more products have no PTS in the product master. Ask an administrator to configure the price.',
          409 when code == 'scheme_changed' =>
            'The selected scheme changed. Refresh the order, review the new totals, then select it again.',
          422
              when code == 'scheme_expired' ||
                  code == 'scheme_inactive' ||
                  code == 'scheme_not_applicable' =>
            data is Map && data['message'] != null
                ? data['message'].toString()
                : 'The selected scheme is no longer available.',
          403 => 'You do not have permission to save this order.',
          400 => 'Some details were rejected. Check quantities and rates.',
          _ => 'Could not save the order. Try again.',
        };
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final stockists = ref.watch(stockistOptionsProvider).valueOrNull ??
        const <StockistOption>[];
    final products =
        ref.watch(productsProvider('')).valueOrNull ?? const <ProductSummary>[];
    final selectedStockist =
        stockists.where((s) => s.id == _stockistId).firstOrNull;
    final validLines = _lines.where((l) => l.isComplete).toList();
    final schemeLinesJson = jsonEncode(validLines
        .map((line) => {
              'productId': line.productId,
              'quantity': line.quantity,
              'manualDiscount': line.discount,
            })
        .toList());
    final schemesAsync = _stockistId.isEmpty || validLines.isEmpty
        ? const AsyncData<List<Scheme>>([])
        : ref.watch(applicableSchemesProvider((
            orderKind: 'primary',
            customerId: _stockistId,
            customerType: 'stockist',
            linesJson: schemeLinesJson,
          )));
    final schemes = schemesAsync.valueOrNull ?? const <Scheme>[];
    final bestScheme =
        schemes.where((scheme) => scheme.recommended).firstOrNull ??
            schemes.firstOrNull;
    if (schemesAsync.hasValue &&
        ((_schemeMode == 'best' && _schemeId != bestScheme?.id) ||
            (_schemeMode == 'specific' &&
                _schemeId != null &&
                !schemes.any((scheme) => scheme.id == _schemeId)))) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          setState(() {
            _schemeMode = 'best';
            _schemeId = bestScheme?.id;
          });
        }
      });
    }
    final selectedScheme =
        schemes.where((scheme) => scheme.id == _schemeId).firstOrNull;
    final displayedTotal = (_total - (selectedScheme?.payableSavings ?? 0))
        .clamp(0, double.infinity)
        .toDouble();
    final warning = _creditWarning(selectedStockist, displayedTotal);

    return UnsavedChangesGuard(
      controllers: [_notes],
      alsoDirty: () => _extras.isDirty,
      child: Material(
        color: theme.colorScheme.surface,
        clipBehavior: Clip.antiAlias,
        child: ListView(
          padding:
              EdgeInsets.fromLTRB(20, 12, 20, 20 + sheetBottomInset(context)),
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: AppSpacing.md),
                decoration: BoxDecoration(
                    color: theme.dividerColor,
                    borderRadius: BorderRadius.circular(AppRadius.full)),
              ),
            ),
            Text(
              _isEdit
                  ? 'Edit order · ${widget.initial!.stockistName}'
                  : 'New stockist order',
              style: AppTextStyles.headingLg,
            ),
            const SizedBox(height: AppSpacing.lg),
            if (_isEdit)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(AppSpacing.md),
                decoration: BoxDecoration(
                  color: theme.colorScheme.surfaceContainerHighest
                      .withValues(alpha: 0.4),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Text(
                  '${widget.initial!.stockistName}'
                  '${widget.initial!.stockistCity != null ? ' (${widget.initial!.stockistCity})' : ''}',
                  style: AppTextStyles.bodyMd
                      .copyWith(fontWeight: FontWeight.w600),
                ),
              )
            else
              // A plain dropdown menu means scrolling past every stockist to
              // find one — fine at a dozen, unusable at the hundreds a
              // distributor-heavy tenant carries. This opens the same
              // search-and-pick sheet the filter bar uses.
              _PickerField(
                label: 'Stockist *',
                value: selectedStockist?.label ?? _pickedStockistName,
                placeholder: stockists.isEmpty
                    ? 'No stockists available'
                    : 'Select a stockist',
                onTap: () => _pickOrderStockist(context, stockists),
              ),
            const SizedBox(height: AppSpacing.md),
            InkWell(
              onTap: () async {
                final picked = await showDatePicker(
                  context: context,
                  initialDate: _orderDate,
                  firstDate: DateTime(DateTime.now().year - 1),
                  lastDate: DateTime.now(),
                );
                if (picked != null) {
                  setState(() {
                    _orderDate = picked;
                    _orderDateChanged = true;
                  });
                }
              },
              child: InputDecorator(
                decoration: const InputDecoration(labelText: 'Order date'),
                child: Text(_longDate.format(_orderDate)),
              ),
            ),
            if (warning != null) ...[
              const SizedBox(height: AppSpacing.md),
              Container(
                padding: const EdgeInsets.all(AppSpacing.sm),
                decoration: BoxDecoration(
                  color: (warning.over ? AppColors.danger : AppColors.warning)
                      .withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(Icons.warning_amber_rounded,
                        size: 16,
                        color: warning.over
                            ? AppColors.danger
                            : AppColors.warning),
                    const SizedBox(width: AppSpacing.xs),
                    Expanded(
                      child: Text(
                        '${warning.over ? 'Credit limit exceeded' : 'Approaching credit limit'} — '
                        '${_currency.format(warning.used)} of ${_currency.format(warning.limit)} used',
                        style: AppTextStyles.bodySm.copyWith(
                          color: warning.over
                              ? AppColors.danger
                              : AppColors.warning,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: AppSpacing.lg),
            Text('ORDER ITEMS',
                style: AppTextStyles.labelSm
                    .copyWith(color: muted, letterSpacing: 1.2)),
            const SizedBox(height: AppSpacing.sm),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: products.isEmpty ? null : _selectProducts,
                icon: const Icon(Icons.playlist_add_check, size: 18),
                label: Text(_lines.isEmpty
                    ? 'Select products'
                    : 'Change products (${_lines.length} selected)'),
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            if (_lines.isEmpty)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.xl),
                decoration: BoxDecoration(
                  border: Border.all(
                      color: theme.dividerColor, style: BorderStyle.solid),
                  borderRadius: BorderRadius.circular(AppRadius.md),
                ),
                child: Text('Select one or more products to build this order.',
                    textAlign: TextAlign.center,
                    style: AppTextStyles.bodySm.copyWith(color: muted)),
              )
            else
              SingleChildScrollView(
                controller: _productHorizontalScroll,
                scrollDirection: Axis.horizontal,
                child: SizedBox(
                  width: 800,
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    const _PrimaryOrderGridHeader(),
                    for (var i = 0; i < _lines.length; i++)
                      _PrimaryOrderGridLine(
                        line: _lines[i],
                        products: products,
                        schemePreview: selectedScheme?.linePreviews
                            .where((preview) =>
                                preview.productId == _lines[i].productId)
                            .firstOrNull,
                        onRemove: () => setState(() {
                          _lines.removeAt(i);
                          _schemeId = null;
                          _schemeMode = 'best';
                        }),
                        onChanged: () => setState(() {
                          _schemeId = null;
                          _schemeMode = 'best';
                        }),
                      ),
                  ]),
                ),
              ),
            if (_lines.isNotEmpty && _total > 0)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text('Order total (excl. GST)',
                        style: AppTextStyles.labelMd.copyWith(color: muted)),
                    Text(_currency2.format(displayedTotal),
                        style: AppTextStyles.headingSm),
                  ],
                ),
              ),
            if (schemesAsync.isLoading && schemes.isEmpty) ...[
              const SizedBox(height: AppSpacing.md),
              const Row(children: [
                SizedBox.square(
                    dimension: 14,
                    child: CircularProgressIndicator(strokeWidth: 2)),
                SizedBox(width: AppSpacing.sm),
                Text('Checking available offers...'),
              ]),
            ] else if (schemesAsync.hasError) ...[
              const SizedBox(height: AppSpacing.md),
              Row(children: [
                const Expanded(
                    child: Text(
                        'Offers could not be checked. The best eligible offer will still be applied when this order syncs.')),
                TextButton(
                    onPressed: () => ref.invalidate(applicableSchemesProvider),
                    child: const Text('Retry')),
              ]),
            ] else if (validLines.isNotEmpty && schemes.isEmpty) ...[
              const SizedBox(height: AppSpacing.md),
              Text('No eligible offer for this order.',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
            ] else if (schemes.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.md),
              DropdownButtonFormField<String>(
                initialValue: schemes.any((scheme) => scheme.id == _schemeId)
                    ? _schemeId
                    : null,
                decoration: const InputDecoration(labelText: 'Applied scheme'),
                items: [
                  for (final scheme in schemes)
                    DropdownMenuItem<String>(
                      value: scheme.id,
                      child: Text(
                          '${scheme.recommended ? 'Best offer · ' : ''}${scheme.name} · Save ${_currency2.format(scheme.totalBenefit)}'),
                    ),
                ],
                onChanged: (value) => setState(() {
                  _schemeId = value;
                  _schemeMode = 'specific';
                }),
              ),
              const SizedBox(height: AppSpacing.xs),
              Text(
                  _schemeMode == 'best'
                      ? 'Best offer applied automatically.'
                      : 'An alternative eligible offer is selected.',
                  style: AppTextStyles.labelSm.copyWith(color: muted)),
              if (selectedScheme != null)
                Text(
                    'Invoice savings ${_currency2.format(selectedScheme.payableSavings)}${selectedScheme.freeGoodsValue > 0 ? ' · Free goods value ${_currency2.format(selectedScheme.freeGoodsValue)}' : ''}',
                    style: AppTextStyles.labelSm.copyWith(color: muted)),
            ],
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: _notes,
              maxLines: 2,
              decoration: const InputDecoration(
                  labelText: 'Notes',
                  hintText: 'Special instructions, delivery note…'),
            ),
            if (_error != null) ...[
              const SizedBox(height: AppSpacing.md),
              Text(_error!,
                  style:
                      AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
            ] else if (_stockistId.isEmpty && !_isEdit) ...[
              const SizedBox(height: AppSpacing.sm),
              Text('Select a stockist to continue.',
                  style:
                      AppTextStyles.labelSm.copyWith(color: AppColors.warning)),
            ] else if (validLines.isEmpty) ...[
              const SizedBox(height: AppSpacing.sm),
              Text('Add at least one product.',
                  style:
                      AppTextStyles.labelSm.copyWith(color: AppColors.warning)),
            ],
            const SizedBox(height: AppSpacing.lg),
            FilledButton(
              onPressed: _saving ||
                      (_stockistId.isEmpty && !_isEdit) ||
                      validLines.isEmpty
                  ? null
                  : _save,
              child: _saving
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(
                          strokeWidth: 2, color: Colors.white),
                    )
                  : Text(_isEdit ? 'Save changes' : 'Save draft'),
            ),
          ],
        ),
      ),
    );
  }
}

/// Stock badge for a product row — in the picker sheet, and again on the line
/// once a product is chosen. One rule (`ProductSummary.isLowStock`, which
/// mirrors the manager-facing low-stock alert), shown wherever a product
/// appears in this form, so the same product cannot read as fine in one place
/// and low in another.
class _StockBadge extends StatelessWidget {
  const _StockBadge({required this.product, this.dense = false});
  final ProductSummary product;
  final bool dense;

  @override
  Widget build(BuildContext context) {
    final low = product.isLowStock;
    final color = low
        ? AppColors.warning
        : Theme.of(context).colorScheme.onSurfaceVariant;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (low)
          Icon(Icons.warning_amber_rounded,
              size: dense ? 12 : 14, color: color),
        if (low) const SizedBox(width: 3),
        Text(
          low
              ? 'Low stock · ${product.units.quantity(product.stock)} left'
              : '${product.units.quantity(product.stock)} in stock',
          style:
              (dense ? AppTextStyles.labelSm : AppTextStyles.bodySm).copyWith(
            color: color,
            fontWeight: low ? FontWeight.w700 : null,
          ),
        ),
      ],
    );
  }
}

class _PrimaryOrderGridHeader extends StatelessWidget {
  const _PrimaryOrderGridHeader();

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        child: Row(children: [
          const SizedBox(width: 220, child: Text('PRODUCT')),
          const SizedBox(width: 8),
          const SizedBox(width: 90, child: Text('PTS RATE')),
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

class _PrimaryOrderGridLine extends StatelessWidget {
  const _PrimaryOrderGridLine(
      {required this.line,
      required this.products,
      this.schemePreview,
      required this.onRemove,
      required this.onChanged});
  final _OrderLineDraft line;
  final List<ProductSummary> products;
  final SchemeLinePreview? schemePreview;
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
                  Text('Quantity in ${line.units.plural} · Rate per ${line.units.singular}',style:AppTextStyles.labelSm.copyWith(color:muted)),
                  if (line.units.contents.isNotEmpty) Text(line.units.contents,style:AppTextStyles.labelSm.copyWith(color:muted)),
                  if (selected != null)
                    Text(
                        '${selected.category} · MRP ${selected.mrp?.toStringAsFixed(2) ?? '—'}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.labelSm.copyWith(color: muted)),
                  if (schemePreview != null &&
                      (schemePreview!.schemeDiscount > 0 ||
                          schemePreview!.freeQty > 0))
                    Text(
                        'Offer: ${schemePreview!.schemeDiscount > 0 ? '${schemePreview!.schemeDiscount.toStringAsFixed(0)}% off' : ''}${schemePreview!.schemeDiscount > 0 && schemePreview!.freeQty > 0 ? ' + ' : ''}${schemePreview!.freeQty > 0 ? '${schemePreview!.freeQty} free' : ''}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.labelSm
                            .copyWith(color: AppColors.success)),
                ])),
        const SizedBox(width: 8),
        SizedBox(
            width: 90,
            child: Text(line.unitPrice.toStringAsFixed(2),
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
                    ? _currency2.format(line.quantity *
                        line.unitPrice *
                        (1 -
                            (line.discount +
                                    (schemePreview?.schemeDiscount ?? 0)) /
                                100))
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
class _OrderLineCard extends StatelessWidget {
  const _OrderLineCard(
      {required this.line,
      required this.products,
      required this.onRemove,
      required this.onChanged});
  final _OrderLineDraft line;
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
                child: Row(
                  children: [
                    Text(
                        'PTS ${line.unitPrice.toStringAsFixed(2)} · fixed master price',
                        style: AppTextStyles.labelSm.copyWith(color: muted)),
                    const Spacer(),
                    _StockBadge(product: selected, dense: true),
                  ],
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
                          ? _currency2.format(line.lineTotal)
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
