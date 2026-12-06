import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/reports_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/adaptive_layout.dart';
import '../../shared/widgets/app_snack.dart';
import '../../shared/widgets/empty_state_widget.dart';
import '../../shared/widgets/pr_search_field.dart';
import '../../shared/widgets/shimmer_skeleton.dart';
import 'generate_report_sheet.dart';

/// The reports catalogue.
///
/// There was no reports screen before this: `app_module.dart` pointed the
/// generic `operational_module_screen` at `/reports/audit`, so the module showed
/// a *log of past downloads* and hid report generation behind the "create"
/// button. With sixty reports that is unusable — a rep looking for their expense
/// statement had no way to find it.
///
/// Everything here comes from `GET /reports/catalogue`, which returns only what
/// the signed-in user may run. A rep sees the handful scoped to their own data;
/// the screen itself contains no role logic and names no report.
class ReportsScreen extends ConsumerStatefulWidget {
  const ReportsScreen({this.workspace = 'standard', super.key});
  final String workspace;

  @override
  ConsumerState<ReportsScreen> createState() => _ReportsScreenState();
}

class _ReportsScreenState extends ConsumerState<ReportsScreen> {
  String _search = '';
  String? _category;
  int _tab = 0;

  Future<void> _open(ReportEntry report) async {
    final queued = await showAdaptiveSheet<bool>(
      guarded: true,
      context: context,
      builder: (_) =>
          GenerateReportSheet(report: report, workspace: widget.workspace),
    );
    if (queued == true && mounted) {
      // A queued report lands under Downloads, so take them there rather than
      // leaving them looking at a catalogue that has not visibly changed.
      ref.invalidate(widget.workspace == 'warehouse'
          ? warehouseReportJobsProvider
          : reportJobsProvider);
      setState(() => _tab = 1);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // Nested inside AppShell, which already resizes for the keyboard.
      // Resizing again squeezes the search field's list to nothing.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(
        title: Text(
            widget.workspace == 'warehouse' ? 'Warehouse Reports' : 'Reports'),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(48),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(
              AppSpacing.md,
              0,
              AppSpacing.md,
              AppSpacing.sm,
            ),
            child: SegmentedButton<int>(
              segments: const [
                ButtonSegment(value: 0, label: Text('Catalogue')),
                ButtonSegment(value: 1, label: Text('Downloads')),
              ],
              selected: {_tab},
              showSelectedIcon: false,
              onSelectionChanged: (s) => setState(() => _tab = s.first),
            ),
          ),
        ),
      ),
      body: _tab == 0 ? _catalogue() : _downloads(),
    );
  }

  Widget _catalogue() {
    final async = ref.watch(widget.workspace == 'warehouse'
        ? warehouseReportCatalogueProvider
        : reportCatalogueProvider);

    return async.when(
      loading: () => const _LoadingList(),
      error: (e, _) => EmptyStateWidget(
        icon: Icons.error_outline,
        title: "Couldn't load reports",
        subtitle: e is ReportError
            ? e.message
            : 'Check your connection and try again.',
        primaryActionLabel: 'Retry',
        onPrimaryAction: () => ref.invalidate(widget.workspace == 'warehouse'
            ? warehouseReportCatalogueProvider
            : reportCatalogueProvider),
      ),
      data: (catalogue) {
        if (catalogue.reports.isEmpty) {
          return const EmptyStateWidget(
            icon: Icons.description_outlined,
            title: 'No reports available',
            subtitle:
                'Your role has access to no reports yet. Ask your manager.',
          );
        }

        final matching = catalogue.reports
            .where((r) => r.matches(_search))
            .where((r) => _category == null || r.category == _category)
            .toList();

        return RefreshIndicator(
          onRefresh: () async => ref.invalidate(widget.workspace == 'warehouse'
              ? warehouseReportCatalogueProvider
              : reportCatalogueProvider),
          child: ListView(
            padding: const EdgeInsets.fromLTRB(
              AppSpacing.md,
              AppSpacing.md,
              AppSpacing.md,
              AppSpacing.xl,
            ),
            children: [
              PrSearchField(
                // The abbreviations a manager actually types. Searching only
                // formal names would miss every one of them.
                hintText: 'Search — TP vs DCR, TA DA, RCPA, POB',
                initialValue: _search,
                onChanged: (value) => setState(() => _search = value),
              ),
              const SizedBox(height: AppSpacing.md),
              _categoryChips(catalogue),
              const SizedBox(height: AppSpacing.md),
              if (matching.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: AppSpacing.xl),
                  child: EmptyStateWidget(
                    icon: Icons.search_off,
                    title: 'No report matches that',
                    // Distinguished from an empty catalogue on purpose: telling
                    // a rep there are no reports when a query simply matched
                    // nothing reads as a broken screen.
                    subtitle: 'Nothing matches "$_search". Try a shorter term.',
                    primaryActionLabel: 'Clear search',
                    onPrimaryAction: () => setState(() => _search = ''),
                  ),
                )
              else
                ..._grouped(matching).entries.expand(
                      (entry) => [
                        Padding(
                          padding: const EdgeInsets.fromLTRB(
                            4,
                            AppSpacing.sm,
                            0,
                            AppSpacing.xs,
                          ),
                          child: Text(
                            entry.key.toUpperCase(),
                            style: AppTextStyles.labelSm.copyWith(
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant,
                              letterSpacing: 0.6,
                            ),
                          ),
                        ),
                        ...entry.value.map(
                          (r) => _ReportTile(report: r, onTap: () => _open(r)),
                        ),
                      ],
                    ),
            ],
          ),
        );
      },
    );
  }

  /// Reports grouped under their category label, in category order.
  Map<String, List<ReportEntry>> _grouped(List<ReportEntry> reports) {
    final out = <String, List<ReportEntry>>{};
    for (final r in reports) {
      out.putIfAbsent(r.categoryLabel, () => []).add(r);
    }
    return out;
  }

  Widget _categoryChips(ReportCatalogue catalogue) {
    final categories = catalogue.populatedCategories;
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          _chip(
            label: 'All (${catalogue.reports.length})',
            selected: _category == null,
            onTap: () => setState(() => _category = null),
          ),
          for (final c in categories)
            _chip(
              label:
                  '${c.label} (${catalogue.reports.where((r) => r.category == c.id).length})',
              selected: _category == c.id,
              onTap: () =>
                  setState(() => _category = _category == c.id ? null : c.id),
            ),
        ],
      ),
    );
  }

  Widget _chip({
    required String label,
    required bool selected,
    required VoidCallback onTap,
  }) {
    return Padding(
      padding: const EdgeInsets.only(right: AppSpacing.sm),
      child: FilterChip(
        label: Text(label),
        selected: selected,
        onSelected: (_) => onTap(),
        showCheckmark: false,
      ),
    );
  }

  Widget _downloads() {
    final async = ref.watch(widget.workspace == 'warehouse'
        ? warehouseReportJobsProvider
        : reportJobsProvider);

    return RefreshIndicator(
      onRefresh: () async => ref.invalidate(widget.workspace == 'warehouse'
          ? warehouseReportJobsProvider
          : reportJobsProvider),
      child: async.when(
        loading: () => const _LoadingList(),
        error: (e, _) => EmptyStateWidget(
          icon: Icons.error_outline,
          title: "Couldn't load downloads",
          subtitle: e is ReportError ? e.message : 'Check your connection.',
          primaryActionLabel: 'Retry',
          onPrimaryAction: () => ref.invalidate(widget.workspace == 'warehouse'
              ? warehouseReportJobsProvider
              : reportJobsProvider),
        ),
        data: (jobs) {
          if (jobs.isEmpty) {
            return ListView(
              children: const [
                SizedBox(height: 80),
                EmptyStateWidget(
                  icon: Icons.hourglass_empty,
                  title: 'Nothing queued',
                  subtitle:
                      'Larger reports build in the background and appear here when ready.',
                ),
              ],
            );
          }

          return ListView.separated(
            padding: const EdgeInsets.all(AppSpacing.md),
            itemCount: jobs.length,
            separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
            itemBuilder: (_, i) => _JobTile(
              job: jobs[i],
              onShare: () => _share(jobs[i]),
            ),
          );
        },
      ),
    );
  }

  Future<void> _share(ReportJob job) async {
    try {
      await ref
          .read(reportsApiProvider)
          .shareJob(job, workspace: widget.workspace);
    } catch (e) {
      if (mounted) {
        showAppSnack(
          context,
          e is ReportError ? e.message : 'Could not open that report',
          error: true,
        );
      }
    }
  }
}

