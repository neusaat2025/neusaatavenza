import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/tokens.dart';
import '../../../core/rbac/permissions.dart';
import '../../../shared/widgets/adaptive_layout.dart';
import '../../../shared/widgets/app_snack.dart';
import '../ai_messages.dart';
import 'device_profiler.dart';
import 'model_catalog.dart';
import 'model_manager.dart';

class ModelSetupScreen extends ConsumerStatefulWidget {
  const ModelSetupScreen({super.key});
  @override
  ConsumerState<ModelSetupScreen> createState() => _ModelSetupScreenState();
}

class _ModelSetupScreenState extends ConsumerState<ModelSetupScreen> {
  final Map<String, Duration> _eta = {};

  @override
  Widget build(BuildContext context) {
    if (ref.watch(permissionsProvider).valueOrNull?.canAi() != true) {
      return const Scaffold(body: SizedBox.shrink());
    }
    final asyncState = ref.watch(modelManagerProvider);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Avenza AI'),
        actions: [
          TextButton(
            onPressed: () async {
              await ref.read(modelManagerProvider.notifier).recordAiSetupDismiss();
              if (context.mounted) context.pop();
            },
            child: const Text('Skip for now'),
          ),
        ],
      ),
      body: asyncState.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(child: Text(friendlyAiError(e))),
        data: (s) {
          final recommended = s.recommendedId;
          final profile = s.deviceProfile;
          PackFit fitFor(ModelEntry m) =>
              profile == null ? PackFit.fits : DeviceProfiler.fitOf(profile, m);
          // The recommended pack first, then the others this phone can run,
          // then the ones it cannot — so the first button is the right one.
          int rank(ModelEntry m) =>
              m.id == recommended ? 0 : fitFor(m) == PackFit.fits ? 1 : 2;
          final packs = [...s.availableModels]..sort((a, b) => rank(a).compareTo(rank(b)));
          return AdaptivePage(
            scrollable: true,
            maxWidth: 1280,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
              PageHeader(
                title: 'Get Avenza AI',
                subtitle: 'Your personal assistant, right on your phone.',
                leading: Container(
                  width: 48,
                  height: 48,
                  decoration: BoxDecoration(
                    gradient: AppGradients.brand,
                    borderRadius: BorderRadius.circular(AppRadius.md),
                  ),
                  child: const Icon(Icons.auto_awesome_rounded, color: Colors.white),
                ),
              ),
              const SizedBox(height: AppSpacing.sm),
              Text(
                'Download once — it works without internet, and your data stays on this phone. '
                'We have marked the best pack for your phone.',
                style: AppTextStyles.bodyMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: AppSpacing.lg),
              _DeviceCard(state: s),
              const SizedBox(height: AppSpacing.lg),
              ResponsiveGrid(
                minItemWidth: 360,
                maxColumns: 3,
                children: [
                  for (final m in packs)
                    _ModelCard(
                    entry: m,
                    fit: fitFor(m),
                    isDownloaded: s.downloadedModelIds.contains(m.id),
                    isActive: s.activeModelId == m.id,
                    isRecommended: recommended == m.id,
                    progress: s.downloadProgress[m.id],
                    status: s.downloadStatus[m.id],
                    eta: _eta[m.id],
                    onDownload: () async {
                      final eta = await ref
                          .read(modelManagerProvider.notifier)
                          .estimatedDownloadTime(m);
                      if (!mounted) return;
                      setState(() => _eta[m.id] = eta);
                      await ref.read(modelManagerProvider.notifier).downloadModel(m);
                    },
                    onPause: () =>
                        ref.read(modelManagerProvider.notifier).pauseDownload(m.id),
                    onResume: () =>
                        ref.read(modelManagerProvider.notifier).resumeDownload(m.id),
                    onCancel: () =>
                        ref.read(modelManagerProvider.notifier).cancelDownload(m.id),
                    onActivate: () async {
                      await ref.read(modelManagerProvider.notifier).setActiveModel(m.id);
                      if (context.mounted) showAppSnack(context, '${m.name} is ready to use');
                    },
                    onDelete: () async {
                      final ok = await showDialog<bool>(
                        context: context,
                        builder: (ctx) => AlertDialog(
                          title: Text('Remove ${m.name}?'),
                          content: const Text('It frees up space on your phone. You can download it again any time.'),
                          actions: [
                            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Remove')),
                          ],
                        ),
                      );
                      if (ok == true) {
                        await ref.read(modelManagerProvider.notifier).deleteModel(m.id);
                      }
                    },
                  ),
                ],
              ),
              const SizedBox(height: AppSpacing.lg),
              if (s.error != null)
                Container(
                  padding: const EdgeInsets.all(AppSpacing.md),
                  decoration: BoxDecoration(
                    color: AppColors.danger.withValues(alpha: 0.08),
                    borderRadius: BorderRadius.circular(AppRadius.md),
                  ),
                  child: Text(s.error!, style: AppTextStyles.bodyMd.copyWith(color: AppColors.danger)),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _DeviceCard extends StatelessWidget {
  const _DeviceCard({required this.state});
  final ModelManagerState state;
  @override
  Widget build(BuildContext context) {
    final p = state.deviceProfile;
    final rec = state.recommendedId == null ? null : modelById(state.recommendedId!);
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        gradient: AppGradients.brand,
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Your phone',
            style: AppTextStyles.labelMd.copyWith(color: Colors.white70, fontWeight: FontWeight.w600)),
        const SizedBox(height: 6),
        Text(
          p == null
              ? 'Checking your phone…'
              : rec != null && DeviceProfiler.canRun(p, rec)
                  ? 'A good fit for ${rec.name}'
                  : 'Short of memory or space for Avenza AI',
          style: AppTextStyles.headingMd.copyWith(color: Colors.white, fontWeight: FontWeight.w700),
        ),
        if (p != null) ...[
          const SizedBox(height: AppSpacing.sm),
          Text('Free space: ${p.freeStorageGb.toStringAsFixed(1)} GB',
              style: AppTextStyles.bodySm.copyWith(color: Colors.white)),
        ],
      ]),
    );
  }
}

