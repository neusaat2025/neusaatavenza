import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/theme/tokens.dart';

/// A number with plus/minus buttons and a typeable box.
///
/// Its own widget because it has to own a [TextEditingController]. The previous
/// version built `TextEditingController(text: '$value')` inside `build` and
/// keyed the field on `ValueKey('$label-$value')`, which caused both reported
/// faults:
///
///   * **Typed values were discarded.** The only handler was `onSubmitted`,
///     which fires on the keyboard's Done action and nowhere else. Typing 12
///     and tapping Save left the parent still holding the old number, so the
///     request carried the previous targets and the screen reported "Targets
///     saved" over unchanged values. Reporting on every edit is what fixes it.
///
///   * **Two digits did not fit.** 56dp had to hold the text plus the field's
///     own padding; "100" for the coverage goal never fitted at all.
///
/// The controller is only rewritten when the value changes from outside — a
/// plus or minus press — so typing is never interrupted mid-entry.
class QtyStepper extends StatefulWidget {
  const QtyStepper({
    required this.label,
    required this.unit,
    required this.value,
    required this.max,
    required this.onChanged,
    this.step = 1,
    this.trailing,
    super.key,
  });

  final String label;
  final String unit;
  final int value;
  final int max;
  final ValueChanged<int> onChanged;
  final int step;

  /// Optional badge beside the label — a shared widget has to accommodate
  /// callers that need to flag a row, and the coverage sheet simply passes
  /// nothing.
  final Widget? trailing;

  @override
  State<QtyStepper> createState() => _QtyStepperState();
}

class _QtyStepperState extends State<QtyStepper> {
  late final _controller = TextEditingController(text: '${widget.value}');
  final _focus = FocusNode();

  @override
  void didUpdateWidget(QtyStepper old) {
    super.didUpdateWidget(old);
    // Only when the number moved for a reason other than typing. Comparing
    // against the field's own text rather than the old widget value is what
    // keeps a press of "+" in sync without fighting the cursor mid-entry.
    if ('${widget.value}' != _controller.text && !_focus.hasFocus) {
      _controller.text = '${widget.value}';
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _commit(String raw) {
    final parsed = int.tryParse(raw);
    // An empty box mid-edit is not zero — the rep is still typing. Leaving the
    // value alone means backspacing to retype does not silently set a target
    // to nothing.
    if (parsed == null) return;
    widget.onChanged(parsed.clamp(0, widget.max));
  }

  /// Bring the box back in line once the rep leaves it: an out-of-range entry
  /// was clamped, and an emptied box has to show what will actually be saved.
  void _normalise() {
    if (_controller.text != '${widget.value}') {
      _controller.text = '${widget.value}';
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.md),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Flexible(
                      child: Text(widget.label,
                          overflow: TextOverflow.ellipsis,
                          style: AppTextStyles.bodyMd.copyWith(fontWeight: FontWeight.w600)),
                    ),
                    if (widget.trailing != null) ...[
                      const SizedBox(width: AppSpacing.xs),
                      widget.trailing!,
                    ],
                  ],
                ),
                Text(widget.unit,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.labelSm.copyWith(color: scheme.onSurfaceVariant)),
              ],
            ),
          ),
          IconButton.filledTonal(
            visualDensity: VisualDensity.compact,
            onPressed: widget.value <= 0
                ? null
                : () => widget.onChanged((widget.value - widget.step).clamp(0, widget.max)),
            icon: const Icon(Icons.remove, size: 18),
            tooltip: 'Decrease ${widget.label}',
          ),
          SizedBox(
            // Room for three digits — the coverage goal reaches 100 — plus the
            // field's horizontal padding.
            width: 72,
            child: Focus(
              onFocusChange: (hasFocus) {
                if (!hasFocus) _normalise();
              },
              child: TextField(
                controller: _controller,
                focusNode: _focus,
                textAlign: TextAlign.center,
                keyboardType: TextInputType.number,
                inputFormatters: [
                  FilteringTextInputFormatter.digitsOnly,
                  // Three characters is all any target needs, and it stops an
                  // accidental long number overflowing the box.
                  LengthLimitingTextInputFormatter(3),
                ],
                decoration: const InputDecoration(
                  isDense: true,
                  border: InputBorder.none,
                  contentPadding: EdgeInsets.symmetric(vertical: 8),
                ),
                style: AppTextStyles.headingSm,
                // Every keystroke, not just the Done action.
                onChanged: _commit,
                onSubmitted: (raw) {
                  _commit(raw);
                  _normalise();
                },
              ),
            ),
          ),
          IconButton.filledTonal(
            visualDensity: VisualDensity.compact,
            onPressed: widget.value >= widget.max
                ? null
                : () => widget.onChanged((widget.value + widget.step).clamp(0, widget.max)),
            icon: const Icon(Icons.add, size: 18),
            tooltip: 'Increase ${widget.label}',
          ),
        ],
      ),
    );
  }
}
