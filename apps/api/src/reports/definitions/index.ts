import { register } from "../registry.js";
import { activityReports } from "./activity.js";
import { complianceReports } from "./compliance.js";
import { coverageReports } from "./coverage.js";
import { engagementReports } from "./engagement.js";
import { expenseReports } from "./expenses.js";
import { fieldForceReports } from "./field-force.js";
import { marketReports } from "./market.js";
import { masterReports } from "./masters.js";
import { salesReports } from "./sales.js";
import { sampleReports } from "./samples.js";
import { tourPlanReports } from "./tour-plan.js";
import { warehouseReports } from "./warehouse.js";

/**
 * Every report the app knows about.
 *
 * Registration is explicit and in one place so the catalogue is greppable: a
 * report that is not in this list does not exist, which is a better failure than
 * a filesystem scan quietly dropping a mis-named file.
 *
 * Called once at boot from `src/index.ts`. Idempotent by virtue of the registry
 * rejecting duplicate ids.
 */
let registered = false;

export function registerAllReports(): void {
  if (registered) return;
  registered = true;

  register(...activityReports);
  register(...sampleReports);
  register(...expenseReports);
  register(...tourPlanReports);
  register(...coverageReports);
  register(...salesReports);
  register(...fieldForceReports);
  register(...marketReports);
  register(...complianceReports);
  register(...masterReports);
  register(...engagementReports);
  register(...warehouseReports);
}

/**
 * Legacy wire ids from the five hardcoded reports that predate the registry.
 *
 * `GET /reports/download` still accepts them so existing web and mobile builds,
 * saved links and the download audit trail keep working. New clients use the
 * catalogue ids.
 */
export const LEGACY_REPORT_IDS: Record<string, string> = {
  visit_summary: "visit_register",
  dcr_report: "dcr_statement",
  expense_report: "expense_statement",
  doctor_coverage: "coverage_analysis",
  // `rep_performance` needs no alias: the scorecard kept that id deliberately,
  // so existing links and the download audit trail resolve without a hop.
};