class _ReportTile extends StatelessWidget {
  const _ReportTile({required this.report, required this.onTap});

  final ReportEntry report;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Card(
      margin: const EdgeInsets.only(bottom: AppSpacing.sm),
      child: ListTile(
        onTap: onTap,
        title: Text(report.name, style: AppTextStyles.bodyMd),
        subtitle: Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Text(
            report.description,
            style:
                AppTextStyles.bodySm.copyWith(color: scheme.onSurfaceVariant),
          ),
        ),
        trailing: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final f in report.formats)
              Padding(
                padding: const EdgeInsets.only(left: 4),
                child: Icon(
                  f == ReportFormat.pdf
                      ? Icons.picture_as_pdf_outlined
                      : Icons.table_chart_outlined,
                  size: 16,
                  color: scheme.onSurfaceVariant,
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _JobTile extends StatelessWidget {
  const _JobTile({required this.job, required this.onShare});

  final ReportJob job;
  final VoidCallback onShare;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;

    return Card(
      child: ListTile(
        title: Text(job.name, style: AppTextStyles.bodyMd),
        subtitle: Text(
          job.error ??
              (job.isBuilding
                  ? 'Building…'
                  : '${job.rowCount ?? 0} rows · ${_when(job.createdAt)}'),
          style: AppTextStyles.bodySm.copyWith(
            // The stored reason, not a generic failure: "column does not exist"
            // and "the period is too large" need different actions.
            color:
                job.error != null ? AppColors.danger : scheme.onSurfaceVariant,
          ),
        ),
        trailing: job.isBuilding
            ? const SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : job.ready
                ? IconButton(
                    icon: const Icon(Icons.ios_share),
                    tooltip: 'Share',
                    onPressed: onShare,
                  )
                : const Icon(Icons.error_outline, color: AppColors.danger),
      ),
    );
  }

  static String _when(DateTime at) {
    final d = at.toLocal();
    return '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}';
  }
}

class _LoadingList extends StatelessWidget {
  const _LoadingList();

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(AppSpacing.md),
      children: [
        for (var i = 0; i < 6; i++)
          const Padding(
            padding: EdgeInsets.only(bottom: AppSpacing.sm),
            child: ShimmerSkeleton(height: 72),
          ),
      ],
    );
  }
}
