import 'dart:convert';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/empty_state_widget.dart';
import '../auth/auth_notifier.dart';

class WarehouseScreen extends ConsumerStatefulWidget {
  const WarehouseScreen({super.key});
  @override
  ConsumerState<WarehouseScreen> createState() => _WarehouseState();
}

class _WarehouseState extends ConsumerState<WarehouseScreen> {
  Map<String, dynamic>? _data;
  String? _error;
  bool _busy = true, _cached = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final user = ref.read(authNotifierProvider).valueOrNull?.user;
    final key = 'warehouse_dashboard_${user?.tenantId}_${user?.id}';
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final response = await ref
          .read(apiClientProvider)
          .get<dynamic>('/dashboard/warehouse');
      final data = Map<String, dynamic>.from(response.data as Map);
      await (await SharedPreferences.getInstance())
          .setString(key, jsonEncode(data));
      if (mounted)
        setState(() {
          _data = data;
          _cached = false;
        });
    } catch (error) {
      if (error is DioException &&
          [401, 403].contains(error.response?.statusCode)) {
        await (await SharedPreferences.getInstance()).remove(key);
        if (mounted)
          setState(() {
            _data = null;
            _error = 'Warehouse access is no longer available.';
          });
        return;
      }
      final cached = (await SharedPreferences.getInstance()).getString(key);
      if (mounted)
        setState(() {
          _error = 'Unable to refresh. Check your connection and retry.';
          if (cached != null) {
            _data = Map<String, dynamic>.from(jsonDecode(cached) as Map);
            _cached = true;
          }
        });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authNotifierProvider).valueOrNull?.user;
    final firstName = (user?.name ?? 'Store team').split(' ').first;
    final summary = _map(_data?['summary']);
    final attention = _rows(_data?['attention']).isNotEmpty
        ? _rows(_data?['attention'])
        : _rows(_data?['cards'])
            .map((card) => <String, dynamic>{
                  ...card,
                  'title': card['title'] ?? card['label'],
                  'description': card['description'] ?? 'Open warehouse queue',
                  'severity': card['severity'] ?? 'info',
                })
            .toList();
    final actions = _rows(_data?['quickActions']);
    final pipelines = _map(_data?['pipelines']);
    final throughput = _rows(_data?['throughput']);
    final activity = _rows(_data?['recentActivity']);
    return Scaffold(
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(
              AppSpacing.md, AppSpacing.md, AppSpacing.md, AppSpacing.xl),
          children: [
            _Header(
              name: firstName,
              updatedAt: _data?['generatedAt']?.toString(),
              busy: _busy,
              onRefresh: _load,
            ),
            if (_cached)
              _Notice(
                  icon: Icons.cloud_off_outlined,
                  text:
                      'Showing last synced warehouse data. Stock actions require connectivity.'),
            if (_error != null)
              _Notice(
                  icon: Icons.error_outline,
                  text: _error!,
                  danger: _data == null),
            if (_busy && _data == null) ...[
              const SizedBox(height: AppSpacing.lg),
              const LinearProgressIndicator(),
            ] else if (_data == null) ...[
              const SizedBox(height: 72),
              EmptyStateWidget(
                  icon: Icons.warehouse_outlined,
                  title: 'Warehouse unavailable',
                  subtitle: 'Pull down to retry.'),
            ] else ...[
              const SizedBox(height: AppSpacing.lg),
              _SummaryGrid(summary: summary),
              const SizedBox(height: AppSpacing.xl),
              _SectionTitle(
                  title: 'Needs attention',
                  subtitle: 'Highest-impact work appears first.',
                  trailing:
                      attention.isEmpty ? null : '${attention.length} queues'),
              const SizedBox(height: AppSpacing.sm),
              if (attention.isEmpty)
                const PrCard(
                    child: ListTile(
                        leading: Icon(Icons.task_alt, color: AppColors.success),
                        title: Text('Warehouse is clear'),
                        subtitle: Text(
                            'No stock exception or urgent fulfilment queue needs action.')))
              else
                ...attention.map((item) => _AttentionTile(
                    item: item,
                    onTap: () => context
                        .push(item['href']?.toString() ?? '/warehouse'))),
              const SizedBox(height: AppSpacing.xl),
              const _SectionTitle(
                  title: 'Quick actions', subtitle: 'Common warehouse tasks.'),
              const SizedBox(height: AppSpacing.sm),
              _ActionGrid(
                  actions: actions, onTap: (href) => context.push(href)),
              const SizedBox(height: AppSpacing.xl),
              const _SectionTitle(
                  title: 'Operational pipeline',
                  subtitle: 'Current work by fulfilment stage.'),
              const SizedBox(height: AppSpacing.sm),
              _PipelineCard(
                  title: 'Stock requests',
                  rows: _rows(pipelines['stockRequests']),
                  onTap: (href) => context.push(href)),
              const SizedBox(height: AppSpacing.sm),
              _PipelineCard(
                  title: 'Primary orders',
                  rows: _rows(pipelines['orders']),
                  onTap: (href) => context.push(href)),
              const SizedBox(height: AppSpacing.xl),
              const _SectionTitle(
                  title: 'Seven-day movement',
                  subtitle: 'Receipt entries, batch allocations and shipments.'),
              const SizedBox(height: AppSpacing.sm),
              _MovementChart(
                  rows: throughput.length > 7
                      ? throughput.sublist(throughput.length - 7)
                      : throughput),
              const SizedBox(height: AppSpacing.xl),
              const _SectionTitle(
                  title: 'Recent activity',
                  subtitle: 'Latest warehouse stock and shipment events.'),
              const SizedBox(height: AppSpacing.sm),
              if (activity.isEmpty)
                const PrCard(
                    child: Padding(
                        padding: EdgeInsets.all(AppSpacing.md),
                        child: Text('No stock movements yet.')))
              else
                PrCard(
                    child: Column(children: [
                  for (var i = 0; i < activity.length; i++) ...[
                    _ActivityTile(
                        row: activity[i],
                        onTap: () => context.push(
                            activity[i]['href']?.toString() ?? '/warehouse')),
                    if (i < activity.length - 1) const Divider(height: 1),
                  ]
                ]))
            ],
          ],
        ),
      ),
    );
  }
}

