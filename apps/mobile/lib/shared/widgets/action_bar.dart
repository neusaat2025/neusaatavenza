import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/tokens.dart';
import '../haptics.dart';

/// A single action in the [ActionBar].
class ActionBarItem {
  const ActionBarItem({
    required this.icon,
    required this.label,
    required this.onTap,
    this.isPrimary = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool isPrimary;
}

/// State for the persistent contextual action bar.
class ActionBarState {
  const ActionBarState({this.items = const [], this.title});
  final List<ActionBarItem> items;
  final String? title;
}

class ActionBarController extends StateNotifier<ActionBarState> {
  ActionBarController() : super(const ActionBarState());

  Timer? _autoDismiss;

  /// Show the action bar with [items]. Auto-dismisses after [autoDismissAfter]
  /// (defaults to 8 seconds) unless overridden.
  void show({
    required List<ActionBarItem> items,
    String? title,
    Duration autoDismissAfter = const Duration(seconds: 8),
  }) {
    _autoDismiss?.cancel();
    state = ActionBarState(items: items, title: title);
    if (autoDismissAfter != Duration.zero) {
      _autoDismiss = Timer(autoDismissAfter, dismiss);
    }
  }

  void dismiss() {
    _autoDismiss?.cancel();
    state = const ActionBarState();
  }

  @override
  void dispose() {
    _autoDismiss?.cancel();
    super.dispose();
  }
}

final actionBarProvider =
    StateNotifierProvider<ActionBarController, ActionBarState>(
        (_) => ActionBarController());

/// The persistent contextual action bar widget. Sits above the BottomNavBar
/// and slides in from the bottom when contextual actions are available.
/// Mount it once inside `AppShell`.
class ActionBar extends ConsumerWidget {
  const ActionBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(actionBarProvider);
    final visible = s.items.isNotEmpty;

    return AnimatedSlide(
      duration: const Duration(milliseconds: 280),
      curve: Curves.easeOutCubic,
      offset: visible ? Offset.zero : const Offset(0, 1.5),
      child: AnimatedOpacity(
        duration: const Duration(milliseconds: 200),
        opacity: visible ? 1 : 0,
        child: !visible
            ? const SizedBox.shrink()
            : Material(
                elevation: 8,
                child: Container(
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.surface,
                  ),
                  padding: const EdgeInsets.symmetric(
                    horizontal: AppSpacing.sm,
                    vertical: AppSpacing.sm,
                  ),
                  child: SafeArea(
                    top: false,
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                      children: [
                        for (final item in s.items)
                          Expanded(
                            child: _ActionButton(
                              item: item,
                              onTap: () {
                                AppHaptics.light();
                                item.onTap();
                                ref.read(actionBarProvider.notifier).dismiss();
                              },
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              ),
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  const _ActionButton({required this.item, required this.onTap});
  final ActionBarItem item;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final fg = item.isPrimary ? Colors.white : AppColors.brand500;
    final bg = item.isPrimary ? AppColors.brand500 : Colors.transparent;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: Material(
        color: bg,
        borderRadius: BorderRadius.circular(AppRadius.md),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(AppRadius.md),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(item.icon, size: 20, color: fg),
                const SizedBox(height: 2),
                Text(
                  item.label,
                  style: TextStyle(
                    color: fg,
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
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
