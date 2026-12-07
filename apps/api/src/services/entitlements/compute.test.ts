import { describe, expect, it } from "vitest";
import { FEATURES, FEATURE_KEYS, MODULE_FEATURES, PLANS, featureKeysForPlan } from "./catalogue.js";
import {
  computeBlockedModules,
  computeEffectiveFeatures,
  dependencyProblems,
  dependentsOf,
  describeFeatures,
  overrideFor,
  effectiveStatus,
} from "./compute.js";

const now = new Date("2026-12-01T00:00:00Z");
const past = new Date("2026-11-01T00:00:00Z");
const future = new Date("2027-01-01T00:00:00Z");
const plan = (key: string) => featureKeysForPlan(PLANS.find((p) => p.key === key)!);

describe("catalogue", () => {
  it("has unique feature keys and valid dependencies", () => {
    expect(new Set(FEATURE_KEYS).size).toBe(FEATURE_KEYS.length);
    for (const f of FEATURES) for (const d of f.dependsOn) expect(FEATURE_KEYS).toContain(d);
  });

  it("makes every default plan internally consistent", () => {
    for (const p of PLANS) expect(dependencyProblems(new Set(featureKeysForPlan(p)))).toEqual([]);
  });

  it("makes plans cumulative", () => {
    const sizes = PLANS.map((p) => featureKeysForPlan(p).length);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
    for (let i = 1; i < PLANS.length; i++) {
      const prev = new Set(featureKeysForPlan(PLANS[i - 1]!));
      const cur = new Set(featureKeysForPlan(PLANS[i]!));
      for (const k of prev) expect(cur.has(k)).toBe(true);
    }
  });

  it("puts only HRMS self-service on mobile", () => {
    // The phone has the person's own leave, attendance, overtime and payslips.
    const onPhone = FEATURES.filter((x) => x.product === "hrms" && x.mobile).map((f) => f.key).sort();
    expect(onPhone).toEqual(["hrms.attendance.advanced", "hrms.attendance.basic", "hrms.leave", "hrms.payroll"]);
  });
});

describe("computeEffectiveFeatures", () => {
  it("treats a tenant without a plan as unrestricted", () => {
    const f = computeEffectiveFeatures({ planFeatureKeys: null, overrides: [], now });
    expect([...f].sort()).toEqual([...FEATURE_KEYS].sort());
    expect(computeBlockedModules(f).size).toBe(0);
  });

  it("follows the plan when there are no overrides", () => {
    const f = computeEffectiveFeatures({ planFeatureKeys: plan("core"), overrides: [], now });
    expect(f.has("sfa.visits")).toBe(true);
    expect(f.has("sfa.orders")).toBe(false);
    expect(f.has("hrms.leave")).toBe(false);
  });

  it("adds a feature with an 'on' override and removes one with 'off'", () => {
    const f = computeEffectiveFeatures({
      planFeatureKeys: plan("pro"),
      overrides: [
        { featureKey: "hrms.leave", state: "on", expiresAt: null },
        { featureKey: "sfa.orders", state: "off", expiresAt: null },
      ],
      now,
    });
    expect(f.has("hrms.leave")).toBe(true);
    expect(f.has("sfa.orders")).toBe(false);
  });

  it("ignores expired overrides and honours ones that have not expired", () => {
    const f = computeEffectiveFeatures({
      planFeatureKeys: plan("core"),
      overrides: [
        { featureKey: "sfa.rcpa", state: "on", expiresAt: past },
        { featureKey: "sfa.detailing", state: "on", expiresAt: future },
      ],
      now,
    });
    expect(f.has("sfa.rcpa")).toBe(false);
    expect(f.has("sfa.detailing")).toBe(true);
  });

  it("applies an 'off' override even to a tenant without a plan", () => {
    const f = computeEffectiveFeatures({
      planFeatureKeys: null,
      overrides: [{ featureKey: "sfa.orders", state: "off", expiresAt: null }],
      now,
    });
    expect(f.has("sfa.orders")).toBe(false);
    expect(f.has("sfa.visits")).toBe(true);
  });

  it("drops keys that are no longer in the catalogue", () => {
    const f = computeEffectiveFeatures({ planFeatureKeys: ["sfa.visits", "gone.feature"], overrides: [], now });
    expect(f.has("gone.feature")).toBe(false);
  });
});

describe("computeBlockedModules", () => {
  it("blocks Pro modules for a Core plan and leaves Core modules open", () => {
    const blocked = computeBlockedModules(computeEffectiveFeatures({ planFeatureKeys: plan("core"), overrides: [], now }));
    for (const m of ["orders", "secondary_orders", "rcpa", "inventory", "detailing", "analytics", "targets", "compliance"]) {
      expect(blocked.has(m), m).toBe(true);
    }
    for (const m of ["doctors", "visits", "dcr", "tour_plan", "live", "expenses", "reports", "users"]) {
      expect(blocked.has(m), m).toBe(false);
    }
  });

  it("never gates modules that no feature claims", () => {
    const blocked = computeBlockedModules(new Set());
    for (const m of ["dashboard", "guide", "rbac", "integrations"]) {
      expect(MODULE_FEATURES[m]).toBeUndefined();
      expect(blocked.has(m)).toBe(false);
    }
  });

  it("keeps a module open when any one of its features is on", () => {
    // `products` is claimed by both sfa.orders and sfa.inventory.
    const onlyInventory = computeBlockedModules(new Set(["sfa.inventory"]));
    expect(onlyInventory.has("products")).toBe(false);
    const neither = computeBlockedModules(new Set());
    expect(neither.has("products")).toBe(true);
  });

  it("opens every gated module on Enterprise, except add-ons the platform switches on per company", () => {
    const blocked = computeBlockedModules(computeEffectiveFeatures({ planFeatureKeys: plan("enterprise"), overrides: [], now }));
    expect([...blocked]).toEqual(["hrms_bridge"]);
  });
});

