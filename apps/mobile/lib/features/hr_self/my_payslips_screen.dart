import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/api_failure.dart';
import '../../core/api/hr_self_api.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state.dart';
import 'hr_self_common.dart';

/// HRMS "Salary & Payslips" (spec 6.15–6.16) for the signed-in person. Only
/// paid payslips are shown, once they are paid, as on the web page
/// `people/payslips`. "Download" opens the share sheet, so the PDF can be
/// saved to Files or sent on.

final myPayslipsProvider =
    FutureProvider.autoDispose.family<PayslipList, int?>((ref, year) => ref.watch(hrSelfApiProvider).myPayslips(year: year));
final payslipProvider = FutureProvider.autoDispose.family<Payslip, String>((ref, id) => ref.watch(hrSelfApiProvider).payslip(id));

class MyPayslipsScreen extends ConsumerStatefulWidget {
  const MyPayslipsScreen({super.key});

  @override
  ConsumerState<MyPayslipsScreen> createState() => _MyPayslipsScreenState();
}

class _MyPayslipsScreenState extends ConsumerState<MyPayslipsScreen> {
  int? _year;
  String? _sharing;

  Future<void> _refresh() async {
    ref.invalidate(myPayslipsProvider(_year));
    try {
      await ref.read(myPayslipsProvider(_year).future);
    } catch (_) {}
  }

  Future<void> _share(PayslipRow p) async {
    setState(() => _sharing = p.id);
    try {
      await ref.read(hrSelfApiProvider).sharePayslipPdf(p);
    } catch (e) {
      if (mounted) showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
    } finally {
      if (mounted) setState(() => _sharing = null);
    }
  }

  // Full screen, above the shell, so it has its own title and download.
  void _open(PayslipRow p) => Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(
        builder: (_) => PayslipScreen(row: p),
      ));

  @override
  Widget build(BuildContext context) {
    final value = ref.watch(myPayslipsProvider(_year));
    return Scaffold(
      // AppShell draws the title bar for module screens.
      body: HrAsyncBody<PayslipList>(
        value: value,
        onRefresh: _refresh,
        builder: (d) {
          final latest = _year == null && d.items.isNotEmpty ? d.items.first : null;
          return [
            const HrMuted('Your payslips appear here once your salary for the month is paid.'),
            if (latest != null)
              Card(
                margin: const EdgeInsets.only(top: 12),
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    HrMuted('Latest salary paid, ${latest.title}'),
                    Text(money(latest.netSalary), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
                    HrMuted('Paid on ${fmtDay(latest.paymentDate)} · ${_n(latest.daysWorked)} of ${_n(latest.totalWorkingDays)} days paid'),
                    const SizedBox(height: 8),
                    OutlinedButton(onPressed: () => _open(latest), child: const Text('View payslip')),
                  ]),
                ),
              ),
            if (d.years.length > 1)
              Align(
                alignment: Alignment.centerLeft,
                child: DropdownButton<int?>(
                  value: _year,
                  items: [
                    const DropdownMenuItem<int?>(value: null, child: Text('All years')),
                    for (final y in d.years) DropdownMenuItem<int?>(value: y, child: Text('$y')),
                  ],
                  onChanged: (y) => setState(() => _year = y),
                ),
              ),
            if (d.items.isEmpty)
              const Padding(
                padding: EdgeInsets.only(top: 32),
                child: EmptyStateView(
                  icon: Icons.account_balance_wallet_outlined,
                  title: 'No payslips yet',
                  description: 'A payslip appears after HR marks that month\'s salary as paid. Ask HR if one is missing.',
                ),
              ),
            const SizedBox(height: 8),
            for (final p in d.items)
              Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  onTap: () => _open(p),
                  title: Text(p.title),
                  subtitle: Text('Paid on ${fmtDay(p.paymentDate)} · ${_n(p.daysWorked)} of ${_n(p.totalWorkingDays)} days paid'),
                  trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                    Text(money(p.netSalary), style: const TextStyle(fontWeight: FontWeight.w600)),
                    IconButton(
                      tooltip: 'Download payslip for ${p.title}',
                      onPressed: _sharing == null ? () => _share(p) : null,
                      icon: _sharing == p.id
                          ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2))
                          : const Icon(Icons.download_outlined),
                    ),
                  ]),
                ),
              ),
          ];
        },
      ),
    );
  }
}

