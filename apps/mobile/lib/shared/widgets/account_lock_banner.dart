import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/account_integrity_api.dart';
import '../../core/theme/tokens.dart';

/// Persistent banner shown at top of every screen when account is LOCKED.
/// Vocabulary: never use "fraud/cheat/fake/caught" — always "under review".
class AccountLockBanner extends ConsumerWidget {
  const AccountLockBanner({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(accountIntegrityStatusProvider);
    return async.maybeWhen(
      data: (s) {
        if (!s.isLocked) return const SizedBox.shrink();
        return Material(
          color: Theme.of(context).brightness == Brightness.light
              ? AppColors.dangerLight
              : AppColors.danger.withValues(alpha: 0.22),
          child: InkWell(
            onTap: () => context.push('/appeal'),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md, vertical: AppSpacing.sm),
              child: Row(
                children: [
                  const Icon(Icons.lock_outline_rounded, color: AppColors.danger, size: 19),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Account under review',
                          style: TextStyle(color: AppColors.danger, fontWeight: FontWeight.w700),
                        ),
                        if (s.caseId != null)
                          Text(
                            'Case ${s.caseId} • Tap to view or submit appeal',
                            style: AppTextStyles.labelSm.copyWith(color: AppColors.danger),
                          ),
                      ],
                    ),
                  ),
                  const Icon(Icons.chevron_right_rounded, color: AppColors.danger),
                ],
              ),
            ),
          ),
        );
      },
      orElse: () => const SizedBox.shrink(),
    );
  }
}

/// Wraps a button so that — when the account is LOCKED — pressing it shows
/// a friendly "under review" snack instead of dispatching the action.
class LockAwareButton extends ConsumerWidget {
  const LockAwareButton({super.key, required this.child, required this.onPressed});

  final Widget child;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final async = ref.watch(accountIntegrityStatusProvider);
    final locked = async.maybeWhen(data: (s) => s.isLocked, orElse: () => false);
    // No AbsorbPointer here: it would swallow the tap before the GestureDetector
    // below could show the explanation, so a locked rep would see a dead button
    // and assume the app was broken. The child is wrapped in IgnorePointer
    // instead — that disables the *inner* action while still letting this
    // GestureDetector receive the tap and explain why.
    return Opacity(
      opacity: locked ? 0.45 : 1.0,
      child: GestureDetector(
        onTap: locked
            ? () => ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(content: Text('Action restricted while your account is under review.')),
                )
            : onPressed,
        child: IgnorePointer(ignoring: locked, child: child),
      ),
    );
  }
}
