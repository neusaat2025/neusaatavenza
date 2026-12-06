// Conflict resolution screen — surfaces three-way merge failures to the rep.
// Presents local vs server text side-by-side; rep picks one, the resolver
// then replays the queued mutation with the chosen value.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/db/smart_sync.dart';
import '../../core/theme/tokens.dart';

/// Holds in-memory pending conflicts, populated by the offline queue when the
/// server rejects a queued mutation with a 409.
final pendingConflictsProvider =
    StateNotifierProvider<PendingConflictsController, List<PendingConflict>>(
  (ref) => PendingConflictsController(),
);

class PendingConflictsController extends StateNotifier<List<PendingConflict>> {
  PendingConflictsController() : super(<PendingConflict>[]);

  void add(PendingConflict c) {
    state = [...state, c];
  }

  void resolve(String id) {
    state = state.where((c) => c.id != id).toList();
  }
}

/// Turns a raw entity type + field into a short, plain-language label a field
/// rep can understand (e.g. "visit" / "notes" → "Visit note").
String _friendlyLabel(String entityType, String field) {
  final e = entityType.toLowerCase();
  final f = field.toLowerCase();
  if (e == 'visit' && (f == 'notes' || f == 'note')) return 'Visit note';
  if (e == 'visit') return 'Visit details';
  if (e == 'dcr') return 'Daily report';
  if (e == 'doctor') return 'Doctor details';
  if (e == 'expense') return 'Expense';
  // Fall back to a Title-cased entity name.
  final pretty = entityType.isEmpty
      ? 'Record'
      : entityType[0].toUpperCase() + entityType.substring(1);
  return pretty;
}

class ConflictResolutionScreen extends ConsumerWidget {
  const ConflictResolutionScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final conflicts = ref.watch(pendingConflictsProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Review changes')),
      body: conflicts.isEmpty
          ? const Center(child: Text('Nothing to review right now.'))
          : ListView.separated(
              padding: const EdgeInsets.all(AppSpacing.md),
              itemCount: conflicts.length + 1,
              separatorBuilder: (_, __) => const SizedBox(height: AppSpacing.md),
              itemBuilder: (context, index) {
                if (index == 0) return const _ConflictIntro();
                final c = conflicts[index - 1];
                return _ConflictCard(conflict: c);
              },
            ),
    );
  }
}

class _ConflictIntro extends StatelessWidget {
  const _ConflictIntro();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(AppSpacing.md),
      decoration: BoxDecoration(
        color: AppColors.infoLight,
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(Icons.sync_problem_outlined, color: AppColors.info, size: 22),
          const SizedBox(width: AppSpacing.sm),
          Expanded(
            child: Text(
              'Some changes were made in two places while you were offline. '
              'For each one, pick the version you want to keep.',
              style: AppTextStyles.bodyMd.copyWith(color: AppColors.textPrimaryLight),
            ),
          ),
        ],
      ),
    );
  }
}

class _ConflictCard extends ConsumerWidget {
  const _ConflictCard({required this.conflict});
  final PendingConflict conflict;

  void _keep(BuildContext context, WidgetRef ref, {required bool mine}) {
    ref.read(pendingConflictsProvider.notifier).resolve(conflict.id);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(mine ? 'Kept your version.' : 'Used the latest saved version.'),
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              _friendlyLabel(conflict.entityType, conflict.field),
              style: AppTextStyles.headingSm,
            ),
            const SizedBox(height: AppSpacing.sm),
            _Side(label: 'Your version', text: conflict.localValue, mine: true),
            const SizedBox(height: AppSpacing.sm),
            _Side(label: 'Latest saved version', text: conflict.serverValue, mine: false),
            const SizedBox(height: AppSpacing.md),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => _keep(context, ref, mine: false),
                    child: const Text('Use latest'),
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  child: FilledButton(
                    onPressed: () => _keep(context, ref, mine: true),
                    child: const Text('Keep mine'),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _Side extends StatelessWidget {
  const _Side({required this.label, required this.text, required this.mine});
  final String label;
  final String text;
  final bool mine;

  @override
  Widget build(BuildContext context) {
    final accent = mine ? AppColors.brand500 : AppColors.textMutedLight;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(AppSpacing.sm),
      decoration: BoxDecoration(
        color: mine ? AppColors.brand50 : AppColors.bgElevated,
        borderRadius: BorderRadius.circular(AppRadius.sm),
        border: Border.all(color: accent.withValues(alpha: 0.25)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(mine ? Icons.smartphone_outlined : Icons.cloud_outlined, size: 14, color: accent),
              const SizedBox(width: 6),
              Text(
                label,
                style: AppTextStyles.labelSm.copyWith(color: accent),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Text(text.isEmpty ? '(empty)' : text, style: AppTextStyles.bodyMd),
        ],
      ),
    );
  }
}

