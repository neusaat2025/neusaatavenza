/**
 * Keeps plan gating honest as the product grows.
 *
 * The catalogue decides what each plan includes, but gating only works if every
 * module, every route prefix and every screen in the web and mobile apps is
 * accounted for. These tests fail when someone adds one of those without
 * deciding which feature (if any) it belongs to.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../db.js", () => ({ prisma: {} }));
vi.mock("../inventory-custody.service.js", () => ({ isCustodian: vi.fn(), custodianIds: vi.fn() }));
vi.mock("../../queues.js", () => ({ notificationsQueue: {}, enqueueAudit: vi.fn(), redis: {}, redisConnection: {} }));

const { MODULE_IDS } = await import("../../routes/rbac.js");
const { endpointModules } = await import("../../routes/mobile.js");
const { ENTITLEMENT_EXTRA_MODULES, NEVER_PLAN_GATED, UNGATED_PREFIXES } = await import("../../middleware/entitlement.middleware.js");
const { FEATURES, MODULE_FEATURES, PLANS, featureKeysForPlan } = await import("./catalogue.js");
const { computeBlockedModules, computeEffectiveFeatures } = await import("./compute.js");

const here = dirname(fileURLToPath(import.meta.url));
const apiSrc = join(here, "..", "..");
const appsDir = join(apiSrc, "..", "..");
const read = (...parts: string[]) => readFileSync(join(...parts), "utf8");

/** Modules that no feature unlocks: present in every plan on purpose. */
const ALWAYS_ON_MODULES = [
  "dashboard", // every user lands here; widgets only show what the plan allows
  "guide", // product walkthrough
  "rbac", // access control: needed to manage whatever the plan includes
  "integrations", // settings; individual integrations are gated by their own routes
  "warehouse_reports", // claimed by sfa.inventory below, listed here only if that ever changes
].filter((m) => !MODULE_FEATURES[m]);

/** Ids the web and mobile apps derive on the client rather than receive from the API. */
const CLIENT_ONLY_MODULES = ["client_approvals"];

describe("catalogue and modules", () => {
  it("only references modules that exist", () => {
    const unknown = Object.keys(MODULE_FEATURES).filter((m) => !MODULE_IDS.includes(m));
    expect(unknown).toEqual([]);
  });

  it("leaves a module ungated only on purpose", () => {
    const ungated = MODULE_IDS.filter((m) => !MODULE_FEATURES[m]).sort();
    expect(ungated).toEqual([...new Set(ALWAYS_ON_MODULES)].sort());
  });

  it("gives every feature that claims modules a real web or mobile home", () => {
    for (const f of FEATURES) expect(f.modules.every((m) => MODULE_IDS.includes(m)), f.key).toBe(true);
  });
});

