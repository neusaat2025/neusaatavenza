import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api/orders_api.dart';

/// Sharing an order's status with the customer who placed it.
///
/// The WhatsApp Cloud API already exists server-side (`WhatsAppService`) and
/// fires on status changes — but only for tenants that have configured
/// credentials and opted in. Until then the rep's own WhatsApp does the sending,
/// and both routes record against the same fields on `Order` so the two never
/// disagree about who has been told what.
final _currency = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final _date = DateFormat('d MMM yyyy');

/// A short human reference for an order.
///
/// Prefers the invoice number, because that is what the customer will quote
/// back. Falls back to the tail of the id — the same rule the server uses when
/// it composes an automatic message, so a customer never sees two different
/// references for one order.
String orderRef(Order order) {
  final invoice = order.invoiceNo;
  if (invoice != null && invoice.trim().isNotEmpty) return invoice.trim();
  return order.id.length <= 6
      ? order.id.toUpperCase()
      : order.id.substring(order.id.length - 6).toUpperCase();
}

/// The message body for one order.
///
/// Deliberately plain text: it has to survive WhatsApp, SMS and email equally,
/// and a rep may edit it before sending. No pricing breakdown or product list —
/// the customer placed the order and knows what is in it; what they want from a
/// status update is the reference, where it stands, and what it is worth.
String composeOrderMessage(Order order, {String? companyName}) {
  final lines = <String>[
    'Hello ${order.stockistName},',
    '',
    'Order ${orderRef(order)} — ${order.status.label}',
    'Placed: ${_date.format(order.orderDate)}',
    'Value: ${_currency.format(order.grandTotal)}',
  ];

  if (order.outstanding > 0.01) {
    lines.add('Outstanding: ${_currency.format(order.outstanding)}');
  }
  if (order.deliveryDate != null) {
    lines.add('Delivery: ${_date.format(order.deliveryDate!)}');
  }

  lines
    ..add('')
    ..add('Thank you${companyName == null ? '' : ',\n$companyName'}');

  return lines.join('\n');
}

/// One message covering everything outstanding for a single customer.
///
/// This is what makes catching up practical. Sending one message per order
/// means a customer with four open orders gets four notifications, which reads
/// as spam and is four times the work; one message per customer is both fewer
/// taps for the rep and more useful to the reader.
String composeBulkMessage(List<Order> orders, {String? companyName}) {
  final name = orders.first.stockistName;
  final lines = <String>[
    'Hello $name,',
    '',
    'Update on your ${orders.length} order${orders.length == 1 ? '' : 's'}:',
    '',
  ];

  for (final o in orders) {
    final parts = <String>['• ${orderRef(o)} — ${o.status.label}'];
    if (o.outstanding > 0.01) {
      parts.add('  Outstanding: ${_currency.format(o.outstanding)}');
    }
    lines.addAll(parts);
  }

  lines
    ..add('')
    ..add('Thank you${companyName == null ? '' : ',\n$companyName'}');

  return lines.join('\n');
}

/// Digits only, with an Indian country code when one is missing.
///
/// `wa.me` rejects spaces, dashes and a leading `+`, and silently opens a blank
/// chat for a bare 10-digit number — so a number that looks fine in the app
/// would fail at the point the rep is standing in front of the customer.
String? normalisePhone(String? raw) {
  if (raw == null) return null;
  final digits = raw.replaceAll(RegExp(r'[^0-9]'), '');
  if (digits.isEmpty) return null;
  if (digits.length == 10) return '91$digits';
  // Already carries a country code, or a leading zero to drop.
  if (digits.length == 11 && digits.startsWith('0')) return '91${digits.substring(1)}';
  return digits;
}

/// How the rep chose to send, so the caller knows whether to ask for
/// confirmation. A cancelled sheet should not prompt.
enum ShareRoute { whatsapp, other, cancelled }

/// Opens WhatsApp with the message pre-composed.
///
/// Returns false when WhatsApp is not installed, so the caller can fall back to
/// the system sheet rather than leaving the rep with a dead button.
Future<bool> shareViaWhatsApp({required String phone, required String message}) async {
  final url = Uri.parse('https://wa.me/$phone?text=${Uri.encodeComponent(message)}');
  return launchUrl(url, mode: LaunchMode.externalApplication);
}

/// The system share sheet — SMS, email, anything else installed.
Future<void> shareViaSystemSheet(String message, {String? subject}) async {
  await SharePlus.instance.share(ShareParams(text: message, subject: subject));
}

/// Asks whether the message actually went out.
///
/// Neither a deep link nor the system sheet reports back whether the user
/// pressed send — only that the app opened. Recording a share on open would
/// mark customers as told who were never told, and the whole point of the
/// ledger is that a rep can trust it. So the rep confirms.
Future<bool> confirmSent(BuildContext context, {required String customerName}) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      title: const Text('Did you send it?'),
      content: Text(
        'Mark $customerName as updated only if the message was sent. '
        'Nothing is recorded otherwise.',
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(dialogContext, false),
          child: const Text('Not sent'),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(dialogContext, true),
          child: const Text('Yes, sent'),
        ),
      ],
    ),
  );
  return result ?? false;
}
