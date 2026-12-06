import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/inventory_api.dart';
import '../../core/models/product_units.dart';
import '../../core/rbac/permissions.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/kpi_metric_card.dart';
import '../../shared/widgets/skeleton.dart';
import 'chemist_inventory_tab.dart';
import 'company_stock_tab.dart';
import 'expiry_tracker_tab.dart';
import 'gap_analytics_tab.dart';
import 'stockist_inventory_tab.dart';

final currencyFmt = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 0);
final currencyFmt2 = NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 2);
final shortDateFmt = DateFormat('d MMM yy');
final longDateFmt = DateFormat('d MMM yyyy');

/// Inventory Hub — five tabs tracking stock from company godown through
/// stockist depots to chemist shelves.
///
/// Mobile previously showed only the Company tab's raw product list (via the
/// generic module screen hitting `/inventory/company` alone), with no
/// batch breakdown, no actions, and no access to Stockist/Chemist/Expiry/Gap
/// at all. This is the full five-tab hub web has, rebuilt natively.
///
/// Not ported: Excel export and the .xlsx bulk-upload flows for products and
/// batches. Every other module with a bulk-upload/export pair in this app
/// (Stockists, Farms, Schemes) made the same call for the same reason — it is
/// a desk workflow (open a spreadsheet, edit, re-upload) that doesn't fit a
/// field app, and there is no spreadsheet package in this project's
/// dependencies to build it from.
class InventoryScreen extends ConsumerStatefulWidget {
  const InventoryScreen({this.lowStockOnly = false, super.key});
  final bool lowStockOnly;

  @override
  ConsumerState<InventoryScreen> createState() => _InventoryScreenState();
}

class _InventoryScreenState extends ConsumerState<InventoryScreen> with SingleTickerProviderStateMixin {
  late final TabController _tab;

  static const _tabs = ['Company', 'Stockist', 'Chemist', 'Expiry', 'Gap'];

  @override
  void initState() {
    super.initState();
    _tab = TabController(length: _tabs.length, vsync: this);
  }

  @override
  void dispose() {
    _tab.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (ref.watch(permissionsProvider).valueOrNull?.isWarehouse ?? false) {
      return DefaultTabController(length: 2, child: Scaffold(body: Column(children: [const TabBar(tabs: [Tab(text: 'Company stock'), Tab(text: 'Expiry')]), Expanded(child: TabBarView(children: [CompanyStockTab(lowStockOnly: widget.lowStockOnly), const ExpiryTrackerTab()]))])));
    }
    return Scaffold(
      // The KPI cards and the supply-chain banner scroll away; the tab bar and
      // each tab's own search and filters stay put.
      //
      // As a Column all five bands were pinned, which on a 360×780 handset left
      // the product list 127dp — 16% of the screen, under one card — and no
      // amount of scrolling could reclaim any of it. The KPI grid alone is
      // 276dp there (two columns, two rows) and the banner another ~175dp:
      // 459dp of standing context above a 127dp list.
      //
      // Both are page-level orientation you read once, not controls you reach
      // for repeatedly, so they are the right things to move. The filters are
      // the opposite — you change a category, look, change it again — so those
      // stay reachable at all times, which is why they live in the body rather
      // than up here.
      body: NestedScrollView(
        headerSliverBuilder: (context, _) => [
          const SliverToBoxAdapter(child: _KpiStrip()),
          const SliverToBoxAdapter(child: _SupplyChainBanner()),
          // Pinned so tabs are always switchable. `PinnedHeaderSliver` takes an
          // ordinary child, so the tab bar's height stays whatever the theme
          // and the badge text make it — a SliverPersistentHeader would have
          // needed that height hard-coded, and it changes with text scale.
          PinnedHeaderSliver(
            child: Material(
              color: Theme.of(context).colorScheme.surface,
              child: Consumer(
                builder: (context, ref, _) {
                  final company = ref.watch(companyStockProvider).valueOrNull ?? const <CompanyStockItem>[];
                  final lowStockCount = company.where((p) => p.isLow).length;
                  final criticalExpiryCount = company
                      .expand((p) => p.batches)
                      .where((b) => b.daysLeft <= 30)
                      .length;
                  return TabBar(
                    controller: _tab,
                    isScrollable: true,
                    tabAlignment: TabAlignment.start,
                    tabs: [
                      _tabWithBadge(_tabs[0], lowStockCount, AppColors.warning),
                      Tab(text: _tabs[1]),
                      Tab(text: _tabs[2]),
                      _tabWithBadge(_tabs[3], criticalExpiryCount, AppColors.danger),
                      Tab(text: _tabs[4]),
                    ],
                  );
                },
              ),
            ),
          ),
        ],
        // Each tab keeps its own `Column(filters…, Expanded(ListView))`. Their
        // lists take no explicit controller, so they attach to the inner
        // PrimaryScrollController this provides and drive the header collapse
        // without any of the five tabs needing to know it exists.
        body: TabBarView(
          controller: _tab,
          children: [
            CompanyStockTab(lowStockOnly: widget.lowStockOnly),
            const StockistInventoryTab(),
            const ChemistInventoryTab(),
            const ExpiryTrackerTab(),
            const GapAnalyticsTab(),
          ],
        ),
      ),
    );
  }

