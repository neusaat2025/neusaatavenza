/// The steps of the Log visit / Plan visit flow.
///
/// Built from the company's plan and the user's role: e-Detailing, Samples,
/// RCPA and Prescription belong to Pro features, so a Core company never sees
/// them. The server refuses them too; hiding keeps the flow honest.
enum VisitStep {
  who('Who'),
  details('Details'),
  detailing('E-detailing'),
  samples('Samples'),
  rcpa('RCPA'),
  prescription('Prescription'),
  confirm('Confirm');

  const VisitStep(this.label);
  final String label;

  /// "Skip" means nothing was handed over or recorded at this step.
  bool get skippable => this == samples || this == rcpa || this == prescription;
}

/// [plan]: scheduling a future visit, which records no outcome.
/// [doctorVisit]: samples, RCPA and prescription are doctor concepts.
/// Prescription intent is stored under RCPA, so it follows [canRcpa].
List<VisitStep> visitStepsFor({
  required bool plan,
  required bool doctorVisit,
  required bool canDetailing,
  required bool canSamples,
  required bool canRcpa,
}) {
  if (plan) return const [VisitStep.who, VisitStep.details, VisitStep.confirm];
  return [
    VisitStep.who,
    VisitStep.details,
    if (canDetailing) VisitStep.detailing,
    if (doctorVisit && canSamples) VisitStep.samples,
    if (doctorVisit && canRcpa) ...[VisitStep.rcpa, VisitStep.prescription],
    VisitStep.confirm,
  ];
}