describe("effectiveStatus", () => {
  it("keeps suspended and expired as they are", () => {
    expect(effectiveStatus("suspended", future, now)).toBe("suspended");
    expect(effectiveStatus("expired", future, now)).toBe("expired");
  });
  it("turns a lapsed validity date into expired", () => {
    expect(effectiveStatus("active", past, now)).toBe("expired");
    expect(effectiveStatus("trial", past, now)).toBe("expired");
  });
  it("leaves a tenant with no end date or a future date alone", () => {
    expect(effectiveStatus("active", null, now)).toBe("active");
    expect(effectiveStatus("trial", future, now)).toBe("trial");
  });
});

describe("dependencies", () => {
  it("reports a feature whose dependency is missing", () => {
    expect(dependencyProblems(new Set(["hrms.payroll"]))).toContain("Payroll and CTC needs Employee profiles and directory");
  });
  it("lists dependents that would break when a feature is switched off", () => {
    const on = new Set(plan("enterprise"));
    expect(dependentsOf("hrms.payroll", on)).toContain("hrms.payroll.statutory");
    expect(dependentsOf("sfa.clients", on)).toEqual(expect.arrayContaining(["sfa.tourplan", "sfa.visits"]));
  });
});

describe("describeFeatures", () => {
  const rows = (planKey: string | null, overrides: any[] = []) =>
    describeFeatures({ planFeatureKeys: planKey ? plan(planKey) : null, overrides, now });
  const badge = (list: ReturnType<typeof rows>, key: string) => list.find((f) => f.key === key)!;

  it("badges plan features as in_plan and others as not_in_plan", () => {
    const list = rows("core");
    expect(badge(list, "sfa.visits")).toMatchObject({ badge: "in_plan", effective: true, inPlan: true });
    expect(badge(list, "sfa.orders")).toMatchObject({ badge: "not_in_plan", effective: false, inPlan: false });
  });

  it("badges an added feature, and a trial when it has an expiry", () => {
    const list = rows("core", [
      { featureKey: "sfa.rcpa", state: "on", expiresAt: null, reason: "Promised in contract" },
      { featureKey: "sfa.detailing", state: "on", expiresAt: future },
    ]);
    expect(badge(list, "sfa.rcpa")).toMatchObject({ badge: "added", effective: true });
    expect(badge(list, "sfa.rcpa").override?.reason).toBe("Promised in contract");
    expect(badge(list, "sfa.detailing")).toMatchObject({ badge: "trial", effective: true });
  });

  it("badges a removed feature", () => {
    const list = rows("pro", [{ featureKey: "sfa.orders", state: "off", expiresAt: null }]);
    expect(badge(list, "sfa.orders")).toMatchObject({ badge: "removed", effective: false, inPlan: true });
  });

  it("ignores expired overrides", () => {
    const list = rows("core", [{ featureKey: "sfa.rcpa", state: "on", expiresAt: past }]);
    expect(badge(list, "sfa.rcpa")).toMatchObject({ badge: "not_in_plan", effective: false, override: null });
  });

  it("treats every feature as in plan for a tenant without a plan", () => {
    expect(rows(null).every((f) => f.inPlan && f.effective)).toBe(true);
  });

  it("marks a feature wired when it opens a module, and every feature on sale does", () => {
    expect(badge(rows("enterprise"), "hrms.compliance").wired).toBe(true);
    expect(rows("enterprise").filter((f) => !f.wired).map((f) => f.key)).toEqual([]);
  });
});

describe("overrideFor", () => {
  it("returns no override when wanted matches the plan", () => {
    expect(overrideFor(true, true)).toBeNull();
    expect(overrideFor(false, false)).toBeNull();
  });
  it("returns on or off when it differs", () => {
    expect(overrideFor(false, true)).toBe("on");
    expect(overrideFor(true, false)).toBe("off");
  });
});

// An external HRMS connection can hand a company's sign-in to another system,
// so it is in no plan: Neusaat switches it on for one company at a time.
describe("external HRMS connection (add-on)", () => {
  it("is in no plan, so even Enterprise keeps the module blocked", () => {
    for (const p of PLANS) expect(featureKeysForPlan(p)).not.toContain("integration.external_hrms");
    const enterprise = computeEffectiveFeatures({ planFeatureKeys: plan("enterprise"), overrides: [], now });
    expect(computeBlockedModules(enterprise).has("hrms_bridge")).toBe(true);
  });

  it("opens for one company when the platform adds it", () => {
    const withAddOn = computeEffectiveFeatures({ planFeatureKeys: plan("core"), overrides: [{ featureKey: "integration.external_hrms", state: "on", expiresAt: null }], now });
    expect(computeBlockedModules(withAddOn).has("hrms_bridge")).toBe(false);
    expect(MODULE_FEATURES.hrms_bridge).toEqual(["integration.external_hrms"]);
  });
});
