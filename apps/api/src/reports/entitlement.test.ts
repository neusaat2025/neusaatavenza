import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../services/inventory-custody.service.js", () => ({ isCustodian: vi.fn(), custodianIds: vi.fn() }));

const { registerAllReports } = await import("./definitions/index.js");
const { allReports } = await import("./registry.js");
const { REPORT_MODULES, reportInPlan } = await import("./entitlement.js");
const { MODULE_IDS } = await import("../routes/rbac.js");
const { PLANS, featureKeysForPlan } = await import("../services/entitlements/catalogue.js");
const { computeBlockedModules, computeEffectiveFeatures } = await import("../services/entitlements/compute.js");

registerAllReports();
const ids = allReports().map((r) => r.id);
const blockedFor = (key: string) =>
  computeBlockedModules(
    computeEffectiveFeatures({ planFeatureKeys: featureKeysForPlan(PLANS.find((p) => p.key === key)!), overrides: [], now: new Date() }),
  );

describe("report entitlement map", () => {
  it("covers exactly the registered reports", () => {
    expect(ids.length).toBeGreaterThan(50);
    expect(Object.keys(REPORT_MODULES).sort()).toEqual([...ids].sort());
  });

  it("only names real modules", () => {
    for (const [id, module] of Object.entries(REPORT_MODULES)) if (module) expect(MODULE_IDS, id).toContain(module);
  });
});

describe("reportInPlan", () => {
  it("keeps sales, sample, RCPA, integrity and warehouse data out of Core", () => {
    const core = blockedFor("core");
    for (const id of ["primary_sales_register", "secondary_sales_register", "gst_summary", "sample_issue_register", "batch_expiry", "rcpa_report", "prescription_intent", "detailing_sessions", "strike_lock_register", "product_price_list", "warehouse_stock_availability", "tour_plan_sample_requirement"]) {
      expect(reportInPlan(id, core), id).toBe(false);
    }
  });

  it("keeps the field basics, call targets and audit trail in Core", () => {
    const core = blockedFor("core");
    for (const id of ["visit_register", "dcr_statement", "coverage_analysis", "expense_statement", "monthly_tour_plan", "tp_vs_dcr", "doctor_master", "user_hierarchy", "target_vs_achievement", "distance_travelled", "audit_trail"]) {
      expect(reportInPlan(id, core), id).toBe(true);
    }
  });

  it.each(["pro", "workforce", "enterprise"])("gives %s every report", (key) => {
    expect(ids.filter((id) => !reportInPlan(id, blockedFor(key)))).toEqual([]);
  });

  it("allows everything without a plan, and refuses an unlisted report under one", () => {
    expect(ids.every((id) => reportInPlan(id, new Set()))).toBe(true);
    expect(reportInPlan("brand_new_report", blockedFor("core"))).toBe(false);
  });
});