  Widget _tabWithBadge(String label, int count, Color color) {
    if (count <= 0) return Tab(text: label);
    return Tab(
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(label),
          const SizedBox(width: 4),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
            decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(AppRadius.full)),
            child: Text('$count', style: AppTextStyles.labelSm.copyWith(color: Colors.white, fontSize: 10)),
          ),
        ],
      ),
    );
  }
}

/// Page-level KPI chips. These read the Company-tab data regardless of which
/// tab is active, matching web exactly — the numbers don't change when you
/// switch to Stockist/Chemist/Expiry/Gap.
class _KpiStrip extends ConsumerWidget {
  const _KpiStrip();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final company = ref.watch(companyStockProvider);

    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpacing.md, AppSpacing.sm, AppSpacing.md, 0),
      child: company.when(
        loading: () => const ResponsiveGrid(
          minItemWidth: 155,
          children: [
            SkeletonBox(height: 96, radius: AppRadius.lg),
            SkeletonBox(height: 96, radius: AppRadius.lg),
            SkeletonBox(height: 96, radius: AppRadius.lg),
            SkeletonBox(height: 96, radius: AppRadius.lg),
          ],
        ),
        error: (_, __) => Container(
          padding: const EdgeInsets.all(AppSpacing.md),
          decoration: BoxDecoration(
            color: AppColors.danger.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(AppRadius.lg),
          ),
          child: Row(
            children: [
              const Icon(Icons.cloud_off_outlined, size: 18, color: AppColors.danger),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Text('Could not load the stock summary.',
                    style: AppTextStyles.bodySm.copyWith(color: AppColors.danger)),
              ),
              TextButton(
                onPressed: () => ref.invalidate(companyStockProvider),
                child: const Text('Retry'),
              ),
            ],
          ),
        ),
        data: (items) {
          if (items.isEmpty) return const SizedBox.shrink();
          final totalUnits = ProductUnits.summary(items.map((p)=>(quantity:p.stock,units:p.units)));
          final lowStock = items.where((p) => p.isLow).length;
          final nearExpiry = items.expand((p) => p.batches).where((b) => b.daysLeft <= 90).length;

          return ResponsiveGrid(
            minItemWidth: 155,
            children: [
              KpiMetricCard(
                title: 'Total SKUs',
                value: '${items.length}',
                icon: Icons.inventory_2_outlined,
                accentColor: AppColors.brand500,
                subtitle: 'Products tracked',
              ),
              KpiMetricCard(
                title: 'Stock by unit',
                value: totalUnits,
                icon: Icons.widgets_outlined,
                accentColor: AppColors.info,
                subtitle: 'Across all SKUs',
              ),
              KpiMetricCard(
                title: 'Low stock',
                value: '$lowStock',
                icon: Icons.warning_amber_rounded,
                accentColor: lowStock > 0 ? AppColors.warning : AppColors.success,
                subtitle: lowStock > 0 ? 'Below reorder level' : 'All healthy',
                trendText: lowStock > 0 ? 'Needs GRN' : 'On track',
                isPositiveTrend: lowStock == 0,
              ),
              KpiMetricCard(
                title: 'Near expiry',
                value: '$nearExpiry',
                icon: Icons.event_busy_outlined,
                accentColor: nearExpiry > 0 ? AppColors.danger : AppColors.success,
                subtitle: 'Within 90 days',
                trendText: nearExpiry > 0 ? 'Review batches' : 'Clear',
                isPositiveTrend: nearExpiry == 0,
              ),
            ],
          );
        },
      ),
    );
  }
}