describe("route prefixes", () => {
  const indexSource = read(apiSrc, "index.ts");
  const prefixes = [...indexSource.matchAll(/api\.register\(\w+,\s*\{\s*prefix:\s*"\/([a-z-]+)"/g)].map((m) => m[1]!);

  it("finds the registered prefixes", () => {
    expect(prefixes.length).toBeGreaterThan(50);
    expect(prefixes).toContain("orders");
  });

  it("classifies every registered prefix as gated or deliberately ungated", () => {
    const unclassified = [...new Set(prefixes)].filter(
      (p) => !(p in endpointModules) && !(p in ENTITLEMENT_EXTRA_MODULES) && !UNGATED_PREFIXES.includes(p),
    );
    expect(unclassified).toEqual([]);
  });

  it("maps every gated prefix to a real module", () => {
    for (const [prefix, module] of [...Object.entries(endpointModules), ...Object.entries(ENTITLEMENT_EXTRA_MODULES)]) {
      expect(MODULE_IDS, `${prefix} -> ${module}`).toContain(module);
    }
  });

  it("keeps only the account-lock appeal route outside the plan on purpose", () => {
    expect([...NEVER_PLAN_GATED]).toEqual(["account-integrity"]);
  });

  it("does not list a prefix as ungated if it is also gated", () => {
    for (const p of UNGATED_PREFIXES) {
      expect(p in endpointModules || p in ENTITLEMENT_EXTRA_MODULES, p).toBe(false);
    }
  });
});

describe("web and mobile screens", () => {
  it("web navigation only uses known modules", () => {
    const nav = read(appsDir, "web", "lib", "nav.ts");
    const used = new Set([...nav.matchAll(/module: "([a-z_]+)"/g)].map((m) => m[1]!));
    expect(used.size).toBeGreaterThan(20);
    const unknown = [...used].filter((m) => !MODULE_IDS.includes(m) && !CLIENT_ONLY_MODULES.includes(m));
    expect(unknown).toEqual([]);
  });

  it("the mobile module list only uses known modules", () => {
    const dart = read(appsDir, "mobile", "lib", "core", "navigation", "app_module.dart");
    const used = new Set([...dart.matchAll(/\bid:\s*'([a-z_]+)'/g)].map((m) => m[1]!));
    expect(used.size).toBeGreaterThan(20);
    const unknown = [...used].filter((m) => !MODULE_IDS.includes(m) && !CLIENT_ONLY_MODULES.includes(m));
    expect(unknown).toEqual([]);
  });
});

/**
 * The product definition from the price sheet, written out as data. If a plan
 * changes on purpose, change this table in the same commit.
 */
describe("what each plan unlocks", () => {
  const blockedFor = (planKey: string) =>
    computeBlockedModules(
      computeEffectiveFeatures({ planFeatureKeys: featureKeysForPlan(PLANS.find((p) => p.key === planKey)!), overrides: [], now: new Date() }),
    );

  const CORE_OPEN = [
    "users", "team", "territories", "org", "doctors", "chemists", "stockists", "farms",
    "tour_plan", "daily_plan", "routes", "coverage", "visits", "dcr", "my_day", "live",
    "expenses", "travel_claim_approvals", "reports", "dashboard", "guide", "rbac", "integrations",
  ];
  const PRO_ONLY = [
    "rcpa", "detailing", "events", "samples", "sample_operations", "stock_requests",
    "orders", "secondary_orders", "schemes", "order_fulfilment", "products",
    "inventory", "batches", "warehouse", "warehouse_reports", "targets", "leaderboard",
    "analytics", "insights", "ai_agent", "compliance", "elearning",
  ];
  const WORKFORCE_ONLY = ["hr_employees", "hr_setup", "hr_self", "hr_leave", "hr_my_leave", "hr_attendance", "hr_my_attendance", "hr_roles", "hr_reports"];
  const ENTERPRISE_ONLY = ["payroll_status", "travel_attendance", "hr_shifts", "hr_my_overtime", "hr_biometric", "hr_field_attendance", "hr_ctc_components", "hr_compensation", "hr_payroll", "hr_my_payslips", "hr_wage_register", "hr_tax", "hr_my_tax", "hr_appraisals", "hr_my_appraisal", "hr_recruitment", "hr_offers", "hr_onboarding", "hr_offboarding", "hr_licences", "hr_statutory"];
  // In no plan: the platform switches these on for one company at a time.
  const ADD_ON_ONLY = ["hrms_bridge"];

  it("Core opens the field basics and blocks everything sold higher up", () => {
    const blocked = blockedFor("core");
    for (const m of CORE_OPEN) expect(blocked.has(m), `${m} should be open in Core`).toBe(false);
    for (const m of [...PRO_ONLY, ...WORKFORCE_ONLY, ...ENTERPRISE_ONLY]) expect(blocked.has(m), `${m} should be blocked in Core`).toBe(true);
  });

  it("Pro adds sales, stock and analytics but not payroll links", () => {
    const blocked = blockedFor("pro");
    for (const m of [...CORE_OPEN, ...PRO_ONLY]) expect(blocked.has(m), `${m} should be open in Pro`).toBe(false);
    for (const m of [...WORKFORCE_ONLY, ...ENTERPRISE_ONLY]) expect(blocked.has(m), `${m} should be blocked in Pro`).toBe(true);
  });

  it("Workforce adds employee records and self-service; more HRMS arrives as it is ported", () => {
    const blocked = blockedFor("workforce");
    for (const m of [...CORE_OPEN, ...PRO_ONLY, ...WORKFORCE_ONLY]) expect(blocked.has(m), m).toBe(false);
    for (const m of ENTERPRISE_ONLY) expect(blocked.has(m), m).toBe(true);
  });

  it("Enterprise opens every module except the add-ons switched on per company", () => {
    expect([...blockedFor("enterprise")]).toEqual(ADD_ON_ONLY);
  });

  it("every module is open in at least one plan and the table above covers all gated modules", () => {
    const gated = Object.keys(MODULE_FEATURES).sort();
    expect([...PRO_ONLY, ...WORKFORCE_ONLY, ...ENTERPRISE_ONLY, ...ADD_ON_ONLY, ...CORE_OPEN.filter((m) => gated.includes(m))].sort()).toEqual(gated);
  });
});