Map<String, dynamic> _map(dynamic value) =>
    value is Map ? Map<String, dynamic>.from(value) : <String, dynamic>{};
List<Map<String, dynamic>> _rows(dynamic value) => value is List
    ? value
        .whereType<Map>()
        .map((row) => Map<String, dynamic>.from(row))
        .toList()
    : <Map<String, dynamic>>[];
int _number(dynamic value) =>
    value is num ? value.toInt() : int.tryParse(value?.toString() ?? '') ?? 0;

class _Header extends StatelessWidget {
  const _Header(
      {required this.name,
      required this.updatedAt,
      required this.busy,
      required this.onRefresh});
  final String name;
  final String? updatedAt;
  final bool busy;
  final VoidCallback onRefresh;
  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    final greeting = now.hour < 12
        ? 'Good morning'
        : now.hour < 17
            ? 'Good afternoon'
            : 'Good evening';
    return Container(
        padding: const EdgeInsets.all(AppSpacing.lg),
        decoration: BoxDecoration(
            color: Theme.of(context)
                .colorScheme
                .primaryContainer
                .withValues(alpha: .45),
            borderRadius: BorderRadius.circular(AppRadius.lg)),
        child: Row(children: [
          Expanded(
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                Text('$greeting, $name', style: AppTextStyles.headingSm),
                const SizedBox(height: 4),
                Text('Your warehouse priorities and stock position.',
                    style: AppTextStyles.bodySm.copyWith(
                        color: Theme.of(context).colorScheme.onSurfaceVariant)),
                if (updatedAt != null)
                  Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text('Updated ${_when(updatedAt!)}',
                          style: AppTextStyles.labelSm.copyWith(
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant)))
              ])),
          IconButton.filledTonal(
              onPressed: busy ? null : onRefresh,
              tooltip: 'Refresh warehouse',
              icon: busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.refresh))
        ]));
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.text, this.danger = false});
  final IconData icon;
  final String text;
  final bool danger;
  @override
  Widget build(BuildContext context) => Container(
      margin: const EdgeInsets.only(top: AppSpacing.sm),
      padding: const EdgeInsets.all(AppSpacing.sm),
      decoration: BoxDecoration(
          color: (danger ? AppColors.danger : AppColors.warning)
              .withValues(alpha: .09),
          borderRadius: BorderRadius.circular(AppRadius.md)),
      child: Row(children: [
        Icon(icon,
            size: 18, color: danger ? AppColors.danger : AppColors.warning),
        const SizedBox(width: 8),
        Expanded(child: Text(text, style: AppTextStyles.bodySm))
      ]));
}

