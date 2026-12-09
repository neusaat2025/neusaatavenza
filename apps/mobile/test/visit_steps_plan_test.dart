import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/visits/visit_steps.dart';

List<String> labels(List<VisitStep> steps) => steps.map((s) => s.label).toList();

void main() {
  test('Core: a doctor visit has no e-detailing, samples, RCPA or prescription step', () {
    final steps = visitStepsFor(plan: false, doctorVisit: true,
        canDetailing: false, canSamples: false, canRcpa: false);
    expect(labels(steps), ['Who', 'Details', 'Confirm']);
  });

  test('Pro and above: a doctor visit shows every step', () {
    final steps = visitStepsFor(plan: false, doctorVisit: true,
        canDetailing: true, canSamples: true, canRcpa: true);
    expect(labels(steps), ['Who', 'Details', 'E-detailing', 'Samples', 'RCPA', 'Prescription', 'Confirm']);
  });

  test('each step follows its own permission', () {
    expect(labels(visitStepsFor(plan: false, doctorVisit: true,
        canDetailing: false, canSamples: true, canRcpa: false)), ['Who', 'Details', 'Samples', 'Confirm']);
    expect(labels(visitStepsFor(plan: false, doctorVisit: true,
        canDetailing: true, canSamples: false, canRcpa: true)), ['Who', 'Details', 'E-detailing', 'RCPA', 'Prescription', 'Confirm']);
  });

  test('chemist visits never get doctor steps; planning a visit records no outcome', () {
    expect(labels(visitStepsFor(plan: false, doctorVisit: false,
        canDetailing: true, canSamples: true, canRcpa: true)), ['Who', 'Details', 'E-detailing', 'Confirm']);
    expect(labels(visitStepsFor(plan: true, doctorVisit: true,
        canDetailing: true, canSamples: true, canRcpa: true)), ['Who', 'Details', 'Confirm']);
  });

  test('only samples, RCPA and prescription can be skipped', () {
    expect(VisitStep.values.where((s) => s.skippable).toList(),
        [VisitStep.samples, VisitStep.rcpa, VisitStep.prescription]);
  });
}
