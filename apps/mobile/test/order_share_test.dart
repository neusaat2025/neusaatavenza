// Composing what the customer actually receives.
//
// This text leaves the building. A formatting slip here is not a rendering bug
// a rep can shrug off — it is a message sent to a distributor under the
// company's name, so the shape of it is worth pinning.
//
// One of these exists because I wrote `'Order $orderRef(order)'` the first
// time: valid Dart that interpolates the *function reference* and then the
// literal `(order)`, which the analyzer accepts happily and which would have
// sent "Closure: (Order) => String(order)" to a customer.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/orders_api.dart';
import 'package:pharmarep_mobile/core/branding/tenant_branding.dart';
import 'package:pharmarep_mobile/features/orders/order_share.dart';

Order order({
  String id = 'ckabcdef123456',
  String? invoiceNo,
  String stockist = 'Acme Distributors',
  OrderStatus status = OrderStatus.dispatched,
  double total = 12500,
  double paid = 0,
  DateTime? delivery,
}) =>
    Order.fromJson({
      'id': id,
      'stockist': {'id': 's1', 'name': stockist, 'city': 'Chennai', 'phone': '98765 43210'},
      'status': status.wire,
      'orderDate': '2026-08-16T04:00:00.000Z',
      'deliveryDate': delivery?.toIso8601String(),
      'invoiceNo': invoiceNo,
      'items': const [],
      'totalValueWithGst': total,
      'paidAmount': paid,
    });