class _SummaryGrid extends StatelessWidget {
  const _SummaryGrid({required this.summary});
  final Map<String, dynamic> summary;
  @override
  Widget build(BuildContext context) {
    final cards = [
      (
        'Usable stock',
        'usableStock',
        Icons.inventory_2_outlined,
        AppColors.success
      ),
      (
        'Pending work',
        'pendingFulfilment',
        Icons.local_shipping_outlined,
        Theme.of(context).colorScheme.primary
      ),
      (
        'Expiring soon',
        'expiringBatches',
        Icons.event_busy_outlined,
        AppColors.warning
      ),
      (
        'Open exceptions',
        'openExceptions',
        Icons.report_problem_outlined,
        AppColors.danger
      ),
    ];
    return LayoutBuilder(builder: (_, box) {
      final width = (box.maxWidth - AppSpacing.sm) / 2;
      return Wrap(spacing: AppSpacing.sm, runSpacing: AppSpacing.sm, children: [
        for (final card in cards)
          SizedBox(
            width: width,
            child: PrCard(
                child: Padding(
              padding: const EdgeInsets.all(AppSpacing.sm),
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(card.$3, size: 20, color: card.$4),
                    const SizedBox(height: 10),
                    Text(card.$2 == 'usableStock' ? _unitBreakdown(summary['usableBreakdown']) : '${_number(summary[card.$2])}',
                        style: AppTextStyles.headingSm),
                    const SizedBox(height: 2),
                    Text(card.$1,
                        style: AppTextStyles.labelSm.copyWith(
                            color: Theme.of(context)
                                .colorScheme
                                .onSurfaceVariant)),
                  ]),
            )),
          ),
      ]);
    });
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(
      {required this.title, required this.subtitle, this.trailing});
  final String title, subtitle;
  final String? trailing;
  @override
  Widget build(BuildContext context) =>
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: AppTextStyles.headingSm),
          const SizedBox(height: 2),
          Text(subtitle,
              style: AppTextStyles.labelSm.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant))
        ])),
        if (trailing != null)
          Chip(label: Text(trailing!), visualDensity: VisualDensity.compact)
      ]);
}

class _AttentionTile extends StatelessWidget {
  const _AttentionTile({required this.item, required this.onTap});
  final Map<String, dynamic> item;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final severity = item['severity'];
    final color = severity == 'critical'
        ? AppColors.danger
        : severity == 'warning'
            ? AppColors.warning
            : Theme.of(context).colorScheme.primary;
    return Padding(
        padding: const EdgeInsets.only(bottom: AppSpacing.sm),
        child: PrCard(
            child: InkWell(
                onTap: onTap,
                borderRadius: BorderRadius.circular(AppRadius.md),
                child: Padding(
                    padding: const EdgeInsets.all(AppSpacing.md),
                    child: Row(children: [
                      Container(
                          width: 4,
                          height: 42,
                          decoration: BoxDecoration(
                              color: color,
                              borderRadius: BorderRadius.circular(4))),
                      const SizedBox(width: 12),
                      Expanded(
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                            Text(item['title']?.toString() ?? 'Warehouse task',
                                style: AppTextStyles.bodyMd),
                            const SizedBox(height: 3),
                            Text(item['detail']?.toString() ?? '',
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.bodySm.copyWith(
                                    color: Theme.of(context)
                                        .colorScheme
                                        .onSurfaceVariant))
                          ])),
                      const Icon(Icons.chevron_right)
                    ])))));
  }
}

class _ActionGrid extends StatelessWidget {
  const _ActionGrid({required this.actions, required this.onTap});
  final List<Map<String, dynamic>> actions;
  final ValueChanged<String> onTap;
  IconData _icon(String? value) => switch (value) {
        'receive' => Icons.add_box_outlined,
        'orders' => Icons.local_shipping_outlined,
        'requests' => Icons.assignment_outlined,
        'reports' => Icons.analytics_outlined,
        _ => Icons.inventory_2_outlined,
      };
  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (_, box) {
        final width = (box.maxWidth - AppSpacing.sm) / 2;
        return Wrap(
            spacing: AppSpacing.sm,
            runSpacing: AppSpacing.sm,
            children: [
              for (final action in actions)
                SizedBox(
                  width: width,
                  child: PrCard(
                      child: InkWell(
                    onTap: () =>
                        onTap(action['href']?.toString() ?? '/warehouse'),
                    borderRadius: BorderRadius.circular(AppRadius.md),
                    child: Padding(
                      padding: const EdgeInsets.all(AppSpacing.md),
                      child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Icon(_icon(action['icon']?.toString()),
                                color: Theme.of(context).colorScheme.primary),
                            const SizedBox(height: 10),
                            Text(action['label']?.toString() ?? 'Action',
                                style: AppTextStyles.bodyMd),
                            const SizedBox(height: 2),
                            Text(action['description']?.toString() ?? '',
                                maxLines: 2,
                                style: AppTextStyles.labelSm.copyWith(
                                    color: Theme.of(context)
                                        .colorScheme
                                        .onSurfaceVariant)),
                          ]),
                    ),
                  )),
                ),
            ]);
      });
}

