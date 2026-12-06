/**
 * Pure entitlement logic: no database, no clock except the `now` argument.
 * Everything that decides "is this feature on for this tenant" lives here so it
 * can be tested exhaustively and reused by the service, the platform console and
 * workers.
 */
import { FEATURES, FEATURE_KEYS, MODULE_FEATURES } from "./catalogue.js";
import { DEFAULT_ZONE, hasLapsed } from "../platform/renewal.js";

export type OverrideState = "on" | "off";

export interface FeatureOverride {
  featureKey: string;
  state: OverrideState;
  expiresAt: Date | null;
}

export type EffectiveStatus = "trial" | "active" | "suspended" | "expired";

export interface ComputeInput {
  /** Feature keys in the tenant's plan, or null when the tenant has no plan (unrestricted). */
  planFeatureKeys: string[] | null;
  overrides: FeatureOverride[];
  now: Date;
}

/** Overrides that have not expired. */
export function activeOverrides(overrides: FeatureOverride[], now: Date): FeatureOverride[] {
  return overrides.filter((o) => !o.expiresAt || o.expiresAt.getTime() > now.getTime());
}

/**
 * Effective features = plan features, plus active "on" overrides, minus active
 * "off" overrides. A tenant with no plan is unrestricted (every feature), so
 * tenants that existed before plans keep working untouched; an "off" override
 * still applies to them.
 */
export function computeEffectiveFeatures(input: ComputeInput): Set<string> {
  const base = new Set<string>(input.planFeatureKeys ?? FEATURE_KEYS);
  for (const o of activeOverrides(input.overrides, input.now)) {
    if (o.state === "on") base.add(o.featureKey);
    else base.delete(o.featureKey);
  }
  // Unknown keys (a feature removed from the catalogue) are dropped.
  for (const key of [...base]) if (!FEATURE_KEYS.includes(key)) base.delete(key);
  return base;
}

/** Modules that are governed by the catalogue and have no enabled feature. */
export function computeBlockedModules(features: Set<string>): Set<string> {
  const blocked = new Set<string>();
  for (const [module, keys] of Object.entries(MODULE_FEATURES)) {
    if (!keys.some((k) => features.has(k))) blocked.add(module);
  }
  return blocked;
}

/**
 * Effective status, treating a lapsed validity date as expired. The validity
 * date is the last paid day, which counts in full in the company's time zone
 * (see services/platform/renewal.ts).
 */
export function effectiveStatus(
  status: "trial" | "active" | "suspended" | "expired",
  validUntil: Date | null,
  now: Date,
  zone: string = DEFAULT_ZONE,
): EffectiveStatus {
  if (status === "suspended" || status === "expired") return status;
  if (hasLapsed(validUntil, now, zone)) return "expired";
  return status;
}

/**
 * Dependency check used when the super admin saves a plan or an override.
 * Returns human readable problems; an empty list means the set is consistent.
 */
export function dependencyProblems(features: Set<string>): string[] {
  const problems: string[] = [];
  for (const f of FEATURES) {
    if (!features.has(f.key)) continue;
    for (const dep of f.dependsOn) {
      if (!features.has(dep)) {
        const depName = FEATURES.find((x) => x.key === dep)?.name ?? dep;
        problems.push(`${f.name} needs ${depName}`);
      }
    }
  }
  return problems;
}

/** Features that would be left without a dependency if `key` were switched off. */
export function dependentsOf(key: string, features: Set<string>): string[] {
  return FEATURES.filter((f) => features.has(f.key) && f.dependsOn.includes(key)).map((f) => f.key);
}

export type FeatureBadge = "in_plan" | "added" | "trial" | "removed" | "not_in_plan";

export interface FeatureOverrideRow extends FeatureOverride {
  reason?: string | null;
}

export interface DescribedFeature {
  key: string;
  name: string;
  product: "sfa" | "hrms";
  group: string;
  description: string;
  modules: string[];
  dependsOn: string[];
  mobile: boolean;
  /** Module wiring exists in code; false = catalogued but not built yet. */
  wired: boolean;
  inPlan: boolean;
  effective: boolean;
  badge: FeatureBadge;
  override: { state: OverrideState; reason: string | null; expiresAt: Date | null } | null;
}

/**
 * One row per catalogue feature for the tenant "Features" tab, with the status
 * badge the platform console shows:
 *  - in_plan      follows the plan and is on
 *  - not_in_plan  not in the plan and not added
 *  - added        on by override although the plan lacks it
 *  - trial        like added, with an expiry date
 *  - removed      off by override although the plan includes it
 * Expired overrides are ignored, so they never show as added or removed.
 */
export function describeFeatures(input: {
  planFeatureKeys: string[] | null;
  overrides: FeatureOverrideRow[];
  now: Date;
}): DescribedFeature[] {
  const active = new Map(activeOverrides(input.overrides, input.now).map((o) => [o.featureKey, o]));
  const planSet = new Set(input.planFeatureKeys ?? FEATURE_KEYS);
  const effective = computeEffectiveFeatures(input);
  return FEATURES.map((f) => {
    const inPlan = planSet.has(f.key);
    const o = active.get(f.key) ?? null;
    let badge: FeatureBadge;
    if (o && o.state === "on" && !inPlan) badge = o.expiresAt ? "trial" : "added";
    else if (o && o.state === "off" && inPlan) badge = "removed";
    else badge = inPlan ? "in_plan" : "not_in_plan";
    return {
      key: f.key,
      name: f.name,
      product: f.product,
      group: f.group,
      description: f.description,
      modules: f.modules,
      dependsOn: f.dependsOn,
      mobile: f.mobile,
      wired: f.modules.length > 0,
      inPlan,
      effective: effective.has(f.key),
      badge,
      override: o ? { state: o.state, reason: (o as FeatureOverrideRow).reason ?? null, expiresAt: o.expiresAt } : null,
    };
  });
}

/**
 * The override (if any) that makes a tenant with the given plan end up with
 * `wanted` for one feature. Returns null when no override is needed, which keeps
 * the table free of redundant rows.
 */
export function overrideFor(inPlan: boolean, wanted: boolean): OverrideState | null {
  if (wanted === inPlan) return null;
  return wanted ? "on" : "off";
}