void main() {
  group('the order reference', () {
    test('prefers the invoice number the customer will quote back', () {
      expect(orderRef(order(invoiceNo: 'INV-2026-118')), 'INV-2026-118');
    });

    test('falls back to the tail of the id, matching what the server sends', () {
      // The automatic WhatsApp message uses `id.slice(-6).toUpperCase()`. A
      // different rule here would show one customer two references for one
      // order depending on who sent the update.
      expect(orderRef(order(id: 'ckabcdef123456')), '123456');
    });

    test('a short id is used whole rather than crashing on substring', () {
      expect(orderRef(order(id: 'ab12')), 'AB12');
    });

    test('a blank invoice number is treated as absent', () {
      expect(orderRef(order(invoiceNo: '   ')), '123456');
    });
  });

  group('the single-order message', () {
    test('interpolates the reference, not the function', () {
      final body = composeOrderMessage(order(invoiceNo: 'INV-9'));
      expect(body, contains('Order INV-9'));
      expect(body, isNot(contains('Closure')));
      expect(body, isNot(contains('(order)')));
    });

    test('names the customer and the current status', () {
      final body = composeOrderMessage(order(status: OrderStatus.delivered));
      expect(body, startsWith('Hello Acme Distributors,'));
      expect(body, contains(OrderStatus.delivered.label));
    });

    test('states the value', () {
      expect(composeOrderMessage(order(total: 12500)), contains('12,500'));
    });

    test('mentions an outstanding balance only when there is one', () {
      expect(composeOrderMessage(order(total: 1000, paid: 0)), contains('Outstanding'));
      expect(composeOrderMessage(order(total: 1000, paid: 1000)), isNot(contains('Outstanding')));
    });

    test('mentions a delivery date only when one is set', () {
      expect(composeOrderMessage(order()), isNot(contains('Delivery:')));
      expect(
        composeOrderMessage(order(delivery: DateTime(2026, 8, 20))),
        contains('Delivery:'),
      );
    });

    test('carries no product or pricing breakdown', () {
      // The customer placed the order and knows what is in it; a line-item dump
      // in a WhatsApp message is noise, and prices are commercially sensitive.
      final body = composeOrderMessage(order());
      expect(body.split('\n').length, lessThan(12));
    });
  });

  group('the one-message-per-customer digest', () {
    final many = [
      order(id: 'aaaaaa111111', invoiceNo: 'INV-1', status: OrderStatus.dispatched),
      order(id: 'bbbbbb222222', invoiceNo: 'INV-2', status: OrderStatus.delivered, total: 500, paid: 500),
      order(id: 'cccccc333333', invoiceNo: 'INV-3', status: OrderStatus.confirmed),
    ];

    test('covers every order in one message', () {
      final body = composeBulkMessage(many);
      expect(body, contains('INV-1'));
      expect(body, contains('INV-2'));
      expect(body, contains('INV-3'));
    });

    test('counts them, so the reader knows the scope up front', () {
      expect(composeBulkMessage(many), contains('3 orders'));
    });

    test('reads correctly for a single order', () {
      expect(composeBulkMessage([many.first]), contains('1 order:'));
    });

    test('greets the customer once, not once per order', () {
      final body = composeBulkMessage(many);
      expect('Hello'.allMatches(body).length, 1);
    });

    test('shows a balance only against the orders that carry one', () {
      final body = composeBulkMessage(many);
      expect('Outstanding'.allMatches(body).length, 2);
    });
  });

  // The message goes out under the company's name, so the company's name has
  // to be in it. Both composers took a `companyName` from the start and neither
  // caller passed one, so every message signed off with a bare "Thank you".
  group('the message is signed by the company', () {
    test('a single-order message ends with the company name', () {
      expect(composeOrderMessage(order(), companyName: 'Medigrand'),
          endsWith('Thank you,\nMedigrand'));
    });

    test('a digest is signed the same way', () {
      expect(composeBulkMessage([order(), order(id: 'bbbbbb222222')], companyName: 'Medigrand'),
          endsWith('Thank you,\nMedigrand'));
    });

    test('an unsigned message still reads as a complete sentence', () {
      // Branding may not have loaded yet. Ending at "Thank you" is fine;
      // ending at "Thank you," with nothing after it is not.
      expect(composeOrderMessage(order()), endsWith('Thank you'));
    });
  });

  group('which name a customer-facing message carries', () {
    TenantBranding branding({String title = '', String appName = ''}) =>
        TenantBranding(title: title, appName: appName);

    test('the tenant name, not the product name', () {
      // "Thank you, Neusaat Avenza" tells a stockist nothing — they have never heard
      // of the app their rep uses.
      expect(branding(title: 'Medigrand', appName: 'Neusaat Avenza').companyName, 'Medigrand');
    });

    test('the placeholder title is not a company', () {
      // `Workspace` is the client-side default when branding is absent.
      expect(branding(title: 'Workspace', appName: 'Neusaat Avenza').companyName, 'Neusaat Avenza');
    });

    test('nothing at all rather than an empty sign-off', () {
      expect(branding().companyName, isNull);
    });
  });

  group('phone numbers reach wa.me in a form it accepts', () {
    test('formatting is stripped', () {
      // `wa.me` rejects spaces, dashes and a leading +.
      expect(normalisePhone('+91 98765-43210'), '919876543210');
    });

    test('a bare ten-digit number gets a country code', () {
      // Without one, wa.me opens a blank chat rather than failing visibly —
      // which the rep would only discover in front of the customer.
      expect(normalisePhone('9876543210'), '919876543210');
    });

    test('a leading zero is replaced by the country code', () {
      expect(normalisePhone('09876543210'), '919876543210');
    });

    test('an existing country code is left alone', () {
      expect(normalisePhone('919876543210'), '919876543210');
    });

    test('missing or unusable numbers return null rather than a broken link', () {
      expect(normalisePhone(null), isNull);
      expect(normalisePhone(''), isNull);
      expect(normalisePhone('n/a'), isNull);
    });
  });

  group('what the model exposes to the UI', () {
    test('an order with no phone cannot be shared', () {
      final o = Order.fromJson({
        'id': 'o1',
        'stockist': {'id': 's1', 'name': 'No Phone Ltd', 'city': 'X'},
        'status': 'dispatched',
        'orderDate': '2026-08-16T04:00:00.000Z',
        'items': const [],
      });
      expect(o.canShare, isFalse);
    });

    test('a draft is not shareable even with a phone', () {
      expect(order(status: OrderStatus.draft).canShare, isFalse);
    });

    test('needsShare defaults to false against an older API', () {
      // Otherwise every card lights up as owing an update the moment the app
      // meets a server that predates the field.
      expect(order().needsShare, isFalse);
    });

    test('a draft never counts as awaiting a share', () {
      final o = Order.fromJson({
        'id': 'o1',
        'stockist': {'id': 's1', 'name': 'X', 'city': 'Y', 'phone': '9876543210'},
        'status': 'draft',
        'orderDate': '2026-08-16T04:00:00.000Z',
        'items': const [],
        'needsShare': true,
      });
      expect(o.awaitingShare, isFalse);
    });

    test('the share fields parse', () {
      final o = Order.fromJson({
        'id': 'o1',
        'stockist': {'id': 's1', 'name': 'X', 'city': 'Y', 'phone': '9876543210'},
        'status': 'dispatched',
        'orderDate': '2026-08-16T04:00:00.000Z',
        'items': const [],
        'needsShare': true,
        'lastSharedAt': '2026-08-15T10:00:00.000Z',
        'lastSharedStatus': 'confirmed',
        'lastSharedVia': 'manual',
      });
      expect(o.awaitingShare, isTrue);
      expect(o.lastSharedStatus, OrderStatus.confirmed);
      expect(o.lastSharedVia, 'manual');
      // Rendered as a time, so it must be in device time.
      expect(o.lastSharedAt!.isUtc, isFalse);
    });

    test('phone2 stands in when the primary number is missing', () {
      final o = Order.fromJson({
        'id': 'o1',
        'stockist': {'id': 's1', 'name': 'X', 'city': 'Y', 'phone2': '9876543210'},
        'status': 'dispatched',
        'orderDate': '2026-08-16T04:00:00.000Z',
        'items': const [],
      });
      expect(o.stockistPhone, '9876543210');
    });
  });

  group('the workflow is wired the way it was specified', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();
    final api = File('lib/core/api/orders_api.dart').readAsStringSync();

    test('marking as shared happens only after the rep confirms', () {
      // Not on opening WhatsApp: a deep link reports that the app opened, never
      // that send was pressed.
      final fn = screen.substring(screen.indexOf('Future<void> _shareOrder('));
      final body = fn.substring(0, fn.indexOf('Future<void> _shareAllPending('));
      final confirmAt = body.indexOf('confirmSent(');
      final markAt = body.indexOf('markShared(');
      expect(confirmAt, greaterThan(0));
      expect(markAt, greaterThan(confirmAt));
      expect(body, contains('if (!sent'));
    });

    test('WhatsApp failure falls back to the system sheet', () {
      // Otherwise a device without WhatsApp gets a button that does nothing.
      expect(screen, contains('if (!opened'));
      expect(screen, contains('shareViaSystemSheet'));
    });

    test('bulk sends one message per customer, not per order', () {
      expect(screen, contains('byCustomer.putIfAbsent(o.stockistId'));
      expect(screen, contains('composeBulkMessage(orders,'));
    });

    test('both share paths sign with the company name', () {
      expect(screen, contains('composeOrderMessage(order, companyName: _companyName)'));
      expect(screen, contains('composeBulkMessage(orders, companyName: company)'));
    });

    test('branding is subscribed to, not read cold at share time', () {
      // `ref.read` on a provider nothing has subscribed to returns loading, so
      // the first share of a session would go out unsigned.
      expect(screen, contains('ref.watch(tenantBrandingProvider)'));
    });

    test('bulk marks every order the digest covered', () {
      final fn = screen.substring(screen.indexOf('Future<void> _shareAllPending('));
      expect(fn.substring(0, 3500), contains('for (final o in orders)'));
    });

    test('one failed mark does not abandon the rest of the run', () {
      final fn = screen.substring(screen.indexOf('Future<void> _shareAllPending('));
      expect(fn.substring(0, 3500), contains('} catch (_) {'));
    });

    test('the needs-share filter reaches the request', () {
      // A filter that never reaches the query is the dead-filter bug again.
      expect(api, contains("if (needsShare) 'needsShare': true"));
      expect(api, contains('needsShare: filters.needsShare'));
    });

    test('the filter is part of the provider key, so toggling refetches', () {
      expect(api, contains('other.needsShare == needsShare'));
      expect(api, contains('needsShare, paymentStatus, page)'));
    });

    test('clearing filters clears the needs-share narrowing too', () {
      expect(api, contains('&& !needsShare'));
    });
  });

  group('the catch-up run covers everything, not just the page', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();
    final api = File('lib/core/api/orders_api.dart').readAsStringSync();

    test('it asks the server for pending orders rather than reading the page', () {
      // Reading `page.items` meant a rep with four pages would "update all" and
      // silently leave three pages untouched.
      final fn = screen.substring(screen.indexOf('Future<void> _shareAllPending('));
      final body = fn.substring(0, 2000);
      expect(body, contains('pendingShare('));
      expect(body, isNot(contains('orderListProvider(_filters)).valueOrNull')));
    });

    test('the fetch pages through the server rather than taking one batch', () {
      expect(api, contains('while (page <= totalPages'));
    });

    test('it is capped, and says so rather than stopping quietly', () {
      expect(api, contains('int maxOrders = 200'));
      expect(api, contains('truncated'));
      expect(screen, contains('More remain beyond this batch'));
    });

    test('the button cannot be tapped twice while gathering', () {
      expect(screen, contains('onPressed: busy ? null : onShareAll'));
    });
  });

  group('the list scrolls instead of paging', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();
    final api = File('lib/core/api/orders_api.dart').readAsStringSync();

    test('the page buttons are gone', () {
      expect(screen, isNot(contains('class _Pagination')));
      expect(screen, isNot(contains('onPageChanged')));
    });

    test('scrolling near the end loads the next page', () {
      expect(screen, contains('maxScrollExtent - 400'));
      expect(screen, contains('void _loadMore(OrderPage page)'));
    });

    test('rows accumulate across pages', () {
      expect(screen, contains('final items = accumulate(result);'));
    });

    test('every filter change restarts paging', () {
      // Page 3 of an old result set describes nothing in a new one.
      expect(screen, contains('void _resetPaging()'));
      expect('_resetPaging()'.allMatches(screen).length, greaterThanOrEqualTo(5));
    });

    test('refresh returns to page one before refetching', () {
      final fn = screen.substring(screen.indexOf('onRefresh: () async {'));
      expect(fn.substring(0, 500), contains('_resetPaging()'));
    });

    test('payment status is filtered by the server, not the loaded page', () {
      // It is derived from two columns, so it can be expressed in SQL — and
      // filtering a page after the fact called the rest of the result set paid.
      expect(api, contains("if (paymentStatus != null) 'paymentStatus': paymentStatus.name"));
      expect(screen, isNot(contains('result.items.where((o) => o.paymentStatus')));
    });

    test('payment status is part of the provider key', () {
      expect(api, contains('other.paymentStatus == paymentStatus'));
    });

    test('saving a new order reveals the refreshed draft list', () {
      final openForm = screen.substring(screen.indexOf('Future<void> _openForm'));
      expect(openForm.substring(0, 1800),
          contains('const OrderFilters(status: OrderStatus.draft)'));
      expect(openForm.substring(0, 1800), contains('_resetPaging()'));
      expect(screen, contains("Text(_isEdit ? 'Save changes' : 'Save draft')"));
      expect(screen, isNot(contains("Text(_isEdit ? 'Save changes' : 'Place order')")));
    });
  });

  // The header carried seven numbers in seven bordered boxes — a 2x2 KPI grid
  // over a five-column status strip — before a single order came into view.
  // Replaced by one gradient panel in the same language as My Day and the
  // Daily Plan, with the pipeline still doubling as the status filter.
  group('the header reads like the rest of the app', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();

    test('the boxed KPI grid is gone', () {
      expect(screen, isNot(contains('PrKpiCard')));
      expect(screen, isNot(contains('class _KpiStrip')));
    });

    test('one gradient panel, as on the Daily Plan', () {
      expect(screen, contains('gradient: AppGradients.brand'));
      expect(screen, contains('class _OrdersHero'));
    });

    test('the pipeline is still the status filter', () {
      // Restyling it must not cost the behaviour: tapping a stage narrows the
      // list, and tapping it again clears it.
      expect(screen, contains('_filters.status == status ? null : status'));
    });

    test('changing the status filter restarts paging', () {
      final call = screen.substring(screen.indexOf('onSelected: (status) => setState'));
      expect(call.substring(0, 300), contains('_resetPaging()'));
    });

    test('a failed summary says so instead of rendering nothing', () {
      // The old strip returned an empty box on error, which looked exactly like
      // a tenant with no orders.
      expect(screen, contains('Totals unavailable'));
    });

    test('the pipeline scrolls rather than dividing the width five ways', () {
      final pipeline = screen.substring(screen.indexOf('class _StatusPipeline'));
      expect(pipeline.substring(0, 2500), contains('scrollDirection: Axis.horizontal'));
    });
  });

  group('the order form uses an order-book product selector', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();
    final picker = File('lib/shared/widgets/product_multi_picker_sheet.dart').readAsStringSync();

    test('the stockist field is no longer a raw dropdown', () {
      final form = screen.substring(screen.indexOf('class OrderFormSheet'));
      final stockistField = form.substring(0, form.indexOf('ORDER ITEMS'));
      expect(stockistField, isNot(contains('DropdownButtonFormField')));
      expect(stockistField, contains('_pickOrderStockist('));
    });

    test('products are selected together, not one dropdown per line', () {
      final card = screen.substring(screen.indexOf('class _OrderLineCard'));
      expect(card, isNot(contains('DropdownButtonFormField')));
      expect(card, isNot(contains('_PickerField(')));
      expect(screen, contains('showProductMultiPickerSheet('));
      expect(picker, contains('Select all filtered'));
      expect(picker, contains('CheckboxListTile'));
    });

    test('a required picker offers no "All" — dismissing must not clear the field', () {
      final pickStockist = screen.substring(screen.indexOf('Future<void> _pickOrderStockist('));
      expect(pickStockist.substring(0, 700), contains("pickOrderParty(context, 'stockist', primary: true)"));
      expect(pickStockist.substring(0, 700), contains('picked != null && mounted'));
    });

    test('selection fills PTS from the master without falling back to MRP', () {
      final select = screen.substring(screen.indexOf('Future<void> _selectProducts('));
      expect(select.substring(0, 1800), contains('..unitPrice = product.pts ?? 0'));
      expect(select.substring(0, 1800), isNot(contains('product.mrp')));
      final card = screen.substring(screen.indexOf('class _OrderLineCard'));
      expect(card, contains('fixed master price'));
      expect(card, isNot(contains("labelText: 'PTS ₹'")));
    });
  });

  group('low stock is surfaced while placing the order, not after', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();

    test('the product picker shows company stock per row', () {
      final picker = File('lib/shared/widgets/product_multi_picker_sheet.dart').readAsStringSync();
      expect(screen, contains('showCompanyStock: true'));
      // In the product's own unit, e.g. "40 strips in stock".
      expect(picker, contains("' · \${product.units.quantity(product.stock)} in stock'"));
    });

    test('the chosen line shows the same badge once a product is picked', () {
      final card = screen.substring(screen.indexOf('class _OrderLineCard'));
      expect(card, contains('_StockBadge(product: selected, dense: true)'));
    });

    test('the badge reads the same rule the manager-facing alert uses', () {
      final badge = screen.substring(screen.indexOf('class _StockBadge'));
      expect(badge.substring(0, 800), contains('product.isLowStock'));
    });
  });

  group('an order rejected for insufficient stock says which product', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();

    test('the save error switch has a case for it', () {
      expect(screen, contains("422 when code == 'INSUFFICIENT_STOCK' => _shortfallMessage(data)"));
    });

    test('the message names the product and what remains, not a bare rejection', () {
      final fn = screen.substring(screen.indexOf('String _shortfallMessage('));
      final body = fn.substring(0, fn.indexOf('Future<void> _save('));
      expect(body, contains("'\$name (only \$available left)'"));
    });
  });

  group('WhatsApp is labelled with WhatsApp', () {
    final screen = File('lib/features/orders/orders_screen.dart').readAsStringSync();

    test('the generic chat glyph is gone from every share affordance', () {
      expect(screen, isNot(contains('Icons.chat')));
      expect(screen, isNot(contains('Color(0xFF25D366)')));
    });

    test('the mark appears on the sheet, the bulk button and the card', () {
      expect('WhatsAppMark('.allMatches(screen).length, greaterThanOrEqualTo(3));
    });

    test('the brand colour has one definition', () {
      // Three copies of the same hex is how one of them ends up wrong.
      final mark = File('lib/shared/widgets/whatsapp_mark.dart').readAsStringSync();
      expect(mark, contains('static const Color brandGreen = Color(0xFF25D366)'));
      expect(screen, contains('WhatsAppMark.brandGreen'));
    });

    test('the button uses the mark\'s own colours, not a forced tint', () {
      // A white tint over the whole asset flattened the two-tone logo (green
      // bubble + white handset drawn on top of it, not a transparent cutout)
      // to a blank white disc — the icon read as missing on a green button
      // even though it painted without throwing. Left unfiltered, the bubble
      // blends into the button's own green and the handset shows white.
      final button = screen.substring(screen.indexOf("backgroundColor: WhatsAppMark.brandGreen"));
      final icon = button.substring(0, button.indexOf('label: Text'));
      expect(icon, contains('WhatsAppMark(size: 16)'));
      expect(icon, isNot(contains('WhatsAppMark(size: 16, color:')));
    });
  });
}
