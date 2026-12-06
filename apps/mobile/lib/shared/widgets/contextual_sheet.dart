import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';

/// Show a draggable bottom sheet with a drag handle. Replaces `Navigator.push`
/// for contextual flows like doctor quick-view, sample selection, filter
/// panels, etc. — bottom sheets feel faster and more native on mobile.
Future<T?> showContextualSheet<T>({
  required BuildContext context,
  required Widget Function(BuildContext) builder,
  double initialChildSize = 0.6,
  double minChildSize = 0.4,
  double maxChildSize = 0.95,
  bool isDismissible = true,
}) {
  return showModalBottomSheet<T>(
    context: context,
    useRootNavigator: true,
    isScrollControlled: true,
    isDismissible: isDismissible,
    backgroundColor: Colors.transparent,
    builder: (ctx) => DraggableScrollableSheet(
      initialChildSize: initialChildSize,
      minChildSize: minChildSize,
      maxChildSize: maxChildSize,
      expand: false,
      builder: (_, scrollController) {
        return Container(
          decoration: BoxDecoration(
            color: Theme.of(ctx).scaffoldBackgroundColor,
            borderRadius: const BorderRadius.vertical(
              top: Radius.circular(AppRadius.xl),
            ),
          ),
          child: Column(
            children: [
              // Drag handle
              Padding(
                padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm),
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: Theme.of(ctx).dividerColor,
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              Expanded(
                child: PrimaryScrollController(
                  controller: scrollController,
                  child: builder(ctx),
                ),
              ),
            ],
          ),
        );
      },
    ),
  );
}
