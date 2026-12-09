import type { AccessLevel } from "../routes/rbac.js";
import { planError } from "./tour-plan-revisions.service.js";

type Lookup<A> = (actor: A, module: string) => Promise<AccessLevel>;
type PlannedFeatures = { sampleSelections?: unknown[] | null; detailingSelections?: unknown[] | null };
const RANK: Record<string, number> = { none: 0, read: 1, write: 2, full: 3 };

/**
 * Sample and e-detailing planning inside a tour plan belong to the Samples and
 * e-Detailing features (Pro and above). The screens hide them on other plans;
 * this keeps an old or hand-made request from saving them anyway. Same rule as
 * a visit: samples need write, presenting material needs read.
 */
export async function assertPlanningFeatures<A>(actor: A, days: PlannedFeatures[], lookup: Lookup<A>): Promise<void> {
  if (days.some((day) => (day.sampleSelections?.length ?? 0) > 0)
    && RANK[await lookup(actor, "samples")]! < RANK.write!) {
    planError(403, "Sample planning is not available for your account or company plan.");
  }
  if (days.some((day) => (day.detailingSelections?.length ?? 0) > 0)
    && RANK[await lookup(actor, "detailing")]! < RANK.read!) {
    planError(403, "E-detailing planning is not available for your account or company plan.");
  }
}
