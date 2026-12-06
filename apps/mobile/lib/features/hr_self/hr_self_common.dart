import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/hr_self_api.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_badge.dart';
import '../../shared/widgets/pr_refresh_indicator.dart';

/// Formatting and the small pieces the self-service screens share, worded as
/// the web People pages word them.

/// "2026-12-05" as "5 Dec 2026". Parsed as a calendar day, never as an
/// instant, so it cannot shift a day in another time zone.
String fmtDay(String day) {
  final d = DateTime.tryParse(day.length >= 10 ? day.substring(0, 10) : day);
  return d == null ? day : DateFormat('d MMM yyyy').format(d);
}

/// "Fri" for a day.
String weekday(String day) {
  final d = DateTime.tryParse(day);
  return d == null ? '' : DateFormat('EEE').format(d);
}

/// A day as the API wants it.
String isoDay(DateTime d) => DateFormat('yyyy-MM-dd').format(d);

String _trim(double n) => n == n.roundToDouble() ? n.toInt().toString() : n.toStringAsFixed(2).replaceAll(RegExp(r'0$'), '');

String dayCount(double n) => '${_trim(n)} ${n == 1 ? 'day' : 'days'}';

String hoursText(double? h) => h == null ? '—' : '${_trim(h)} h';

/// Rupees with Indian grouping and paise, as on the payslip.
String money(double n) => NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 2).format(n);

/// Whole rupees, for estimates that are not final.
String rupees(double n) => NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0).format(n);

const halfDayLabels = {'first_half': 'first half', 'second_half': 'second half'};

String leaveDates({required String startDate, required String endDate, String? halfDay}) {
  if (startDate != endDate) return '${fmtDay(startDate)} to ${fmtDay(endDate)}';
  return halfDay == null ? fmtDay(startDate) : '${fmtDay(startDate)}, ${halfDayLabels[halfDay] ?? halfDay}';
}

PrBadgeTone statusTone(RequestStatus s) => switch (s) {
      RequestStatus.pending => PrBadgeTone.warning,
      RequestStatus.approved => PrBadgeTone.success,
      RequestStatus.rejected => PrBadgeTone.danger,
      RequestStatus.cancelled => PrBadgeTone.neutral,
    };

/// The API answers 404 when the person has no employee record yet. That is an
/// answer to show, not a failure to retry.
bool isNoEmployeeRecord(Object error) => ApiFailure.from(error).kind == ApiFailureKind.notFound;

/// Loading, failure and "no employee record" handled once for every screen.
class HrAsyncBody<T> extends StatelessWidget {
  const HrAsyncBody({
    required this.value,
    required this.onRefresh,
    required this.builder,
    this.noRecordText = 'Ask your HR team to add your employee record.',
    super.key,
  });

  final AsyncValue<T> value;
  final Future<void> Function() onRefresh;
  final List<Widget> Function(T data) builder;
  final String noRecordText;

  @override
  Widget build(BuildContext context) {
    final data = value.valueOrNull;
    if (data == null && value.hasError) {
      final error = value.error!;
      final child = isNoEmployeeRecord(error)
          ? EmptyStateView(icon: Icons.badge_outlined, title: 'No employee record yet', description: noRecordText)
          : PrErrorView(message: ApiFailure.from(error).userMessage, onRetry: onRefresh);
      return PrRefreshIndicator(
        onRefresh: onRefresh,
        child: ListView(padding: const EdgeInsets.all(24), children: [const SizedBox(height: 48), child]),
      );
    }
    if (data == null) return const Center(child: CircularProgressIndicator());
    return PrRefreshIndicator(
      onRefresh: onRefresh,
      child: ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 96), children: builder(data)),
    );
  }
}

class HrSection extends StatelessWidget {
  const HrSection(this.title, {this.trailing, super.key});
  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 20, bottom: 8),
        child: Row(children: [
          Expanded(child: Text(title, style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700))),
          if (trailing != null) trailing!,
        ]),
      );
}

class HrMuted extends StatelessWidget {
  const HrMuted(this.text, {super.key});
  final String text;
  @override
  Widget build(BuildContext context) =>
      Text(text, style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant));
}

/// Asks for a reason. [required] reasons need three characters, as the API
/// checks. Returns null when the person backs out.
Future<String?> askReason(
  BuildContext context, {
  required String title,
  String? message,
  required String confirm,
  bool required = true,
  String label = 'Reason',
}) {
  final controller = TextEditingController();
  return showDialog<String>(
    context: context,
    builder: (context) => StatefulBuilder(
      builder: (context, setState) {
        final ok = !required || controller.text.trim().length >= 3;
        return AlertDialog(
          title: Text(title),
          content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (message != null) ...[Text(message), const SizedBox(height: 12)],
            TextField(
              controller: controller,
              autofocus: true,
              maxLength: 1000,
              minLines: 1,
              maxLines: 4,
              decoration: InputDecoration(labelText: required ? label : '$label (optional)'),
              onChanged: (_) => setState(() {}),
            ),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context), child: const Text('Back')),
            FilledButton(onPressed: ok ? () => Navigator.pop(context, controller.text.trim()) : null, child: Text(confirm)),
          ],
        );
      },
    ),
  );
}

/// Approve, or reject with a reason. Returns null when nothing was decided.
Future<({bool approve, String? note})?> askDecision(BuildContext context, {required String title, String? message}) async {
  final choice = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: message == null ? null : Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Back')),
        OutlinedButton(onPressed: () => Navigator.pop(context, false), child: const Text('Reject')),
        FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Approve')),
      ],
    ),
  );
  if (choice == null || !context.mounted) return null;
  if (choice) return (approve: true, note: null);
  final note = await askReason(context, title: 'Reason for rejecting', confirm: 'Reject');
  return note == null ? null : (approve: false, note: note);
}