/// Production → Godown → Stockist → Chemist → Patient, matching web's
/// `SupplyChainBanner`.
class _SupplyChainBanner extends ConsumerWidget {
  const _SupplyChainBanner();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    final company = ref.watch(companyStockProvider).valueOrNull;
    final totalUnits = ProductUnits.summary((company ?? []).map((p)=>(quantity:p.stock,units:p.units)));

    final steps = <(IconData, String, String)>[
      (Icons.add_box_outlined, 'Production / GRN', 'Add stock via GRN'),
      (Icons.warehouse_outlined, 'Company Godown', totalUnits),
      (Icons.store_outlined, 'Stockist / Depot', 'Primary sale'),
      (Icons.medication_outlined, 'Chemist / Pharmacy', 'Secondary sale'),
      (Icons.person_outline, 'Patient', 'End consumer'),
    ];

    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpacing.md, AppSpacing.sm, AppSpacing.md, AppSpacing.sm),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (var i = 0; i < steps.length; i++) ...[
                  if (i > 0) Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 2),
                    child: Icon(Icons.chevron_right, size: 16, color: muted),
                  ),
                  _SupplyChainStep(icon: steps[i].$1, label: steps[i].$2, sub: steps[i].$3),
                ],
              ],
            ),
          ),
          const SizedBox(height: 2),
          Text(
            '${company?.length ?? 0} products tracked · Stock flows left to right · Use GRN to add stock at company level',
            style: AppTextStyles.labelSm.copyWith(color: muted),
          ),
        ],
      ),
    );
  }
}

class _SupplyChainStep extends StatelessWidget {
  const _SupplyChainStep({required this.icon, required this.label, required this.sub});
  final IconData icon;
  final String label;
  final String sub;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    // Tester finding TC19: "the contents inside the company, stockist,
    // chemist… are not fully displayed".
    //
    // The cell was a hard `SizedBox(width: 92)` with the label ellipsised at
    // 10px and the value at 9px on a single line. "Stockist / Depot" and
    // "Chemist / Pharmacy" cannot fit that, and the sub-caption carries the
    // actual figure — "1,240 units" — so truncating it removed the only number
    // on the strip.
    //
    // The row this sits in is already horizontally scrollable, so the width cap
    // bought nothing: it truncated text on a surface that could simply have
    // been longer. A minimum keeps the stages evenly spaced; the maximum lets a
    // long label breathe, and both text styles now use the token sizes rather
    // than ad-hoc 9px and 10px.
    return ConstrainedBox(
      constraints: const BoxConstraints(minWidth: 92, maxWidth: 132),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: AppColors.brand500.withValues(alpha: 0.1),
              shape: BoxShape.circle,
            ),
            child: Icon(icon, size: 16, color: AppColors.brand500),
          ),
          const SizedBox(height: 4),
          Text(label,
              textAlign: TextAlign.center,
              maxLines: 2,
              style: AppTextStyles.labelSm.copyWith(fontWeight: FontWeight.w600)),
          const SizedBox(height: 1),
          Text(sub,
              textAlign: TextAlign.center,
              // Two lines: the value is the point of the cell, and a stage
              // whose figure grows to "12,480 units" must still read.
              maxLines: 2,
              style: AppTextStyles.labelSm.copyWith(color: muted)),
        ],
      ),
    );
  }
}
