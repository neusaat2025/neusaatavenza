import 'package:intl/intl.dart';

import '../../core/api/pob_api.dart';

/// Telling a chemist where their secondary order stands.
///
/// The phone normalisation, the `wa.me` deep link, the system sheet and the
/// "did you actually send it?" confirmation are deliberately *not* duplicated
/// here — they are imported from `features/orders/order_share.dart`, because a
/// second copy of `normalisePhone` is a second place for a number to be sent to
/// the wrong chat. Only the message text differs, and it differs because a
/// secondary order has no payment ledger: there is no outstanding balance to
/// quote, so quoting one would be inventing a figure.
final _currency = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final _date = DateFormat('d MMM yyyy');

/// A short human reference for a secondary order.
///
/// Prefers the invoice number, because that is what the chemist will quote
/// back. Falls back to the tail of the id — the same rule the server uses when
/// it composes an automatic message (`id.slice(-6).toUpperCase()`), so a
/// chemist never sees two different references for one order.
String pobRef(PobOrder order) {
  final invoice = order.invoiceNo;
  if (invoice != null && invoice.trim().isNotEmpty) return invoice.trim();
  return order.id.length <= 6
      ? order.id.toUpperCase()
      : order.id.substring(order.id.length - 6).toUpperCase();
}

/// `in_transit` -> `In Transit`, matching what the app shows the rep.
String pobStatusLabel(String status) => status
    .split('_')
    .map((word) => word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}')
    .join(' ');

/// The message body for one order.
///
/// Deliberately plain text: it has to survive WhatsApp, SMS and email equally,
/// and a rep may edit it before sending. No line-item dump — the chemist placed
/// the order and knows what is in it; what they want from a status update is
/// the reference, where it stands, and what it is worth.
String composePobMessage(PobOrder order, {String? companyName}) {
  final lines = <String>[
    'Hello ${order.chemistName},',
    '',
    'Order ${pobRef(order)} — ${pobStatusLabel(order.status)}',
    'Placed: ${_date.format(order.orderDate)}',
    '${order.customLines.isEmpty ? 'Value' : 'Priced subtotal'}: ${_currency.format(order.total)}',
    if (order.customLines.isNotEmpty) '${order.customLines.length} custom product(s) awaiting a Stockist quote; final value is not yet confirmed.',
  ];

  if (order.stockistName != null) {
    // Which distributor is servicing it — the chemist's next call if they want
    // to chase delivery.
    lines.add('Supplied via: ${order.stockistName}');
  }
  if (order.deliveryDate != null) {
    lines.add('Delivery: ${_date.format(order.deliveryDate!)}');
  }

  lines
    ..add('')
    ..add('Thank you${companyName == null ? '' : ',\n$companyName'}');

  return lines.join('\n');
}

/// One message covering every open order for a single chemist.
///
/// Grouped by customer rather than by order: a chemist with four open orders
/// should get one message listing all four, not four notifications. That is
/// fewer taps for the rep and a more useful read for the chemist.
String composePobBulkMessage(List<PobOrder> orders, {String? companyName}) {
  final name = orders.first.chemistName;
  final lines = <String>[
    'Hello $name,',
    '',
    'Update on your ${orders.length} order${orders.length == 1 ? '' : 's'}:',
    '',
  ];

  for (final o in orders) {
    lines.add('• ${pobRef(o)} — ${pobStatusLabel(o.status)} · ${_currency.format(o.total)}${o.customLines.isEmpty ? '' : ' priced subtotal; ${o.customLines.length} custom product(s) awaiting quote'}');
  }

  lines
    ..add('')
    ..add('Thank you${companyName == null ? '' : ',\n$companyName'}');

  return lines.join('\n');
}
