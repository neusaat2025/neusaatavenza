import 'package:intl/intl.dart';

/// Formats an instant in India Standard Time regardless of device timezone.
String formatIst(DateTime value, {String pattern = 'dd MMM yyyy, hh:mm a'}) {
  final ist = value.toUtc().add(const Duration(hours: 5, minutes: 30));
  return '${DateFormat(pattern).format(ist)} IST';
}
