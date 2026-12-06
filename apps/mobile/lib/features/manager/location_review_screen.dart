import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_card.dart';
import '../../shared/widgets/skeleton.dart';

/// Phase 6 — Manager "Location Review" inbox.
///
/// Copy convention: NEVER uses the words "fraud", "cheat" or "suspicious".
/// Uses "location verification", "flagged for review", "pending verification".
class LocationReviewScreen extends ConsumerStatefulWidget {
  const LocationReviewScreen({super.key});

  @override
  ConsumerState<LocationReviewScreen> createState() => _LocationReviewScreenState();
}

class _LocationReviewScreenState extends ConsumerState<LocationReviewScreen> {
  String _status = 'open'; // open | cleared | all

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(
        title: const Text('Location review'),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(56),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(
                AppSpacing.lg, 0, AppSpacing.lg, AppSpacing.sm),
            child: SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'open', label: Text('Open')),
                ButtonSegment(value: 'cleared', label: Text('Cleared')),
                ButtonSegment(value: 'all', label: Text('All')),
              ],
              selected: {_status},
              onSelectionChanged: (s) => setState(() => _status = s.first),
            ),
          ),
        ),
      ),
      body: _LocationReviewList(
        status: _status,
        onClear: (id) => _showClearDialog(context, id),
      ),
    );
  }

  Future<void> _showClearDialog(BuildContext context, String integrityId) async {
    final ctrl = TextEditingController();
    final reason = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Mark as reviewed'),
        content: TextField(
          controller: ctrl,
          minLines: 2,
          maxLines: 4,
          decoration: const InputDecoration(
            labelText: 'Reason / context',
            hintText: 'e.g. Confirmed off-site meeting',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(ctrl.text.trim()),
            child: const Text('Confirm'),
          ),
        ],
      ),
    );
    if (reason == null || reason.length < 3) return;
    try {
      final dio = ref.read(apiClientProvider);
      await dio.post('/fraud/visit/$integrityId/clear', data: {'reason': reason});
      if (context.mounted) {
        setState(() {}); // refresh list
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Marked as reviewed')),
        );
      }
    } on DioException catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Failed: ${e.message ?? e.toString()}')),
        );
      }
    }
  }
}

class _LocationReviewList extends ConsumerWidget {
  const _LocationReviewList({
    required this.status,
    required this.onClear,
  });

  final String status;
  final void Function(String integrityId) onClear;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final dio = ref.watch(apiClientProvider);
    return FutureBuilder<Response<dynamic>>(
      key: ValueKey('lr_$status'),
      future: dio.get('/fraud/visits', queryParameters: {'status': status, 'limit': 50}),
      builder: (context, snap) {
        if (snap.connectionState == ConnectionState.waiting) {
          return const Column(children: [SkeletonCard(height: 96), SkeletonCard(height: 96), SkeletonCard(height: 96)]);
        }
        if (snap.hasError) {
          return EmptyStateView(
            icon: Icons.cloud_off_outlined,
            title: 'Could not load review queue',
            description: '${snap.error}',
          );
        }
        final raw = snap.data?.data;
        final items = (raw is Map && raw['items'] is List)
            ? (raw['items'] as List).cast<Map<String, dynamic>>()
            : const <Map<String, dynamic>>[];
        if (items.isEmpty) {
          return EmptyStateView(
            icon: Icons.verified_outlined,
            title: status == 'open' ? 'Nothing to review' : 'No items',
            description: status == 'open'
                ? 'All visits are currently verified.'
                : 'No items match this filter.',
          );
        }
        return ListView.separated(
          padding: const EdgeInsets.all(AppSpacing.md),
          itemCount: items.length,
          separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.sm),
          itemBuilder: (_, i) => _ReviewCard(item: items[i], onClear: onClear),
        );
      },
    );
  }
}

class _ReviewCard extends StatelessWidget {
  const _ReviewCard({required this.item, required this.onClear});

  final Map<String, dynamic> item;
  final void Function(String integrityId) onClear;

  Color _scoreColor(int score) {
    if (score >= 81) return AppColors.danger;
    if (score >= 61) return AppColors.warning;
    if (score >= 31) return AppColors.info;
    return AppColors.success;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final score = (item['fraudScore'] as num?)?.toInt() ?? 0;
    final flags = (item['flags'] as List?)?.cast<String>() ?? const <String>[];
    final date = item['visitDate'] != null
        ? DateFormat.yMMMd().add_jm().format(DateTime.parse(item['visitDate'] as String).toLocal())
        : '';
    final cleared = item['clearedAt'] != null;
    return PrCard(
      accentColor: _scoreColor(score),
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(
                      horizontal: AppSpacing.sm, vertical: 4),
                  decoration: BoxDecoration(
                    color: _scoreColor(score).withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(AppRadius.sm),
                  ),
                  child: Text(
                    'Score $score',
                    style: theme.textTheme.labelMedium
                        ?.copyWith(color: _scoreColor(score), fontWeight: FontWeight.w600),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: Text(
                    '${item['repName'] ?? '—'} · ${item['doctorName'] ?? '—'}',
                    style: theme.textTheme.titleSmall,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                if (cleared)
                  const Icon(Icons.check_circle, size: 18, color: AppColors.success),
              ],
            ),
            const SizedBox(height: 4),
            Text(date, style: theme.textTheme.bodySmall),
            if (flags.isNotEmpty) ...[
              const SizedBox(height: AppSpacing.sm),
              Wrap(
                spacing: 6,
                runSpacing: 4,
                children: flags
                    .map((f) => Chip(
                          label: Text(_humaniseFlag(f)),
                          visualDensity: VisualDensity.compact,
                          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ))
                    .toList(),
              ),
            ],
            if (!cleared) ...[
              const SizedBox(height: AppSpacing.sm),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton.icon(
                  icon: const Icon(Icons.task_alt, size: 18),
                  label: const Text('Mark as reviewed'),
                  onPressed: () => onClear(item['id'] as String),
                ),
              ),
            ],
          ],
        ),
    );
  }

  String _humaniseFlag(String f) {
    switch (f) {
      case 'mock_location':
        return 'Mock location';
      case 'mock_package_installed':
        return 'Mock-GPS app present';
      case 'dev_mode_enabled':
        return 'Developer options on';
      case 'gps_stale':
        return 'Stale GPS';
      case 'gps_very_stale':
        return 'Very stale GPS';
      case 'poor_accuracy':
        return 'Low accuracy';
      case 'geofence_soft':
        return 'Outside 300m';
      case 'geofence_hard':
        return 'Outside 1.5km';
      case 'geofence_extreme':
        return 'Outside 5km';
      case 'speed_implausible':
        return 'Implausible speed';
      case 'in_motion':
        return 'In motion';
      case 'low_movement_variance':
        return 'Low movement variance';
      case 'ip_country_mismatch':
        return 'IP country mismatch';
      case 'cell_country_mismatch':
        return 'Cell country mismatch';
      case 'duplicate_location':
        return 'Duplicate location';
      default:
        return f.replaceAll('_', ' ');
    }
  }
}
