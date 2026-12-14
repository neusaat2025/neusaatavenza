import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/hr_self_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_badge.dart';
import 'hr_self_common.dart';

/// The rep's own incentives (Step 1, Pro): an estimate for each running scheme
/// that covers them, and their approved and paid payouts. The same API and
/// wording as the "My incentives" part of the web page `incentives`.

final myIncentivesProvider = FutureProvider.autoDispose<MyIncentives>((ref) => ref.watch(hrSelfApiProvider).myIncentives());

class MyIncentivesScreen extends ConsumerWidget {
  const MyIncentivesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    Future<void> refresh() async {
      ref.invalidate(myIncentivesProvider);
      try {
        await ref.read(myIncentivesProvider.future);
      } catch (_) {}
    }

    return Scaffold(
      // AppShell draws the title bar for module screens.
      body: HrAsyncBody<MyIncentives>(
        value: ref.watch(myIncentivesProvider),
        onRefresh: refresh,
        builder: (m) => [
          if (m.estimates.isEmpty && m.payouts.isEmpty) const HrMuted('No scheme covers you yet.'),
          for (final e in m.estimates) _EstimateCard(e),
          if (m.payouts.isNotEmpty) ...[
            const HrSection('Payouts'),
            for (final p in m.payouts)
              Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  title: Text(p.schemeName),
                  subtitle: Text([
                    p.periodKey,
                    if (p.adjustment != 0) 'adjusted ${rupees(p.adjustment)}${p.adjustmentNote == null ? '' : ': ${p.adjustmentNote}'}',
                    if (p.paidText != null) p.paidText!,
                    if (!p.paid && p.paymentLabel != null) p.paymentLabel!,
                  ].join(' · ')),
                  trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                    Text(rupees(p.net), style: const TextStyle(fontWeight: FontWeight.w600)),
                    PrBadge(p.paid ? 'Paid' : 'Approved', tone: p.paid ? PrBadgeTone.info : PrBadgeTone.success),
                  ]),
                ),
              ),
          ],
        ],
      ),
    );
  }
}

class _EstimateCard extends StatelessWidget {
  const _EstimateCard(this.e);
  final IncentiveEstimate e;

  @override
  Widget build(BuildContext context) {
    final pct = e.achievementPct;
    return Card(
      margin: const EdgeInsets.only(top: 8, bottom: 4),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(child: Text(e.schemeName, style: const TextStyle(fontWeight: FontWeight.w600))),
            PrBadge('Estimate, ${e.periodKey}', tone: PrBadgeTone.info),
          ]),
          const SizedBox(height: 6),
          Text(rupees(e.gross), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
          HrMuted(
              '${pct == null ? 'No sales target set' : '${_pct(pct)}% of target'} · ${rupees(e.sales)} sales · ${e.completedVisits} visits'),
          const SizedBox(height: 6),
          if (e.reason != null)
            Text(e.reason!, style: const TextStyle(color: AppColors.warning))
          else
            for (final c in e.parts)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Expanded(
                      child: Text.rich(TextSpan(
                          text: '${c.label} ',
                          children: [TextSpan(text: c.basis, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant))]))),
                  Text(rupees(c.payout)),
                ]),
              ),
          if (e.capped) const HrMuted('Capped at the scheme\'s limit.'),
          const SizedBox(height: 6),
          const HrMuted('Worked out from your sales so far. The final amount is fixed after the period ends.'),
        ]),
      ),
    );
  }

  static String _pct(double p) => p == p.roundToDouble() ? p.toInt().toString() : p.toStringAsFixed(1);
}
