import 'package:flutter/material.dart';

import '../../core/api/coverage_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';
import '../../shared/widgets/pr_button.dart';
import '../../shared/widgets/qty_stepper.dart';

/// Edit the monthly frequency targets a rep is measured against.
///
/// `PUT /coverage/plan` has always existed and web has always exposed it, but
/// mobile had no way to reach it — a rep could see they were below target and
/// not change the target, and a manager could not set one for their team.
class CoverageTargetsSheet extends StatefulWidget {
  const CoverageTargetsSheet({
    required this.plan,
    this.repName,
    super.key,
  });

  final CoveragePlan plan;

  /// Set when a manager is editing someone else's targets.
  final String? repName;

  @override
  State<CoverageTargetsSheet> createState() => _CoverageTargetsSheetState();
}

class _CoverageTargetsSheetState extends State<CoverageTargetsSheet> {
  late int _a = widget.plan.tierAFreq;
  late int _b = widget.plan.tierBFreq;
  late int _c = widget.plan.tierCFreq;
  late int _goal = widget.plan.coverageTargetPct;

  /// Nothing to save until something moves — mirrors web's disabled Save.
  bool get _dirty =>
      _a != widget.plan.tierAFreq ||
      _b != widget.plan.tierBFreq ||
      _c != widget.plan.tierCFreq ||
      _goal != widget.plan.coverageTargetPct;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(AppSpacing.lg, AppSpacing.lg, AppSpacing.lg,
            AppSpacing.lg + sheetBottomInset(context)),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('FREQUENCY TARGETS',
                style: AppTextStyles.labelSm.copyWith(
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.2,
                  color: scheme.onSurfaceVariant,
                )),
            const SizedBox(height: 2),
            Text(widget.repName == null ? 'My coverage plan' : 'For ${widget.repName}',
                style: AppTextStyles.headingMd),
            const SizedBox(height: AppSpacing.lg),
            QtyStepper(
              label: 'Category A visits',
              unit: 'per month',
              value: _a,
              max: 31,
              onChanged: (v) => setState(() => _a = v),
            ),
            QtyStepper(
              label: 'Category B visits',
              unit: 'per month',
              value: _b,
              max: 31,
              onChanged: (v) => setState(() => _b = v),
            ),
            QtyStepper(
              label: 'Category C visits',
              unit: 'per month',
              value: _c,
              max: 31,
              onChanged: (v) => setState(() => _c = v),
            ),
            const Divider(height: AppSpacing.lg),
            QtyStepper(
              label: 'Coverage goal',
              unit: '% of universe',
              value: _goal,
              max: 100,
              step: 5,
              onChanged: (v) => setState(() => _goal = v),
            ),
            const SizedBox(height: AppSpacing.lg),
            Row(
              children: [
                Expanded(
                  child: PrButton('Cancel',
                      variant: PrButtonVariant.ghost,
                      onPressed: () => Navigator.of(context).pop()),
                ),
                const SizedBox(width: AppSpacing.sm),
                Expanded(
                  flex: 2,
                  child: PrButton(
                    'Save targets',
                    onPressed: _dirty
                        ? () => Navigator.of(context).pop(
                              widget.plan.copyWith(
                                tierAFreq: _a,
                                tierBFreq: _b,
                                tierCFreq: _c,
                                coverageTargetPct: _goal,
                              ),
                            )
                        : null,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
