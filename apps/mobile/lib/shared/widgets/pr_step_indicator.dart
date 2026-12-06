import 'package:flutter/material.dart';
import '../../core/theme/tokens.dart';

/// Horizontal step indicator for multi-step bottom-sheet wizards.
class PrStepIndicator extends StatelessWidget {
  const PrStepIndicator({
    required this.steps,
    required this.current,
    super.key,
  });

  final List<String> steps;
  /// Zero-based index of the active step.
  final int current;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: AppSpacing.md),
      child: Row(
        children: [
          for (var i = 0; i < steps.length; i++) ...[
            if (i > 0) _connector(i),
            _step(context, i),
          ],
        ],
      ),
    );
  }

  Widget _step(BuildContext context, int i) {
    final done    = i < current;
    final active  = i == current;
    final pending = i > current;

    return Expanded(
      child: Column(
        children: [
          AnimatedContainer(
            duration: AppMotion.normal,
            curve: AppMotion.curveOut,
            width: active ? 28 : 22,
            height: active ? 28 : 22,
            decoration: BoxDecoration(
              color: done
                  ? AppColors.success
                  : active
                      ? AppColors.brand500
                      : Theme.of(context).dividerColor,
              shape: BoxShape.circle,
            ),
            child: Center(
              child: done
                  ? const Icon(Icons.check, size: 13, color: Colors.white)
                  : Text(
                      '${i + 1}',
                      style: TextStyle(
                        fontSize: active ? 12 : 11,
                        fontWeight: FontWeight.w700,
                        color: pending ? Theme.of(context).colorScheme.onSurfaceVariant : Colors.white,
                      ),
                    ),
            ),
          ),
          const SizedBox(height: 4),
          Text(
            steps[i],
            textAlign: TextAlign.center,
            style: AppTextStyles.labelSm.copyWith(
              color: active ? AppColors.brand500 : Theme.of(context).colorScheme.onSurfaceVariant,
              fontWeight: active ? FontWeight.w600 : FontWeight.w400,
            ),
          ),
        ],
      ),
    );
  }

  Widget _connector(int i) {
    final passed = i <= current;
    return Expanded(
      flex: 0,
      child: Container(
        width: 20,
        height: 2,
        color: passed ? AppColors.brand500 : const Color(0xFFE5E7EB),
      ),
    );
  }
}