class _ModelCard extends StatelessWidget {
  const _ModelCard({
    required this.entry,
    required this.fit,
    required this.isDownloaded,
    required this.isActive,
    required this.isRecommended,
    required this.progress,
    required this.status,
    required this.eta,
    required this.onDownload,
    required this.onPause,
    required this.onResume,
    required this.onCancel,
    required this.onActivate,
    required this.onDelete,
  });

  final ModelEntry entry;
  final PackFit fit;
  final bool isDownloaded;
  final bool isActive;
  final bool isRecommended;
  final double? progress;
  final DownloadStatus? status;
  final Duration? eta;
  final VoidCallback onDownload;
  final VoidCallback onPause;
  final VoidCallback onResume;
  final VoidCallback onCancel;
  final VoidCallback onActivate;
  final VoidCallback onDelete;

  @override
  Widget build(BuildContext context) {
    final isPaused = status == DownloadStatus.paused;
    final isVerifying = status == DownloadStatus.verifying;
    final downloading = status == DownloadStatus.downloading || isVerifying || isPaused;
    return Container(
      padding: const EdgeInsets.all(AppSpacing.lg),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        color: Theme.of(context).cardColor,
        border: isRecommended
            ? Border.all(color: AppColors.brand500, width: 2)
            : null,
        boxShadow: AppElevation.level1(Theme.of(context).brightness),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(entry.name, style: AppTextStyles.headingMd.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: AppSpacing.sm),
        Wrap(
          spacing: AppSpacing.xs,
          runSpacing: AppSpacing.xs,
          children: [
            if (isRecommended) const _Tag('Recommended for your phone', color: AppColors.brand500),
            if (isActive) const _Tag('In use', color: AppColors.success),
            if (!isDownloaded && fit == PackFit.needsMoreMemory)
              const _Tag('Needs a phone with more memory', color: AppColors.warning),
            if (!isDownloaded && fit == PackFit.needsSpace)
              const _Tag('Free up space to download', color: AppColors.warning),
          ],
        ),
        const SizedBox(height: 6),
        Text(isDownloaded ? 'On this phone' : '${entry.sizeGb.toStringAsFixed(1)} GB download · Wi-Fi only',
            style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: 6),
        Text(entry.description, style: AppTextStyles.bodySm),
        const SizedBox(height: AppSpacing.md),
        if (downloading)
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            LinearProgressIndicator(
              value: isVerifying ? null : progress,
              minHeight: 6,
            ),
            const SizedBox(height: 6),
            Text(
              isVerifying
                  ? 'Getting ready…'
                  : isPaused
                      ? 'Paused · ${((progress ?? 0) * 100).toStringAsFixed(0)}%'
                      : '${((progress ?? 0) * 100).toStringAsFixed(0)}%${eta != null ? " · ~${_humanDuration(eta!)} remaining" : ""}',
              style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
            if (!isVerifying) ...[
              const SizedBox(height: AppSpacing.sm),
              Row(children: [
                if (isPaused)
                  FilledButton.tonalIcon(
                    onPressed: onResume,
                    icon: const Icon(Icons.play_arrow_rounded, size: 18),
                    label: const Text('Resume'),
                  )
                else
                  FilledButton.tonalIcon(
                    onPressed: onPause,
                    icon: const Icon(Icons.pause_rounded, size: 18),
                    label: const Text('Pause'),
                  ),
                const Spacer(),
                TextButton.icon(
                  onPressed: onCancel,
                  icon: const Icon(Icons.close_rounded, size: 18, color: AppColors.danger),
                  label: Text('Cancel', style: AppTextStyles.headingSm.copyWith(color: AppColors.danger)),
                ),
              ]),
            ],
          ])
        else if (isDownloaded)
          Row(children: [
            if (!isActive)
              FilledButton.tonal(onPressed: onActivate, child: const Text('Use this pack')),
            if (isActive) Text('In use', style: AppTextStyles.headingSm.copyWith(color: AppColors.success)),
            const Spacer(),
            TextButton.icon(
              onPressed: onDelete,
              icon: const Icon(Icons.delete_outline, size: 18, color: AppColors.danger),
              label: Text('Remove', style: AppTextStyles.headingSm.copyWith(color: AppColors.danger)),
            ),
          ])
        else if (isRecommended)
          FilledButton.icon(
            onPressed: fit == PackFit.fits ? onDownload : null,
            icon: const Icon(Icons.download),
            label: const Text('Download'),
          )
        else
          OutlinedButton.icon(
            onPressed: fit == PackFit.fits ? onDownload : null,
            icon: const Icon(Icons.download),
            label: const Text('Download'),
          ),
      ]),
    );
  }

  static String _humanDuration(Duration d) {
    if (d.inHours >= 1) return '${d.inHours}h ${d.inMinutes % 60}m';
    if (d.inMinutes >= 1) return '${d.inMinutes} min';
    return '${d.inSeconds}s';
  }
}

class _Tag extends StatelessWidget {
  const _Tag(this.text, {required this.color});
  final String text;
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(AppRadius.sm),
        ),
        child: Text(text, style: AppTextStyles.labelSm.copyWith(color: color, fontWeight: FontWeight.w700)),
      );
}
