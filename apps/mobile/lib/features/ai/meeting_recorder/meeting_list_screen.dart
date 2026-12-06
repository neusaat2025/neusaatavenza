import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/tokens.dart';
import '../../../shared/widgets/pr_app_bar.dart';
import '../../../shared/widgets/empty_state.dart';
import '../../../shared/widgets/skeleton.dart';
import 'meeting_summarizer_service.dart';

class MeetingListScreen extends ConsumerWidget {
  const MeetingListScreen({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(meetingListProvider);
    return Scaffold(
      appBar: PrAppBar(
        title: 'Meetings',
        // A count, because the first thing a rep wants from a list is whether
        // what they are looking for is in it.
        subtitle: switch (list) {
          AsyncData(:final value) when value.isEmpty => 'Nothing recorded yet',
          AsyncData(:final value) => '${value.length} on this device',
          _ => null,
        },
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => context.push('/ai/meetings/new'),
        icon: const Icon(Icons.fiber_manual_record),
        label: const Text('Record'),
      ),
      body: list.when(
        loading: () => ListView.builder(itemCount: 6, itemBuilder: (_, __) => const Padding(padding: EdgeInsets.all(AppSpacing.md), child: SkeletonCard())),
        error: (e, _) => Center(child: Text('Couldn\'t load: $e')),
        data: (rows) {
          if (rows.isEmpty) {
            return const EmptyStateView(
              icon: Icons.mic_none,
              title: 'No meetings yet',
              // No promise about summarising: it depends on a model being
              // installed and working, and an empty state that guarantees it is
              // the first thing a rep will find untrue.
              description: 'Record a team standup or doctor session. The audio and transcript stay on this device.',
            );
          }
          return ListView.separated(
            itemCount: rows.length,
            separatorBuilder: (_, __) => const Divider(height: 1),
            itemBuilder: (_, i) {
              final m = rows[i];
              return Dismissible(
                key: ValueKey(m.id),
                background: Container(color: AppColors.danger, alignment: Alignment.centerLeft, padding: const EdgeInsets.symmetric(horizontal: 18), child: const Icon(Icons.delete, color: Colors.white)),
                secondaryBackground: Container(color: AppColors.danger, alignment: Alignment.centerRight, padding: const EdgeInsets.symmetric(horizontal: 18), child: const Icon(Icons.delete, color: Colors.white)),
                confirmDismiss: (_) async {
                  return await showDialog<bool>(
                        context: context,
                        builder: (ctx) => AlertDialog(
                          title: const Text('Delete meeting?'),
                          content: const Text('Recording and transcript will be permanently removed.'),
                          actions: [
                            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Delete')),
                          ],
                        ),
                      ) ?? false;
                },
                onDismissed: (_) async {
                  await ref.read(meetingRecorderProvider).delete(m.id);
                  ref.invalidate(meetingListProvider);
                },
                child: ListTile(
                  leading: CircleAvatar(
                    backgroundColor: AppColors.brand500.withValues(alpha: 0.12),
                    child: const Icon(Icons.mic, color: AppColors.brand500),
                  ),
                  title: Text(m.summary.title.isEmpty ? m.meetingType : m.summary.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                  // The one-liner is shown only when there is one. An
                  // unsummarised meeting stores the placeholder 'Summary
                  // unavailable.', and rendering it here made the list read as
                  // a column of failures rather than a list of recordings.
                  subtitle: Text(
                    [
                      '${DateFormat('d MMM · h:mm a').format(m.createdAt)} · '
                          '${(m.durationSeconds / 60).toStringAsFixed(0)} min',
                      if (m.summary.isSummarised) m.summary.oneLiner,
                    ].join('\n'),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  isThreeLine: m.summary.isSummarised,
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.push('/ai/meetings/${m.id}'),
                ),
              );
            },
          );
        },
      ),
    );
  }
}
