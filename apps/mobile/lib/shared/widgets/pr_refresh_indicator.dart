import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';
import '../haptics.dart';

/// [RefreshIndicator] that fires a haptic tick when the pull actually triggers.
///
/// Wrapping this rather than calling `AppHaptics` inside each `onRefresh`
/// keeps the feedback consistent — and means a new pull-to-refresh screen
/// gets it by default instead of by remembering. `AppHaptics` already
/// no-ops when the platform asks for reduced motion.
class PrRefreshIndicator extends StatelessWidget {
  const PrRefreshIndicator({
    required this.onRefresh,
    required this.child,
    this.displacement = 40.0,
    super.key,
  });

  final Future<void> Function() onRefresh;
  final Widget child;
  final double displacement;

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      displacement: displacement,
      color: AppColors.brand500,
      backgroundColor: Theme.of(context).colorScheme.surface,
      onRefresh: () async {
        AppHaptics.light();
        await onRefresh();
      },
      child: child,
    );
  }
}
