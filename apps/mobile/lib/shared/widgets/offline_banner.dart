import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/db/sync_notifier.dart';
import '../../core/theme/tokens.dart';

/// Persistent amber banner that slides in below the AppBar when the device
/// loses connectivity. Slides out (with a small sync-success animation) when
/// connectivity is restored.
class OfflineBanner extends ConsumerWidget {
  const OfflineBanner({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sync = ref.watch(syncNotifierProvider);
    final isOffline = sync.status == SyncStatus.offline;
    final pending = sync.pending;

    // The child must collapse to nothing when hidden, not merely become
    // transparent. AnimatedSlide/AnimatedOpacity only affect painting — the
    // parent Column in AppShell kept reserving this banner's full height on
    // every route, which cost ~70dp of blank space under the app bar app-wide.
    // ActionBar (the sibling at the bottom of the same Column) already does it
    // this way; this widget was the outlier.
    //
    // IgnorePointer stays as hygiene: while the reveal animates, the slot
    // exists but the banner is not yet meaningfully visible.
    return IgnorePointer(
      ignoring: !isOffline,
      child: AnimatedSize(
        duration: AppMotion.normal,
        curve: AppMotion.curveInOut,
        alignment: Alignment.topCenter,
        child: !isOffline
            ? const SizedBox(width: double.infinity, height: 0)
            : Material(
                color: Theme.of(context).brightness == Brightness.light
                    ? AppColors.warningLight
                    : AppColors.warning.withValues(alpha: 0.22),
                // No SafeArea here: this sits *below* an AppBar that already
                // consumed the status bar inset, and MediaQuery still reports
                // that inset to siblings — so a SafeArea applied it a second
                // time, adding a phantom ~35dp.
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: AppSpacing.lg,
                    vertical: AppSpacing.sm,
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.cloud_off_rounded, size: 18, color: AppColors.warning),
                      const SizedBox(width: AppSpacing.sm),
                      Expanded(
                        child: Text(
                          pending > 0
                              ? 'Offline mode · $pending item${pending == 1 ? '' : 's'} queued to sync'
                              : 'Offline mode · changes will sync when connection returns',
                          style: AppTextStyles.labelMd.copyWith(color: AppColors.warning, fontWeight: FontWeight.w700),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
      ),
    );
  }
}
