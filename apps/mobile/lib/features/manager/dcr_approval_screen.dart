import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/dio_client.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/haptics.dart';
import '../../shared/widgets/empty_state.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/skeleton.dart';
import 'manager_models.dart';

final _pendingDcrProvider = FutureProvider<List<PendingDcr>>((ref) async {
  final dio = ref.watch(apiClientProvider);
  final r = await dio.get<dynamic>(
    '/dcr',
    queryParameters: {'status': 'submitted', 'limit': 100},
  );
  final list = r.data is Map ? r.data['items'] : r.data;
  if (list is! List) throw StateError('Invalid pending DCR response');
  return list
      .whereType<Map>()
      .map((item) => PendingDcr.fromJson(Map<String, dynamic>.from(item)))
      .toList();
});

class DcrApprovalScreen extends ConsumerStatefulWidget {
  const DcrApprovalScreen({super.key});

  @override
  ConsumerState<DcrApprovalScreen> createState() => _DcrApprovalScreenState();
}

class _DcrApprovalScreenState extends ConsumerState<DcrApprovalScreen> {
  int _index = 0;
  int _approved = 0;
  int _rejected = 0;
  bool _bulkBusy = false;

  Future<void> _approveOne(PendingDcr d) async {
    AppHaptics.success();
    try {
      final dio = ref.read(apiClientProvider);
      await dio.patch<dynamic>('/dcr/${d.id}/approve');
      setState(() {
        _approved++;
        _index++;
      });
    } catch (e) {
      AppHaptics.error();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Approve failed: $e')));
      }
    }
  }

  Future<void> _rejectOne(PendingDcr d) async {
    final comment = await _askComment();
    if (comment == null) return;
    AppHaptics.medium();
    try {
      final dio = ref.read(apiClientProvider);
      await dio.patch<dynamic>('/dcr/${d.id}/reject', data: {'comment': comment});
      setState(() {
        _rejected++;
        _index++;
      });
    } catch (e) {
      AppHaptics.error();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Reject failed: $e')));
      }
    }
  }

  Future<String?> _askComment() async {
    final ctrl = TextEditingController();
    String? error;
    final ok = await showModalBottomSheet<bool>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
          padding: EdgeInsets.only(
            left: AppSpacing.lg,
            right: AppSpacing.lg,
            top: AppSpacing.lg,
            bottom: sheetBottomInset(ctx) + AppSpacing.lg,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('Reason for rejection',
                  style: AppTextStyles.titleLg),
              const SizedBox(height: AppSpacing.md),
              TextField(
                controller: ctrl,
                maxLines: 3,
                maxLength: 1000,
                autofocus: true,
                onChanged: (value) {
                  if (error != null && value.trim().isNotEmpty) {
                    setSheetState(() => error = null);
                  }
                },
                decoration: InputDecoration(
                  labelText: 'Rejection reason *',
                  hintText: 'Explain what the rep needs to correct',
                  helperText: 'Required and shared with the rep.',
                  errorText: error,
                  border: const OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: AppSpacing.md),
              FilledButton(
                onPressed: () {
                  if (ctrl.text.trim().isEmpty) {
                    setSheetState(
                        () => error = 'Enter a rejection reason.');
                    return;
                  }
                  Navigator.of(ctx).pop(true);
                },
                child: const Text('Reject DCR'),
              ),
            ],
          ),
        ),
      ),
    );
    final comment = ok == true ? ctrl.text.trim() : null;
    ctrl.dispose();
    return comment;
  }

  Future<void> _bulkApproveAll(List<PendingDcr> remaining) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Approve all?'),
        content: Text('You\u2019re about to approve ${remaining.length} DCRs.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Approve all')),
        ],
      ),
    );
    if (confirm != true) return;

    setState(() => _bulkBusy = true);
    try {
      final dio = ref.read(apiClientProvider);
      await dio.patch<dynamic>('/dcr/bulk-approve', data: {
        'dcrIds': remaining.map((d) => d.id).toList(),
      });
      AppHaptics.success();
      setState(() {
        _approved += remaining.length;
        _index += remaining.length;
        _bulkBusy = false;
      });
    } catch (e) {
      AppHaptics.error();
      setState(() => _bulkBusy = false);
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Bulk approve failed: $e')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(_pendingDcrProvider);

    return Scaffold(
      // The shell (AppShell) already resizes for the keyboard. This nested
      // Scaffold resizing again subtracted the keyboard height a second
      // time, leaving a blank band that size below any focused field here.
      resizeToAvoidBottomInset: false,
      appBar: AppBar(
        title: const Text('DCR approvals'),
        actions: [
          async.maybeWhen(
            data: (rows) {
              final remaining = rows.skip(_index).toList();
              return remaining.isEmpty
                  ? const SizedBox.shrink()
                  : TextButton.icon(
                      onPressed: _bulkBusy ? null : () => _bulkApproveAll(remaining),
                      icon: const Icon(Icons.done_all),
                      label: Text('Approve ${remaining.length}'),
                    );
            },
            orElse: () => const SizedBox.shrink(),
          ),
        ],
      ),
      body: async.when(
        loading: () => const Padding(padding: EdgeInsets.all(AppSpacing.lg), child: SkeletonBox(height: 320)),
        error: (e, _) => EmptyStateView(icon: Icons.cloud_off_outlined, title: 'Failed to load', description: e.toString()),
        data: (rows) {
          if (_index >= rows.length) return _Summary(approved: _approved, rejected: _rejected);
          final current = rows[_index];
          return Column(
            children: [
              const SizedBox(height: AppSpacing.md),
              Text('${_index + 1} / ${rows.length}',
                  style: AppTextStyles.bodyMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              const SizedBox(height: AppSpacing.md),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
                  child: Dismissible(
                    key: ValueKey(current.id),
                    direction: DismissDirection.horizontal,
                    background: const _SwipeBg(color: AppColors.success, icon: Icons.check, align: Alignment.centerLeft, label: 'Approve'),
                    secondaryBackground: const _SwipeBg(color: AppColors.danger, icon: Icons.close, align: Alignment.centerRight, label: 'Reject'),
                    confirmDismiss: (dir) async {
                      if (dir == DismissDirection.startToEnd) {
                        await _approveOne(current);
                      } else {
                        await _rejectOne(current);
                      }
                      return false; // we manage index manually
                    },
                    child: _DcrCard(d: current).animate().fadeIn(duration: 200.ms),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(AppSpacing.lg),
                child: Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: () => _rejectOne(current),
                        icon: const Icon(Icons.close),
                        label: const Text('Reject'),
                        style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: () => _approveOne(current),
                        icon: const Icon(Icons.check),
                        label: const Text('Approve'),
                        style: FilledButton.styleFrom(backgroundColor: AppColors.success),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _DcrCard extends StatelessWidget {
  const _DcrCard({required this.d});
  final PendingDcr d;
  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        color: Theme.of(context).cardColor,
        borderRadius: BorderRadius.circular(AppRadius.xl),
        boxShadow: AppElevation.level1(Theme.of(context).brightness),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const CircleAvatar(
                radius: 22,
                backgroundColor: AppColors.brand50,
                child: Icon(Icons.person, color: AppColors.brand500),
              ),
              const SizedBox(width: AppSpacing.sm),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(d.doctorName, style: AppTextStyles.titleLg, maxLines: 1, overflow: TextOverflow.ellipsis),
                    Text('by ${d.repName}',
                        style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis),
                  ],
                ),
              ),
              if (d.feedbackScore != null)
                Row(children: [
                  const Icon(Icons.star, size: 14, color: AppColors.warning),
                  Text(' ${d.feedbackScore}', style: AppTextStyles.headingSm.copyWith(fontWeight: FontWeight.w700)),
                ]),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          Text(d.narrative, style: AppTextStyles.bodyMd, maxLines: 4, overflow: TextOverflow.ellipsis),
          const Spacer(),
          Text('Submitted ${_relative(d.submittedAt)}',
              style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ],
      ),
    );
  }

  String _relative(DateTime t) {
    final diff = DateTime.now().difference(t);
    if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
    if (diff.inHours < 24) return '${diff.inHours}h ago';
    return '${diff.inDays}d ago';
  }
}

class _SwipeBg extends StatelessWidget {
  const _SwipeBg({required this.color, required this.icon, required this.align, required this.label});
  final Color color;
  final IconData icon;
  final Alignment align;
  final String label;
  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(AppRadius.xl)),
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
      alignment: align,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: Colors.white),
          const SizedBox(width: 8),
          Text(label, style: AppTextStyles.headingSm.copyWith(color: Colors.white, fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }
}

class _Summary extends StatelessWidget {
  const _Summary({required this.approved, required this.rejected});
  final int approved;
  final int rejected;
  @override
  Widget build(BuildContext context) {
    return EmptyStateView(
      icon: Icons.celebration_outlined,
      title: 'All caught up!',
      description: '$approved approved · $rejected rejected',
      action: PrButton('Back to team', onPressed: () => Navigator.of(context).pop()),
    );
  }
}
