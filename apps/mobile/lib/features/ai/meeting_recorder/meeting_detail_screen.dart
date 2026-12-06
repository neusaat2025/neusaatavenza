import 'dart:io';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/tokens.dart';
import '../../../shared/widgets/pr_app_bar.dart';
import '../ai_unavailable.dart';
import '../../../shared/widgets/app_snack.dart';
import '../../../shared/widgets/empty_state.dart';
import 'meeting_summarizer_service.dart';

class MeetingDetailScreen extends ConsumerStatefulWidget {
  const MeetingDetailScreen({required this.id, super.key});
  final String id;
  @override
  ConsumerState<MeetingDetailScreen> createState() => _MeetingDetailScreenState();
}

class _MeetingDetailScreenState extends ConsumerState<MeetingDetailScreen> {
  final AudioPlayer _player = AudioPlayer();
  bool _playing = false;

  @override
  void dispose() {
    _player.dispose();
    super.dispose();
  }

  Future<void> _togglePlay(String path) async {
    if (_playing) {
      await _player.pause();
    } else {
      if (await File(path).exists()) {
        await _player.play(DeviceFileSource(path));
      } else {
        if (mounted) showAppSnack(context, 'Recording file missing', error: true);
        return;
      }
    }
    setState(() => _playing = !_playing);
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(meetingByIdProvider(widget.id));
    return Scaffold(
      appBar: const PrAppBar(
        title: 'Meeting',
        subtitle: 'Recorded on this device',
      ),
      body: async.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(child: Text('Error: $e')),
        data: (m) {
          if (m == null) {
            return const EmptyStateView(icon: Icons.search_off, title: 'Meeting not found', description: 'The requested meeting could not be found.');
          }
          final s = m.summary;
          final summarised = s.isSummarised;
          return ListView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            children: [
              Row(children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(color: AppColors.brand500.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(99)),
                  child: Text(m.meetingType, style: const TextStyle(color: AppColors.brand500, fontWeight: FontWeight.w700, fontSize: 11)),
                ),
                const SizedBox(width: 8),
                Text('${(m.durationSeconds / 60).toStringAsFixed(0)} min',
                    style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                const Spacer(),
                Text(DateFormat('d MMM, h:mm a').format(m.createdAt),
                    style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              ]),
              const SizedBox(height: AppSpacing.lg),
              // No summary means no summary. Rendering "Summary unavailable."
              // in the brand banner, under a heading that calls it the key
              // takeaway, dresses a failure as a finding — and the footer then
              // tells the rep it was AI-generated and to review it before
              // sharing it with their manager.
              if (!summarised)
                const AiUnavailable()
              else
                Container(
                  padding: const EdgeInsets.all(AppSpacing.lg),
                  decoration: BoxDecoration(gradient: AppGradients.brand, borderRadius: BorderRadius.circular(AppRadius.lg)),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Text('Key takeaway', style: TextStyle(color: Colors.white70, fontSize: 11, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 4),
                    Text(s.oneLiner, style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w700, height: 1.3)),
                  ]),
                ),
              if (m.attendees.isNotEmpty) ...[
                const SizedBox(height: AppSpacing.lg),
                _Section(icon: Icons.group_outlined, title: 'Attendees', child: Text(m.attendees)),
              ],
              if (s.keyPoints.isNotEmpty)
                _Section(icon: Icons.format_list_bulleted, title: 'Key points', child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: s.keyPoints.map((k) => _Bullet(k)).toList())),
              if (s.actionItems.isNotEmpty)
                _Section(
                  icon: Icons.checklist,
                  title: 'Action items',
                  child: Column(children: [
                    for (var i = 0; i < s.actionItems.length; i++)
                      CheckboxListTile(
                        contentPadding: EdgeInsets.zero,
                        controlAffinity: ListTileControlAffinity.leading,
                        value: s.actionItems[i].done,
                        title: Text(s.actionItems[i].task),
                        subtitle: (s.actionItems[i].owner != null || s.actionItems[i].deadline != null)
                            ? Text([s.actionItems[i].owner, s.actionItems[i].deadline].whereType<String>().join(' · '))
                            : null,
                        onChanged: (v) async {
                          final next = [...s.actionItems];
                          next[i] = MeetingActionItem(
                              task: next[i].task,
                              owner: next[i].owner,
                              deadline: next[i].deadline,
                              done: v ?? false);
                          await ref.read(meetingRecorderProvider).updateActionItems(m.id, next);
                          ref.invalidate(meetingByIdProvider(m.id));
                        },
                      ),
                  ]),
                ),
              if (s.decisions.isNotEmpty)
                _Section(icon: Icons.verified_outlined, title: 'Decisions', child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: s.decisions.map((d) => _Bullet(d)).toList())),
              if (s.followUps.isNotEmpty)
                _Section(icon: Icons.event_repeat, title: 'Follow-ups', child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: s.followUps.map((f) => _Bullet(f)).toList())),
              const SizedBox(height: AppSpacing.lg),
              Row(children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () => _togglePlay(m.audioPath),
                    icon: Icon(_playing ? Icons.pause : Icons.play_arrow),
                    label: Text(_playing ? 'Pause' : 'Play recording'),
                  ),
                ),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: FilledButton.icon(
                    onPressed: () async {
                      final txt = '${s.title.isEmpty ? m.meetingType : s.title}\n\n${s.oneLiner}\n\nKey points:\n${s.keyPoints.map((k) => '• $k').join('\n')}\n\nAction items:\n${s.actionItems.map((a) => '• ${a.task}').join('\n')}';
                      await Clipboard.setData(ClipboardData(text: txt));
                      if (context.mounted) showAppSnack(context, 'Summary copied');
                    },
                    icon: const Icon(Icons.copy),
                    label: const Text('Copy summary'),
                  ),
                ),
              ]),
              const SizedBox(height: AppSpacing.md),
              // Only claimed when something was actually generated.
              if (summarised)
                Center(child: Text('AI-generated · review before sharing', style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant))),
            ],
          );
        },
      ),
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.icon, required this.title, required this.child});
  final IconData icon;
  final String title;
  final Widget child;
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: AppSpacing.lg),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(icon, size: 18, color: AppColors.brand500),
          const SizedBox(width: 8),
          Text(title, style: AppTextStyles.headingMd),
        ]),
        const SizedBox(height: 6),
        child,
      ]),
    );
  }
}

class _Bullet extends StatelessWidget {
  const _Bullet(this.text);
  final String text;
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Text('• '),
        Expanded(child: Text(text, style: AppTextStyles.bodyMd)),
      ]),
    );
  }
}