String _n(double n) => n == n.roundToDouble() ? n.toInt().toString() : n.toString();

class PayslipScreen extends ConsumerStatefulWidget {
  const PayslipScreen({required this.row, super.key});
  final PayslipRow row;

  @override
  ConsumerState<PayslipScreen> createState() => _PayslipScreenState();
}

class _PayslipScreenState extends ConsumerState<PayslipScreen> {
  bool _sharing = false;

  Future<void> _refresh() async {
    ref.invalidate(payslipProvider(widget.row.id));
    try {
      await ref.read(payslipProvider(widget.row.id).future);
    } catch (_) {}
  }

  Future<void> _share() async {
    setState(() => _sharing = true);
    try {
      await ref.read(hrSelfApiProvider).sharePayslipPdf(widget.row);
    } catch (e) {
      if (mounted) showAppSnack(context, ApiFailure.from(e).userMessage, error: true);
    } finally {
      if (mounted) setState(() => _sharing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final value = ref.watch(payslipProvider(widget.row.id));
    return Scaffold(
      appBar: AppBar(title: Text('Payslip, ${widget.row.title}'), actions: [
        IconButton(
          tooltip: 'Download PDF',
          onPressed: _sharing ? null : _share,
          icon: _sharing
              ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2))
              : const Icon(Icons.download_outlined),
        ),
      ]),
      body: HrAsyncBody<Payslip>(
        value: value,
        onRefresh: _refresh,
        builder: (p) => [
          Text(p.employeeName, style: Theme.of(context).textTheme.titleMedium),
          HrMuted([if (p.employeeCode != null) p.employeeCode!, if (p.designation != null) p.designation!].join(' · ')),
          HrMuted('${fmtDay(p.periodStart)} to ${fmtDay(p.periodEnd)} · paid on ${fmtDay(p.paymentDate)}'),
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const HrMuted('Net salary'),
                Text(money(p.netSalary), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
                if (p.netInWords.isNotEmpty) HrMuted(p.netInWords),
              ]),
            ),
          ),
          const HrSection('Days'),
          _Line('Working days', _n(p.daysTotal)),
          _Line('Paid days', _n(p.daysPaid)),
          if (p.daysUnpaid > 0) _Line('Unpaid days', _n(p.daysUnpaid)),
          if (p.compOffDays > 0) _Line('Comp-off days', _n(p.compOffDays)),
          const HrSection('Earnings'),
          for (final l in p.earnings) _Line(l.label, money(l.amount)),
          _Line('Total earnings', money(p.totalEarnings), bold: true),
          const HrSection('Deductions'),
          if (p.deductions.isEmpty) const HrMuted('None'),
          for (final l in p.deductions) _Line(l.label, money(l.amount)),
          _Line('Total deductions', money(p.totalDeductions), bold: true),
          if (p.employerPf > 0 || p.employerEsi > 0) ...[
            const HrSection('Paid by the company, not deducted'),
            if (p.employerPf > 0) _Line('Employer PF', money(p.employerPf)),
            if (p.employerEsi > 0) _Line('Employer ESI', money(p.employerEsi)),
          ],
        ],
      ),
    );
  }
}

class _Line extends StatelessWidget {
  const _Line(this.label, this.value, {this.bold = false});
  final String label;
  final String value;
  final bool bold;

  @override
  Widget build(BuildContext context) {
    final style = bold ? const TextStyle(fontWeight: FontWeight.w700) : null;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(children: [Expanded(child: Text(label, style: style)), Text(value, style: style)]),
    );
  }
}