class _PipelineCard extends StatelessWidget {
  const _PipelineCard(
      {required this.title, required this.rows, required this.onTap});
  final String title;
  final List<Map<String, dynamic>> rows;
  final ValueChanged<String> onTap;
  @override
  Widget build(BuildContext context) => PrCard(
      child: Padding(
          padding: const EdgeInsets.all(AppSpacing.md),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(title, style: AppTextStyles.bodyMd),
            const SizedBox(height: AppSpacing.sm),
            if (rows.isEmpty)
              Text('No work in this pipeline.', style: AppTextStyles.bodySm)
            else
              Wrap(
                  spacing: AppSpacing.xs,
                  runSpacing: AppSpacing.xs,
                  children: [
                    for (final row in rows)
                      ActionChip(
                          label: Text(
                              '${row['label']?.toString().replaceAll('_', ' ')} · ${_number(row['count'])}'),
                          onPressed: () =>
                              onTap(row['href']?.toString() ?? '/warehouse'))
                  ])
          ])));
}

class _MovementChart extends StatelessWidget {
  const _MovementChart({required this.rows});
  final List<Map<String, dynamic>> rows;
  @override
  Widget build(BuildContext context) {
    final maxValue = rows
        .expand((row) => [
              _number(row['receiptCount']),
              _number(row['allocationCount']),
              _number(row['dispatches'])
            ])
        .fold<int>(1, (max, value) => value > max ? value : max);
    return PrCard(
        child: Padding(
            padding: const EdgeInsets.all(AppSpacing.md),
            child: SizedBox(
                height: 154,
                child:
                    Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  for (final row in rows)
                    Expanded(
                        child: Column(
                            mainAxisAlignment: MainAxisAlignment.end,
                            children: [
                          Expanded(
                              child: Row(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  crossAxisAlignment: CrossAxisAlignment.end,
                                  children: [
                                _bar(_number(row['receiptCount']), maxValue,
                                    AppColors.success),
                                const SizedBox(width: 2),
                                _bar(_number(row['allocationCount']), maxValue,
                                    Theme.of(context).colorScheme.primary),
                                const SizedBox(width: 2),
                                _bar(_number(row['dispatches']), maxValue,
                                    AppColors.warning)
                              ])),
                          const SizedBox(height: 6),
                          Text(_day(row['date']?.toString()),
                              style: AppTextStyles.labelSm)
                        ]))
                ]))));
  }

  Widget _bar(int value, int max, Color color) => Tooltip(
      message: '$value',
      child: Container(
          width: 7,
          height: value == 0 ? 2 : 8 + 92 * value / max,
          decoration: BoxDecoration(
              color: color.withValues(alpha: value == 0 ? .18 : .9),
              borderRadius:
                  const BorderRadius.vertical(top: Radius.circular(4)))));
  String _day(String? value) {
    final date = DateTime.tryParse(value ?? '');
    return date == null ? '—' : '${date.day}/${date.month}';
  }
}

class _ActivityTile extends StatelessWidget {
  const _ActivityTile({required this.row, required this.onTap});
  final Map<String, dynamic> row;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm),
      onTap: onTap,
      leading: CircleAvatar(
          backgroundColor: Theme.of(context).colorScheme.primaryContainer,
          child: Icon(
              row['type'] == 'shipment'
                  ? Icons.local_shipping_outlined
                  : Icons.inventory_2_outlined,
              size: 18)),
      title: Text(row['title']?.toString() ?? 'Warehouse activity',
          maxLines: 1, overflow: TextOverflow.ellipsis),
      subtitle: Text(
          '${row['detail'] ?? ''} · ${_when(row['occurredAt']?.toString() ?? '')}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis),
      trailing: const Icon(Icons.chevron_right));
}

String _unitBreakdown(dynamic value) => value is List ? (value.isEmpty ? '0 units' : value.map((row) => row['label'].toString()).join(' · ')) : 'Unit breakdown unavailable';

String _when(String value) {
  final date = DateTime.tryParse(value)?.toLocal();
  if (date == null) return 'Unknown time';
  final now = DateTime.now();
  final difference = now.difference(date);
  if (difference.inMinutes < 1) return 'just now';
  if (difference.inHours < 1) return '${difference.inMinutes}m ago';
  if (difference.inDays < 1) return '${difference.inHours}h ago';
  return '${date.day}/${date.month}/${date.year}';
}
