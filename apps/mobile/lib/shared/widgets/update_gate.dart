import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/tokens.dart';
import '../../core/update/release_policy.dart';
import '../../core/update/update_service.dart';
import 'brand_mark.dart';
import 'pr_button.dart';

/// Wraps the whole app and stands between the rep and an unsupported build.
///
/// Three distinct jobs, deliberately in one place so they cannot contradict
/// each other:
///
///  * **Mandatory / maintenance** — replaces the app entirely. There is no
///    dismiss path and no back gesture out of it.
///  * **Optional** — a dismissible sheet over the app, which stays usable.
///  * **Downloaded** — a restart prompt once a background download finishes.
class UpdateGate extends ConsumerWidget {
  const UpdateGate({required this.child, super.key});

  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(updateControllerProvider);

    // A blocking state replaces the tree rather than covering it: the app below
    // must not keep polling, animating or holding a camera while the rep is
    // locked out of it.
    if (state.blocks) {
      return _BlockingScreen(state: state);
    }

    return Stack(
      children: [
        child,
        if (state.awaitingRestart)
          Positioned(left: 0, right: 0, bottom: 0, child: _RestartBanner(state: state)),
        if (state.showsOptionalPrompt)
          Positioned.fill(child: _OptionalPrompt(state: state)),
      ],
    );
  }
}

/// Full-screen, unskippable. Used for a build below the minimum supported
/// version, and for maintenance.
class _BlockingScreen extends ConsumerWidget {
  const _BlockingScreen({required this.state});

  final UpdateState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final maintenance = state.action == UpdateAction.maintenance;
    final theme = Theme.of(context);

