import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/db/sync_notifier.dart';
import '../../core/api/session_health.dart';
import '../../core/theme/tokens.dart';

class SyncStatusBadge extends ConsumerWidget {
  const SyncStatusBadge({this.hideWhenHealthy = false, super.key});

  /// Renders nothing at all while everything is synced, instead of a pill that
  /// says so. A phone app bar has ~200dp of actions competing with the page
  /// title, and "Synced" is the one action that carries no news — so it earns
  /// its space only when there is something wrong. Offline, queued, and error
  /// states always render the full labelled pill.
  final bool hideWhenHealthy;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(syncNotifierProvider);
    final session = ref.watch(sessionHealthProvider);
    final (icon, color, label) = switch (session.status) {
      SessionHealthStatus.authRequired =>
        (Icons.lock_clock_outlined, AppColors.danger, 'Session expired'),
      SessionHealthStatus.offline =>
        (Icons.cloud_off_outlined, AppColors.warning, 'Offline'),
      SessionHealthStatus.forbidden =>
        (Icons.lock_outline_rounded, AppColors.warning, 'Access changed'),
      SessionHealthStatus.serviceError =>
        (Icons.cloud_off_outlined, AppColors.danger, 'Service issue'),
      SessionHealthStatus.unknown =>
        (Icons.cloud_queue_outlined, AppColors.textMutedLight, 'Ready'),
      SessionHealthStatus.healthy => switch (state.status) {
      SyncStatus.syncing => (Icons.sync, AppColors.brand500, 'Syncing'),
      SyncStatus.offline => (Icons.cloud_off, AppColors.warning, 'Offline'),
      SyncStatus.queued => (Icons.cloud_upload_outlined, AppColors.warning, '${state.pending} queued'),
      // With an empty queue this used to render "0 queued" in danger red — the
      // queue was never the problem, the request was.
      SyncStatus.error => (
          Icons.error_outline,
          AppColors.danger,
          state.failed > 0
              ? '${state.failed} issues'
              : state.pending > 0
                  ? '${state.pending} queued'
                  : 'Recovering automatically',
        ),
      SyncStatus.idle => (Icons.cloud_done_outlined, AppColors.success, 'Synced'),
      },
    };
    final iconWidget = Icon(icon, size: 16, color: color);
    final healthy = session.status == SessionHealthStatus.healthy &&
        state.status == SyncStatus.idle &&
        state.pending == 0 &&
        state.failed == 0;
    if (hideWhenHealthy && healthy) return const SizedBox.shrink();
    return Tooltip(
      message: session.lastFailure?.userMessage ?? (state.failed > 0
          ? '${state.failed} changes need attention'
          : state.pending > 0
              ? '${state.pending} saved locally · Syncing automatically'
              : 'Updates are synchronised automatically'),
      child: InkWell(
        onTap: state.failed > 0 ? () => context.push('/sync-issues') : null,
        borderRadius: BorderRadius.circular(AppRadius.full),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [color.withValues(alpha: 0.16), color.withValues(alpha: 0.07)],
            ),
            borderRadius: BorderRadius.circular(AppRadius.full),
          ),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            state.status == SyncStatus.syncing ? iconWidget.animate(onPlay: (controller) => controller.repeat()).rotate(duration: 1200.ms) : iconWidget,
            const SizedBox(width: 5),
            Text(label, style: TextStyle(color: color, fontSize: 12, fontWeight: FontWeight.w600)),
          ]),
        ),
      ),
    );
  }
}