    return Directionality(
      textDirection: TextDirection.ltr,
      child: PopScope(
        // The whole point: back must not get out of this.
        canPop: false,
        child: Scaffold(
          backgroundColor: theme.colorScheme.surface,
          body: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(AppSpacing.xl),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Center(
                        child: Container(
                          width: 96,
                          height: 96,
                          padding: const EdgeInsets.all(96 * (1 - kBrandMarkFill) / 2),
                          decoration: BoxDecoration(
                            color: Colors.white,
                            borderRadius: BorderRadius.circular(AppRadius.xxl),
                            boxShadow: AppElevation.level2(theme.brightness),
                          ),
                          child: const Image(
                            image: AssetImage(kBrandMarkAsset),
                            fit: BoxFit.contain,
                            filterQuality: FilterQuality.medium,
                          ),
                        ),
                      ),
                      const SizedBox(height: AppSpacing.xl),
                      Icon(
                        maintenance ? Icons.construction_rounded : Icons.system_update_rounded,
                        size: 32,
                        color: maintenance ? AppColors.warning : AppColors.brand500,
                      ),
                      const SizedBox(height: AppSpacing.md),
                      Text(
                        maintenance ? 'Down for maintenance' : 'Update required',
                        textAlign: TextAlign.center,
                        style: AppTextStyles.displayMd,
                      ),
                      const SizedBox(height: AppSpacing.sm),
                      Text(
                        _message(maintenance),
                        textAlign: TextAlign.center,
                        style: AppTextStyles.bodyMd.copyWith(color: theme.colorScheme.onSurfaceVariant),
                      ),
                      if (!maintenance) ...[
                        const SizedBox(height: AppSpacing.lg),
                        _VersionRow(state: state),
                        const SizedBox(height: AppSpacing.xl),
                        PrButton(
                          'Update now',
                          icon: const Icon(Icons.system_update_rounded, size: 18),
                          fullWidth: true,
                          onPressed: () =>
                              ref.read(updateControllerProvider.notifier).startImmediate(),
                        ),
                      ] else ...[
                        const SizedBox(height: AppSpacing.xl),
                        PrButton(
                          'Try again',
                          variant: PrButtonVariant.secondary,
                          icon: const Icon(Icons.refresh_rounded, size: 18),
                          fullWidth: true,
                          loading: state.checking,
                          onPressed: () => ref.read(updateControllerProvider.notifier).retry(),
                        ),
                      ],
                      if (state.lastError != null) ...[
                        const SizedBox(height: AppSpacing.md),
                        Text(
                          state.lastError!,
                          textAlign: TextAlign.center,
                          style: AppTextStyles.labelSm.copyWith(color: AppColors.danger),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// Why, not just what — a screen that locks someone out owes them a reason.
  String _message(bool maintenance) {
    if (maintenance) {
      return state.policy.maintenanceMessage?.trim().isNotEmpty == true
          ? state.policy.maintenanceMessage!
          : 'Neusaat Avenza is temporarily unavailable while we carry out maintenance. '
              'Your saved work is safe and will sync once we are back.';
    }
    return state.policy.updateMessage?.trim().isNotEmpty == true
        ? state.policy.updateMessage!
        : 'This version of Neusaat Avenza is no longer supported. It can no longer talk to '
            'the server safely, so you will need the latest version to carry on. '
            'Your offline work is saved and will sync after the update.';
  }
}

/// Dismissible prompt for an optional update. The app keeps working behind it.
class _OptionalPrompt extends ConsumerWidget {
  const _OptionalPrompt({required this.state});

  final UpdateState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final notes = state.policy.releaseNotes?.trim();

    return Material(
      color: Colors.black.withValues(alpha: 0.45),
      child: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(AppSpacing.lg),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Container(
                padding: const EdgeInsets.all(AppSpacing.xl),
                decoration: BoxDecoration(
                  color: theme.colorScheme.surface,
                  borderRadius: BorderRadius.circular(AppRadius.xxl),
                  boxShadow: AppElevation.level3(theme.brightness),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Container(
                          width: 40,
                          height: 40,
                          decoration: BoxDecoration(
                            gradient: AppGradients.tonal(AppColors.brand500, theme.brightness),
                            borderRadius: BorderRadius.circular(AppRadius.md),
                          ),
                          child: const Icon(Icons.system_update_rounded, color: AppColors.brand600),
                        ),
                        const SizedBox(width: AppSpacing.md),
                        const Expanded(
                          child: Text('Update available', style: AppTextStyles.headingMd),
                        ),
                      ],
                    ),
                    const SizedBox(height: AppSpacing.md),
                    Text(
                      state.policy.updateMessage?.trim().isNotEmpty == true
                          ? state.policy.updateMessage!
                          : 'A newer version of Neusaat Avenza is ready. It downloads in the '
                              'background — you can carry on working while it does.',
                      style: AppTextStyles.bodySm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    _VersionRow(state: state),
                    if (notes != null && notes.isNotEmpty) ...[
                      const SizedBox(height: AppSpacing.lg),
                      Text(
                        "WHAT'S NEW",
                        style: AppTextStyles.overline.copyWith(color: theme.colorScheme.onSurfaceVariant),
                      ),
                      const SizedBox(height: AppSpacing.xs),
                      ConstrainedBox(
                        constraints: const BoxConstraints(maxHeight: 160),
                        child: SingleChildScrollView(
                          child: Text(notes, style: AppTextStyles.bodySm),
                        ),
                      ),
                    ],
                    const SizedBox(height: AppSpacing.xl),
                    PrButton(
                      'Update now',
                      icon: const Icon(Icons.download_rounded, size: 18),
                      fullWidth: true,
                      onPressed: () => ref.read(updateControllerProvider.notifier).startFlexible(),
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    PrButton(
                      'Later',
                      variant: PrButtonVariant.ghost,
                      fullWidth: true,
                      onPressed: () => ref.read(updateControllerProvider.notifier).dismiss(),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Current → latest, so the rep can see what they are moving between.
class _VersionRow extends StatelessWidget {
  const _VersionRow({required this.state});

  final UpdateState state;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final current = state.build?.version;
    final latest = state.policy.latestVersion;
    if (current == null && latest == null) return const SizedBox.shrink();

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
      decoration: BoxDecoration(
        color: theme.colorScheme.onSurface.withValues(alpha: 0.04),
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          _cell(context, 'Installed', current ?? '—'),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md),
            child: Icon(Icons.arrow_forward_rounded, size: 16, color: theme.colorScheme.onSurfaceVariant),
          ),
          _cell(context, 'Latest', latest ?? '—', highlight: true),
        ],
      ),
    );
  }

  Widget _cell(BuildContext context, String label, String value, {bool highlight = false}) {
    final theme = Theme.of(context);
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(label, style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        Text(
          value,
          style: AppTextStyles.headingSm.copyWith(
            color: highlight ? AppColors.brand600 : theme.colorScheme.onSurface,
            fontWeight: FontWeight.w800,
          ),
        ),
      ],
    );
  }
}

/// The download finished; applying it needs a restart.
class _RestartBanner extends ConsumerWidget {
  const _RestartBanner({required this.state});

  final UpdateState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.md),
        child: Material(
          color: theme.colorScheme.surface,
          borderRadius: BorderRadius.circular(AppRadius.lg),
          elevation: 6,
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.md),
            child: Row(
              children: [
                const Icon(Icons.check_circle_rounded, color: AppColors.success, size: 20),
                const SizedBox(width: AppSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text('Update ready', style: AppTextStyles.bodySm.copyWith(fontWeight: FontWeight.w700)),
                      Text(
                        'Restart to finish installing.',
                        style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: AppSpacing.sm),
                FilledButton(
                  onPressed: () => ref.read(updateControllerProvider.notifier).completeFlexible(),
                  child: const Text('Restart'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
