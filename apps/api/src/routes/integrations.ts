/**
 * /api/v1/integrations/hrms
 *
 * Admin-only routes to configure, test, and sync the tenant's HRMS integration.
 *
 * Endpoints:
 *  GET    /hrms          — fetch current config (apiKey masked)
 *  PUT    /hrms          — upsert config
 *  POST   /hrms/test     — test connectivity to the HRMS API
 *  POST   /hrms/sync     — pull employee list and upsert Users
 *  DELETE /hrms          — disable + delete config
 */

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { invalidateCustodyCache } from "../services/inventory-custody.service.js";
import {
  deriveRoles,
  inScopeEmployees,
  isHrmsActive,
  normalizeExceptionRole,
  resolveManagerLinks,
  rosterShrankTooMuch,
  type HrmsOrgEmployee,
  type LocalRole,
  type OnboardConfig,
  type OrgNote,
} from "../services/hrms-org.js";
import { externalHrmsAllowed, hrmsFetch } from "../services/hrms-bridge.js";
import { UnsafeUrlError, assertPublicUrl } from "../lib/public-url.js";
import {
  applyHeadquarterPeople,
  emptyHeadquarterSyncCounts,
  fetchHrmsHeadquarters,
  retireOtherHrmsSources,
  syncHeadquarterCatalogue,
} from "../services/hrms-headquarters.js";

export function isHrmsTableMissingError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError
    && err.code === "P2021"
    && String(err.message).includes("HrmsIntegration")
  );
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const VALID_INTERVALS = [0, 1, 6, 12, 24, 168] as const;

/**
 * Normalise harmless URL differences while preserving a real host or base-path
 * change. A real change represents a new employee roster and must not inherit
 * the previous source's roster-size safety baseline.
 */
export function normalizeHrmsSource(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.hash = "";
  url.search = "";
  url.hostname = url.hostname.toLowerCase();
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.toString().replace(/\/$/, "");
}

const HrmsConfigBody = z.object({
  providerName: z.string().min(1).max(80).default("Custom"),
  baseUrl: z
    .string()
    .url()
    .refine((u) => u.startsWith("https://") || u.startsWith("http://"), {
      message: "Must be a valid URL",
    }),
  apiKey: z.string().min(4).max(512),
  fieldMappings: z
    .object({
      id: z.string().default("id"),
      name: z.string().default("name"),
      email: z.string().default("email"),
      phone: z.string().default("phone"),
      designation: z.string().default("designation"),
      status: z.string().default("status"),
      role: z.string().default("role"),
      roles: z.string().default("roles"),
      privileges: z.string().default("privileges"),
      activeValue: z.string().default("active"),
    })
    .default({}),
  /**
   * Which HRMS departments and divisions are onboarded into this app.
   *
   * Ids, never names: both are free text typed by hand in HRMS, so matching on
   * them would mean a rename there silently changing who has access here. Empty
   * onboards nobody, which is the safe direction for this to fail.
   */
  onboardDepartmentIds: z.array(z.string()).max(200).default([]),
  onboardDivisionIds: z.array(z.string()).max(200).default([]),
  /**
   * Departments whose members run inventory and samples.
   *
   * A different question from the two above, which decide who exists at all:
   * this decides who holds custody of stock. Members gain full access to the
   * inventory, sample, batch and product modules and join the pool that fulfils
   * an approved stock request. Empty means nobody, and nothing changes.
   */
  custodyDepartmentIds: z.array(z.string()).max(200).default([]),
  /**
   * Email -> role, for the few people whose authority does not follow from the
   * org chart: the MD, admins, finance. Everyone else has their role derived --
   * reports means manager, no reports means MR.
   *
   * `super_admin` is refused during the sync itself: a screen that chooses which
   * departments to onboard must not also be able to mint a platform superuser.
   */
  roleExceptions: z.record(z.string(), z.string()).default({}),
  isEnabled: z.boolean().default(false),
  /** 0 = manual only; 1/6/12/24/168 = auto-sync every N hours. */
  syncIntervalHours: z.number().refine((v) => (VALID_INTERVALS as readonly number[]).includes(v), {
    message: "Must be one of: 0, 1, 6, 12, 24, 168",
  }).default(0),
});

// Subset the HRMS employee shape we expect from the remote API.
interface HrmsEmployee {
  [key: string]: unknown;
}

interface HrmsPrivilege {
  module?: string;
  access?: string;
}

// `LocalRole` now lives in services/hrms-org.ts, alongside the rules that
// decide which role somebody holds.

function normalizeRole(input: string | null | undefined): LocalRole | null {
  if (!input) return null;
  const v = input.trim().toLowerCase();
  if (["super_admin", "superadmin", "super-admin", "owner", "root"].includes(v)) return "super_admin";
  if (["admin", "administrator", "tenant_admin", "tenant-admin"].includes(v)) return "admin";
  if (["manager", "line_manager", "line-manager", "regional_manager", "area_manager", "hr"].includes(v)) return "manager";
  if (["mr", "rep", "medical_representative", "medical-representative", "sales_rep", "employee"].includes(v)) return "mr";
  return null;
}

function inferRoleFromPrivileges(privileges: HrmsPrivilege[]): LocalRole | null {
  const normalized = privileges.map((p) => ({
    module: String(p.module ?? "").trim().toLowerCase(),
    access: String(p.access ?? "").trim().toLowerCase(),
  }));

  const has = (modules: string[], accesses: string[]) =>
    normalized.some((p) => modules.includes(p.module) && accesses.includes(p.access));

  if (has(["roles", "settings", "employees"], ["full"])) return "admin";
  if (has(["approvals", "dashboard", "attendance", "leaves"], ["full", "edit"])) return "manager";
  return null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

function asPrivilegeArray(value: unknown): HrmsPrivilege[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is HrmsPrivilege =>
      typeof v === "object" && v !== null && ("module" in v || "access" in v),
  );
}

function resolveUserRole(
  emp: HrmsEmployee,
  mappings: Record<string, string>,
  existingRole?: LocalRole,
): LocalRole {
  const roleField = mappings.role ?? "role";
  const rolesField = mappings.roles ?? "roles";
  const privilegesField = mappings.privileges ?? "privileges";

  const directRole = normalizeRole(typeof emp[roleField] === "string" ? String(emp[roleField]) : null);
  if (directRole) return directRole;

  const roles = asStringArray(emp[rolesField]);
  for (const r of roles) {
    const mapped = normalizeRole(r);
    if (mapped) return mapped;
  }

  const privilegeRole = inferRoleFromPrivileges(asPrivilegeArray(emp[privilegesField]));
  if (privilegeRole) return privilegeRole;

  return existingRole ?? "mr";
}

// ---------------------------------------------------------------------------
// Helper: fetch employees list from HRMS
// ---------------------------------------------------------------------------
async function fetchHrmsEmployees(
  baseUrl: string,
  apiKey: string,
  fieldMappings: Record<string, string>,
  includeInactive = false,
): Promise<{ employees: HrmsEmployee[]; error?: string }> {
  const employeesPath = "/api/employees";
  // Leavers are opt-in at the far end. A directory sync needs them as explicit
  // rows -- a consumer only ever shown active employees cannot tell somebody
  // leaving from a response that came back short. The org chart, which reads the
  // same feed through the passthrough below, does not ask for them.
  const url =
    baseUrl.replace(/\/$/, "") + employeesPath + (includeInactive ? "?includeInactive=true" : "");

  try {
    const res = await hrmsFetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { employees: [], error: `HRMS returned HTTP ${res.status}: ${text.slice(0, 200)}` };
    }

    const json = (await res.json()) as unknown;

    // Accept both { employees: [...] } and a raw array
    const list: HrmsEmployee[] = Array.isArray(json)
      ? (json as HrmsEmployee[])
      : Array.isArray((json as { employees?: unknown }).employees)
        ? ((json as { employees: HrmsEmployee[] }).employees)
        : [];

    return { employees: list };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { employees: [], error: `Fetch failed: ${message}` };
  }
}

// ---------------------------------------------------------------------------
// The org structure an administrator chooses from
// ---------------------------------------------------------------------------

/** One selectable department or division, as the picker needs it. */
export interface HrmsOrgOption {
  id: string;
  name: string;
  code: string | null;
  employeeCount: number | null;
}

/**
 * Fetch a list of departments or divisions from HRMS.
 *
 * The picker exists because matching on names cannot work: department and
 * division names in HRMS are free text typed by hand, so a rename there would
 * silently change who has access here. An administrator picks from the real
 * list and we store the ids.
 *
 * Returns an empty list rather than throwing. A picker that cannot load should
 * say so and leave the existing selection alone, not lose it.
 */
export async function fetchHrmsOrgOptions(
  baseUrl: string,
  apiKey: string,
  kind: "departments" | "divisions",
): Promise<{ options: HrmsOrgOption[]; error?: string }> {
  try {
    const res = await hrmsFetch(baseUrl.replace(/\/$/, "") + `/api/${kind}`, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { options: [], error: `HRMS returned HTTP ${res.status}: ${text.slice(0, 200)}` };
    }
    const json = (await res.json()) as unknown;
    // Both endpoints return a bare array; tolerate a wrapper in case that
    // changes, rather than silently showing an empty picker.
    const list = Array.isArray(json)
      ? json
      : Array.isArray((json as { items?: unknown }).items)
        ? (json as { items: unknown[] }).items
        : [];

    const options = list
      .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
      // Inactive departments are dropped: onboarding into one is a mistake
      // nobody would make on purpose, and it keeps the list short.
      .filter((r) => r.is_active !== false)
      .map((r) => ({
        id: String(r.id ?? ""),
        name: String(r.name ?? "").trim() || "(unnamed)",
        code: r.code == null ? null : String(r.code),
        employeeCount:
          r.employee_count == null || Number.isNaN(Number(r.employee_count))
            ? null
            : Number(r.employee_count),
      }))
      .filter((o) => o.id);

    return { options };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { options: [], error: `Fetch failed: ${message}` };
  }
}

// ---------------------------------------------------------------------------
// Withdrawing somebody's access at the far end
// ---------------------------------------------------------------------------

/**
 * Ask HRMS to make an employee inactive.
 *
 * The only write this integration performs, and deliberately the only one it
 * *can* perform: the endpoint at the far end sets `inactive` and nothing else,
 * with the status a literal in its SQL rather than a parameter. There is no
 * matching activate. Restoring access is an HR decision taken in HRMS, which
 * already has its own approval workflow for it, and it reaches this app on the
 * next sync.
 *
 * That asymmetry is the point. This app can withdraw access and can never grant
 * it, so a compromised Neusaat Avenza cannot let anybody in.
 *
 * Returns false rather than throwing. Every caller has already written the local
 * lock, which is the control that matters; a failure here means the two systems
 * disagree until the next sync, not that somebody still has access.
 */
export type HrmsDeactivationResult = {
  ok: boolean;
  status?: string;
  changed?: boolean;
  response?: Record<string, unknown>;
  error?: string;
};

export async function deactivateHrmsEmployeeDetailed(
  tenantId: string,
  hrmsEmployeeId: string,
  context: { reason?: string; approvedBy?: string; sourceCaseId?: string; decidedAt?: string } = {},
): Promise<HrmsDeactivationResult> {
  let cfg: { baseUrl: string; apiKey: string; isEnabled: boolean } | null = null;
  try {
    cfg = await prisma.hrmsIntegration.findUnique({
      where: { tenantId },
      select: { baseUrl: true, apiKey: true, isEnabled: true },
    });
  } catch (err) {
    if (isHrmsTableMissingError(err)) return { ok: false, error: "HRMS integration schema is missing" };
    throw err;
  }
  if (!cfg?.isEnabled) return { ok: false, error: "HRMS integration is disabled" };

  try {
    const url =
      cfg.baseUrl.replace(/\/$/, "") +
      `/api/employees/${encodeURIComponent(hrmsEmployeeId)}/deactivate`;
    const res = await hrmsFetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        reason: context.reason ?? "Access withdrawn in Neusaat Avenza",
        approvedBy: context.approvedBy ?? null,
        source: "avenza_compliance",
        sourceCaseId: context.sourceCaseId ?? null,
        decidedAt: context.decidedAt ?? null,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const payload = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) {
      return { ok: false, error: `HRMS returned HTTP ${res.status}`, response: payload };
    }
    const confirmedStatus = typeof payload.status === "string"
      ? payload.status.trim().toLowerCase()
      : null;
    if (!confirmedStatus || isHrmsActive(confirmedStatus)) {
      return {
        ok: false,
        error: "HRMS did not confirm that the employee is inactive",
        response: payload,
      };
    }
    return {
      ok: true,
      status: confirmedStatus,
      changed: payload.changed === true,
      response: payload,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function deactivateHrmsEmployee(
  tenantId: string,
  hrmsEmployeeId: string,
  context: { reason?: string; approvedBy?: string; sourceCaseId?: string; decidedAt?: string } = {},
): Promise<boolean> {
  return (await deactivateHrmsEmployeeDetailed(tenantId, hrmsEmployeeId, context)).ok;
}

// ---------------------------------------------------------------------------
// Helper: validate credentials against HRMS
// ---------------------------------------------------------------------------
export async function validateHrmsLogin(
  baseUrl: string,
  apiKey: string,
  email: string,
  password: string,
): Promise<{ valid: boolean; hrmsUser?: HrmsEmployee; error?: string }> {
  const url = baseUrl.replace(/\/$/, "") + "/api/auth/validate";
  try {
    const res = await hrmsFetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return { valid: false, error: `HRMS auth returned HTTP ${res.status}` };
    }

    const json = (await res.json()) as { valid?: boolean; user?: HrmsEmployee };
    return { valid: json.valid === true, hrmsUser: json.user };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { valid: false, error: `Fetch failed: ${message}` };
  }
}

/** Credential proof for an inactive employee's case-only session. The HRMS
 * endpoint never issues a session and is available only to the integration key. */
export async function validateHrmsRestrictedLogin(
  baseUrl: string,
  apiKey: string,
  email: string,
  password: string,
): Promise<{ valid: boolean; status?: string; caseId?: string; employeeId?: string; error?: string }> {
  const url = baseUrl.replace(/\/$/, "") + "/api/auth/validate-restricted";
  try {
    const res = await hrmsFetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { valid: false, error: `HRMS restricted auth returned HTTP ${res.status}` };
    const json = await res.json() as { valid?: boolean; status?: string; caseId?: string; employeeId?: string };
    return { valid: json.valid === true, status: json.status, caseId: json.caseId, employeeId: json.employeeId };
  } catch (error) {
    return { valid: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function hrmsIntegrationConfig(tenantId: string) {
  try {
    return await prisma.hrmsIntegration.findUnique({
      where: { tenantId }, select: { baseUrl: true, apiKey: true, isEnabled: true },
    });
  } catch (error) {
    if (isHrmsTableMissingError(error)) return null;
    throw error;
  }
}

export async function submitHrmsRestorationInterest(
  tenantId: string,
  employeeId: string,
  input: { sourceCaseId: string; message: string },
): Promise<HrmsDeactivationResult> {
  const cfg = await hrmsIntegrationConfig(tenantId);
  if (!cfg?.isEnabled) return { ok: false, error: "HRMS integration is disabled" };
  try {
    const res = await hrmsFetch(`${cfg.baseUrl.replace(/\/$/, "")}/api/employees/${encodeURIComponent(employeeId)}/reactivation-interest`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(input), signal: AbortSignal.timeout(10_000),
    });
    const payload = await res.json().catch(() => ({})) as Record<string, unknown>;
    return res.ok ? { ok: true, response: payload } : { ok: false, error: `HRMS returned HTTP ${res.status}`, response: payload };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function fetchHrmsReactivationStatus(tenantId: string, employeeId: string) {
  const cfg = await hrmsIntegrationConfig(tenantId);
  if (!cfg?.isEnabled) return { ok: false, error: "HRMS integration is disabled" } as const;
  try {
    const res = await hrmsFetch(`${cfg.baseUrl.replace(/\/$/, "")}/api/employees/${encodeURIComponent(employeeId)}/reactivation-status`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}`, Accept: "application/json" }, signal: AbortSignal.timeout(10_000),
    });
    const payload = await res.json().catch(() => ({})) as Record<string, unknown>;
    return res.ok ? { ok: true, response: payload } as const : { ok: false, error: `HRMS returned HTTP ${res.status}`, response: payload } as const;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) } as const;
  }
}

// ---------------------------------------------------------------------------
// Shared sync logic (called by both the manual route and the auto-sync cron)
// ---------------------------------------------------------------------------

export interface SyncResult {
  synced: number;
  skipped: number;
  total: number;
  created: number;
  updated: number;
  relinked: number;
  roleChanged: number;
  deactivated: number;
  headquartersCreated: number;
  headquartersUpdated: number;
  headquartersReactivated: number;
  headquartersInactivated: number;
  headquartersSetupRequired: number;
  headquartersReconciliationRequired: number;
  unresolvedHeads: number;
  runId: string | null;
}

/** Roles the sync is allowed to derive. */
const DERIVABLE_ROLES: ReadonlySet<LocalRole> = new Set<LocalRole>(["manager", "mr"]);

/**
 * Mirror the HRMS roster onto this tenant's users, and rebuild the org from it.
 *
 * Three passes, in this order and for a reason:
 *
 *  1. **People.** Upsert everyone in scope, keyed on the HRMS employee id.
 *  2. **Reporting line.** Only now, with every local id known, can
 *     `reporting_manager_id` be turned into a local `managerId` -- HRMS ids are
 *     not our ids, and a manager may be created in the same run as their report.
 *  3. **Roles.** Derived from the graph the second pass just built: somebody
 *     with reports manages, somebody without does not.
 *
 * The previous implementation did the first pass only, and dropped
 * `reporting_manager_id` on the floor -- which is why `User.managerId` was null
 * for every user in every real tenant, and why managers saw nothing.
 */
export async function syncHrmsTenant(...args: Parameters<typeof syncHrmsTenantData>): Promise<SyncResult> {
  const { withHrmsAccessRevision } = await import('../services/hrms-access-revision.js');
  return withHrmsAccessRevision(args[0], args[2]?.dryRun === true, () => syncHrmsTenantData(...args));
}

async function syncHrmsTenantData(
  tenantId: string,
  cfg: {
    baseUrl: string;
    apiKey: string;
    fieldMappings: Record<string, string>;
    onboardDepartmentIds?: string[];
    onboardDivisionIds?: string[];
    roleExceptions?: Record<string, unknown>;
    lastSyncCount?: number | null;
    lastHeadquarterSyncCount?: number | null;
  },
  options: { dryRun?: boolean } = {},
): Promise<SyncResult> {
  const dryRun = options.dryRun === true;
  const mappings = cfg.fieldMappings;
  const fName = mappings.name ?? "name";
  const fEmail = mappings.email ?? "email";
  const fPhone = mappings.phone ?? "phone";
  const fStatus = mappings.status ?? "status";

  const run = await prisma.hrmsSyncRun.create({
    data: { tenantId, dryRun, status: "running" },
  });
  const notes: OrgNote[] = [];
  const counts = {
    fetched: 0, inScope: 0, created: 0, updated: 0,
    relinked: 0, roleChanged: 0, deactivated: 0, skipped: 0,
    ...emptyHeadquarterSyncCounts(),
  };
  const sourceKey = normalizeHrmsSource(cfg.baseUrl);
  let acceptedHeadquarterCount: number | null = null;

  const finish = async (status: string, error?: string) => {
    await prisma.hrmsSyncRun.update({
      where: { id: run.id },
      data: {
        ...counts,
        status,
        error: error ?? null,
        finishedAt: new Date(),
        notes: notes.slice(0, 500) as unknown as object,
      },
    });
    await prisma.hrmsIntegration
      .update({
        where: { tenantId },
        data: {
          lastSyncStatus: status,
          lastSyncError: error ?? null,
          ...(status === "ok" && !dryRun
            ? {
                lastSyncAt: new Date(),
                lastSyncCount: counts.inScope,
                lastHeadquarterSyncCount: acceptedHeadquarterCount,
                sourceFingerprint: sourceKey,
              }
            : {}),
        },
      })
      .catch(() => {});
  };

  try {
    // Both authoritative feeds are fetched before any operational record is
    // changed. A reachable employee endpoint with a failed Headquarters
    // endpoint is not a partial sync.
    const [employeeFeed, headquarterFeed] = await Promise.all([
      fetchHrmsEmployees(cfg.baseUrl, cfg.apiKey, mappings, true),
      fetchHrmsHeadquarters(cfg.baseUrl, cfg.apiKey),
    ]);
    if (employeeFeed.error) throw new Error(employeeFeed.error);
    if (headquarterFeed.error) throw new Error(headquarterFeed.error);
    const employees = employeeFeed.employees;
    const headquarters = headquarterFeed.headquarters;
    acceptedHeadquarterCount = headquarters.length;
    counts.fetched = employees.length;

    // A truncated response, a partial outage, or a filter changed at the far end
    // all look exactly like everybody having left. Acting on that would lock out
    // a company, so refuse rather than guess.
    if (rosterShrankTooMuch(employees.length, cfg.lastSyncCount)) {
      const message =
        `Refused: HRMS returned ${employees.length} employees against ` +
        `${cfg.lastSyncCount} last time. Nothing was changed.`;
      await finish("refused", message);
      throw new Error(message);
    }
    if (rosterShrankTooMuch(headquarters.length, cfg.lastHeadquarterSyncCount)) {
      const message =
        `Refused: HRMS returned ${headquarters.length} Headquarters against ` +
        `${cfg.lastHeadquarterSyncCount} last time. Nothing was changed.`;
      await finish("refused", message);
      throw new Error(message);
    }

    const config: OnboardConfig = {
      departmentIds: cfg.onboardDepartmentIds ?? [],
      divisionIds: cfg.onboardDivisionIds ?? [],
      roleExceptions: Object.fromEntries(
        Object.entries(cfg.roleExceptions ?? {}).flatMap(([email, role]) => {
          const normalized = normalizeExceptionRole(role);
          return normalized ? [[email.toLowerCase(), normalized] as const] : [];
        }),
      ),
    };

    const orgRows: HrmsOrgEmployee[] = employees.map((e) => ({
      id: String(e.id ?? ""),
      email: e[fEmail] == null ? null : String(e[fEmail]),
      department_id: e.department_id == null ? null : String(e.department_id),
      division_id: e.division_id == null ? null : String(e.division_id),
      reporting_manager_id:
        e.reporting_manager_id == null ? null : String(e.reporting_manager_id),
      status: e[fStatus] == null ? null : String(e[fStatus]),
    }));

    const scope = inScopeEmployees(orgRows, config);
    counts.inScope = scope.length;
    const scopeIds = new Set(scope.map((e) => e.id));
    const byHrmsId = new Map(employees.map((e) => [String(e.id ?? ""), e]));

    const { links, notes: linkNotes } = resolveManagerLinks(orgRows, scope);
    notes.push(...linkNotes);
    const { roles, notes: roleNotes } = deriveRoles(scope, links, config);
    notes.push(...roleNotes);

    const headquarterSync = await syncHeadquarterCatalogue(
      tenantId,
      sourceKey,
      headquarters,
      dryRun,
    );
    Object.assign(counts, headquarterSync.counts);

    // Everything this tenant already has, read once. The previous version issued
    // a findUnique per employee inside the loop.
    const existingUsers = await prisma.user.findMany({
      where: { tenantId },
      select: {
        id: true, email: true, hrmsEmployeeId: true, managerId: true,
        role: true, accountStatus: true, complianceStatus: true,
        hrmsStatus: true, currentCaseId: true,
      },
    });
    const byHrms = new Map(
      existingUsers.filter((u) => u.hrmsEmployeeId).map((u) => [u.hrmsEmployeeId!, u]),
    );
    const byEmail = new Map(existingUsers.map((u) => [u.email.toLowerCase(), u]));

    // ---- Pass 1: people -----------------------------------------------------
    const localIdByHrmsId = new Map<string, string>();

    for (const row of scope) {
      const emp = byHrmsId.get(row.id);
      if (!emp) continue;
      const email = String(emp[fEmail] ?? "").toLowerCase().trim();
      const name = String(emp[fName] ?? "").trim();
      if (!email || !name) {
        counts.skipped += 1;
        notes.push({
          kind: "manager_missing",
          employeeId: row.id,
          detail: "Skipped: HRMS record has no email or no name.",
        });
        continue;
      }

      // Adopt an existing local account by email once, then never again: after
      // the first sync the HRMS id is the key, so somebody changing their email
      // in HRMS updates a person rather than creating a stranger.
      const linkedExisting = byHrms.get(row.id);
      const existing = linkedExisting ?? byEmail.get(email);
      if (existing && !byHrms.has(row.id) && byEmail.get(email)) {
        const owner = existingUsers.find((u) => u.id === existing.id);
        if (owner && owner.hrmsEmployeeId && owner.hrmsEmployeeId !== row.id) {
          counts.skipped += 1;
          notes.push({
            kind: "manager_missing",
            employeeId: row.id,
            detail: `Skipped: ${email} is already linked to HRMS employee ${owner.hrmsEmployeeId}.`,
          });
          continue;
        }
      }

      const active = isHrmsActive(row.status);

      // The full feed deliberately includes inactive employees so a later
      // status change can withdraw access from somebody already onboarded.
      // It is not an instruction to onboard every historical leaver in HRMS.
      // In particular, do not adopt a same-email local account for an inactive
      // record: only the stable HRMS id proves this person was linked before.
      if (!active && !linkedExisting) {
        counts.skipped += 1;
        continue;
      }

      const shared = {
        name,
        phone: emp[fPhone] ? String(emp[fPhone]) : null,
        hrmsEmployeeId: row.id,
        employeeCode: emp.employee_id == null ? null : String(emp.employee_id),
        departmentId: row.department_id,
        departmentName: emp.department_name == null ? null : String(emp.department_name),
        divisionId: row.division_id,
        divisionName: emp.division_name == null ? null : String(emp.division_name),
        designation: emp.designation == null ? null : String(emp.designation),
        hrmsGradeId: emp.grade_id == null ? null : String(emp.grade_id),
        gradeLevel:
          emp.grade_level == null || Number.isNaN(Number(emp.grade_level))
            ? null
            : Number(emp.grade_level),
        joiningDate: emp.joining_date ? new Date(String(emp.joining_date)) : null,
        hrmsStatus: row.status ?? null,
        hrmsSyncedAt: new Date(),
      };

      if (existing) {
        localIdByHrmsId.set(row.id, existing.id);
        if (!active && existing.accountStatus === "ACTIVE") counts.deactivated += 1;
        if (!dryRun) {
          const complianceRestricted = existing.complianceStatus !== "CLEAR";
          await prisma.user.update({
            where: { id: existing.id },
            data: {
              ...shared,
              // Employment sync never clears a compliance restriction. A
              // confirmed approved reactivation is reconciled through the
              // case service, including session revocation and notifications.
              accountStatus: active ? (complianceRestricted ? existing.accountStatus : "ACTIVE") : "LOCKED",
            },
          });
        }
        counts.updated += 1;
      } else {
        if (dryRun) {
          counts.created += 1;
          continue;
        }
        const { randomBytes } = await import("node:crypto");
        // Unmatchable by construction. An HRMS-governed user authenticates
        // against HRMS; there is no local password for them to use.
        const dummyHash = "$2a$10$" + randomBytes(22).toString("base64url").slice(0, 53);
        const created = await prisma.user.create({
          data: {
            tenantId,
            email,
            passwordHash: dummyHash,
            role: roles.get(row.id) ?? "mr",
            accountStatus: active ? "ACTIVE" : "LOCKED",
            ...shared,
          },
          select: { id: true },
        });
        localIdByHrmsId.set(row.id, created.id);
        counts.created += 1;
      }
    }

    // ---- Pass 2: the reporting line ----------------------------------------
    // Only possible now. HRMS ids are not our ids, and a manager may have been
    // created in the same run as the person reporting to them.
    for (const [hrmsId, localId] of localIdByHrmsId) {
      const managerHrmsId = links.get(hrmsId) ?? null;
      const managerLocalId = managerHrmsId ? localIdByHrmsId.get(managerHrmsId) ?? null : null;
      const before = byHrms.get(hrmsId)?.managerId ?? null;
      if (before === managerLocalId) continue;

      counts.relinked += 1;
      if (!dryRun) {
        await prisma.user.update({
          where: { id: localId },
          data: { managerId: managerLocalId },
        });
      }
    }

    // ---- Pass 3: roles ------------------------------------------------------
    for (const [hrmsId, localId] of localIdByHrmsId) {
      const derived = roles.get(hrmsId);
      if (!derived) continue;
      const current = byHrms.get(hrmsId)?.role as LocalRole | undefined;
      if (current === derived) continue;

      // An existing administrator is never demoted by derivation.
      //
      // Adopting a local admin whose email happens to match an onboarded
      // employee would otherwise turn them into an MR on the first sync -- and
      // strip access to the very screen where the exception that would have
      // prevented it is configured. Promotion by exception still applies; only
      // the silent demotion is refused.
      if (
        current &&
        !DERIVABLE_ROLES.has(current) &&
        !config.roleExceptions[String(byHrms.get(hrmsId)?.email ?? "").toLowerCase()]
      ) {
        notes.push({
          kind: "exception_ignored",
          employeeId: hrmsId,
          detail: `Kept existing ${current} role; derivation does not demote administrators.`,
        });
        continue;
      }

      counts.roleChanged += 1;
      if (!dryRun) {
        await prisma.user.update({ where: { id: localId }, data: { role: derived } });
      }
    }

    // ---- Anyone onboarded before who is no longer in scope or no longer active
    const seen = new Set(localIdByHrmsId.values());
    for (const user of existingUsers) {
      if (!user.hrmsEmployeeId || seen.has(user.id)) continue;
      if (user.accountStatus !== "ACTIVE") continue;
      // They were onboarded once and are not in this feed's scope now: either
      // they left, or they moved to a department this tenant does not onboard.
      // Either way their access here should stop.
      counts.deactivated += 1;
      if (!dryRun) {
        await prisma.user.update({
          where: { id: user.id },
          data: { accountStatus: "LOCKED", hrmsStatus: "out_of_scope", hrmsSyncedAt: new Date() },
        });
      }
    }

    counts.unresolvedHeads = await applyHeadquarterPeople(
      tenantId,
      employees as Record<string, unknown>[],
      scopeIds,
      localIdByHrmsId,
      headquarterSync.territoryByExternalId,
      headquarterSync.rootByExternalId,
      dryRun,
    );

    // A source replacement retires the old HRMS structure only after the new
    // catalogue, people and reporting hierarchy were all accepted.
    if (!dryRun) {
      counts.headquartersInactivated += await retireOtherHrmsSources(tenantId, sourceKey);
    }

    await finish("ok");
    return {
      synced: counts.created + counts.updated,
      skipped: counts.skipped,
      total: counts.fetched,
      created: counts.created,
      updated: counts.updated,
      relinked: counts.relinked,
      roleChanged: counts.roleChanged,
      deactivated: counts.deactivated,
      headquartersCreated: counts.headquartersCreated,
      headquartersUpdated: counts.headquartersUpdated,
      headquartersReactivated: counts.headquartersReactivated,
      headquartersInactivated: counts.headquartersInactivated,
      headquartersSetupRequired: counts.headquartersSetupRequired,
      headquartersReconciliationRequired: counts.headquartersReconciliationRequired,
      unresolvedHeads: counts.unresolvedHeads,
      runId: run.id,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.startsWith("Refused:")) await finish("failed", message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Lazy auto-sync — called from the onResponse hook (fires after reply sent)
// ---------------------------------------------------------------------------

// In-memory throttle: avoid a DB check on every single request.
// At most one DB check per tenant per minute; sync itself is fire-and-forget.
const _lastHrmsCheck = new Map<string, number>();
const _syncingTenants = new Set<string>();
const CHECK_THROTTLE_MS = 60_000; // 1 minute

interface Logger { info(obj: object, msg: string): void; error(obj: object, msg: string): void; }

export async function maybeAutoSyncHrms(tenantId: string, log?: Logger): Promise<void> {
  // Already syncing this tenant — skip.
  if (_syncingTenants.has(tenantId)) return;

  // Throttle: only hit the DB once per minute per tenant.
  const now = Date.now();
  const lastCheck = _lastHrmsCheck.get(tenantId) ?? 0;
  if (now - lastCheck < CHECK_THROTTLE_MS) return;
  _lastHrmsCheck.set(tenantId, now);

  // Only for a company the platform switched the add-on on for.
  if (!(await externalHrmsAllowed(tenantId).catch(() => false))) return;

  // DB read to see if sync is configured and due.
  let cfg: {
    isEnabled: boolean;
    syncIntervalHours: number;
    lastSyncAt: Date | null;
    baseUrl: string;
    apiKey: string;
    fieldMappings: unknown;
    onboardDepartmentIds: string[];
    onboardDivisionIds: string[];
    roleExceptions: unknown;
    lastSyncCount: number | null;
    lastHeadquarterSyncCount: number | null;
  } | null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    cfg = await (prisma as any).hrmsIntegration.findUnique({
      where: { tenantId },
      select: {
        isEnabled: true,
        syncIntervalHours: true,
        lastSyncAt: true,
        baseUrl: true,
        apiKey: true,
        fieldMappings: true,
        onboardDepartmentIds: true,
        onboardDivisionIds: true,
        roleExceptions: true,
        lastSyncCount: true,
        lastHeadquarterSyncCount: true,
      },
    });
  } catch {
    return; // table not migrated yet — silently skip
  }

  if (!cfg || !cfg.isEnabled || !cfg.syncIntervalHours) return;

  const intervalMs  = cfg.syncIntervalHours * 3_600_000;
  const lastSyncMs  = cfg.lastSyncAt ? cfg.lastSyncAt.getTime() : 0;
  if (now - lastSyncMs < intervalMs) return; // not due yet

  // Fire the sync in the background — caller already returned the HTTP response.
  _syncingTenants.add(tenantId);
  syncHrmsTenant(tenantId, {
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    fieldMappings: (cfg.fieldMappings ?? {}) as Record<string, string>,
    onboardDepartmentIds: cfg.onboardDepartmentIds ?? [],
    onboardDivisionIds: cfg.onboardDivisionIds ?? [],
    roleExceptions: (cfg.roleExceptions ?? {}) as Record<string, unknown>,
    // Feeds the shrink guard: a roster that lost most of the company is a
    // truncated response far more often than it is a mass resignation.
    lastSyncCount: cfg.lastSyncCount,
    lastHeadquarterSyncCount: cfg.lastHeadquarterSyncCount,
  })
    .then((result) => {
      log?.info({ tenantId, ...result }, "HRMS lazy auto-sync completed");
    })
    .catch((err: unknown) => {
      log?.error({ tenantId, err }, "HRMS lazy auto-sync failed");
    })
    .finally(() => {
      _syncingTenants.delete(tenantId);
    });
}

// ---------------------------------------------------------------------------
// Route plugin
// ---------------------------------------------------------------------------
/**
 * Setting up or using an external HRMS needs the add-on the platform switches
 * on per company (services/hrms-bridge.ts). The status read, the employee list
 * and removing a connection stay open.
 */
async function requireExternalHrms(req: FastifyRequest, reply: FastifyReply) {
  if (await externalHrmsAllowed(req.user.tenantId)) return;
  return reply.code(403).send({
    error: "NOT_IN_PLAN", code: "NOT_IN_PLAN",
    message: "A connection to another HR system is not switched on for your company. Ask Neusaat to set it up with you.",
  });
}

export const integrationsRoutes: FastifyPluginAsync = async (app) => {
  // GET /hrms — fetch config (apiKey masked)
  app.get(
    "/hrms",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const { tenantId } = req.user;
      let cfg;
      try {
        cfg = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({
            error: "HRMS integration is not initialized. Run Prisma migration first.",
            code: "HRMS_SCHEMA_MISSING",
          });
        }
        throw err;
      }
      if (!cfg) return reply.code(404).send({ error: "No HRMS integration configured" });

      return {
        integration: {
          providerName: cfg.providerName,
          baseUrl: cfg.baseUrl,
          // Mask all but last 4 chars
          apiKey: "••••••••" + cfg.apiKey.slice(-4),
          fieldMappings: cfg.fieldMappings,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onboardDepartmentIds: (cfg as any).onboardDepartmentIds ?? [],
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          onboardDivisionIds: (cfg as any).onboardDivisionIds ?? [],
          custodyDepartmentIds: (cfg as any).custodyDepartmentIds ?? [],
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          roleExceptions: (cfg as any).roleExceptions ?? {},
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          lastSyncStatus: (cfg as any).lastSyncStatus ?? null,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          lastSyncError: (cfg as any).lastSyncError ?? null,
          isEnabled: cfg.isEnabled,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          syncIntervalHours: (cfg as any).syncIntervalHours ?? 0,
          lastSyncAt: cfg.lastSyncAt,
          lastSyncCount: cfg.lastSyncCount,
          lastHeadquarterSyncCount: cfg.lastHeadquarterSyncCount,
          sourceFingerprint: cfg.sourceFingerprint,
          createdAt: cfg.createdAt,
          updatedAt: cfg.updatedAt,
        },
      };
    },
  );

  /** Reconciliation report for rollout and ongoing access audits. */
  app.get(
    "/hrms/access-exceptions",
    { preHandler: [app.requireRole(["admin", "super_admin"]), requireExternalHrms] },
    async (req, reply) => {
      const cfg = await prisma.hrmsIntegration.findUnique({ where: { tenantId: req.user.tenantId } });
      if (!cfg) return reply.code(404).send({ error: "No HRMS integration configured" });
      const { employees, error } = await fetchHrmsEmployees(cfg.baseUrl, cfg.apiKey, cfg.fieldMappings as Record<string, string>);
      if (error) return reply.code(502).send({ error, code: "FETCH_ERROR" });
      const mappings = cfg.fieldMappings as Record<string, string>;
      const idKey = mappings.id ?? "id";
      const statusKey = mappings.status ?? "status";
      const live = new Map(employees.map(employee => [String(employee[idKey] ?? employee.id), String(employee[statusKey] ?? employee.status ?? "unknown").toLowerCase()]));
      const users = await prisma.user.findMany({
        where: { tenantId: req.user.tenantId, hrmsEmployeeId: { not: null } },
        select: { id: true, name: true, email: true, hrmsEmployeeId: true, hrmsStatus: true, complianceStatus: true, currentCaseId: true },
      });
      const items = users.flatMap(user => {
        const remote = live.get(user.hrmsEmployeeId!) ?? "missing";
        const remoteActive = isHrmsActive(remote);
        const finalBlocked = ["BLOCKED_HRMS_PENDING", "BLOCKED_HRMS", "RESTORATION_PENDING", "BLOCKED_LOCAL"].includes(user.complianceStatus);
        const reason = finalBlocked && remoteActive
          ? "AVENZA_BLOCKED_HRMS_ACTIVE"
          : user.complianceStatus === "CLEAR" && !remoteActive
            ? "AVENZA_ACTIVE_HRMS_INACTIVE"
            : null;
        return reason ? [{ ...user, remoteHrmsStatus: remote, reason }] : [];
      });
      return { generatedAt: new Date().toISOString(), count: items.length, items };
    },
  );

  // PUT /hrms — upsert config
  app.put(
    "/hrms",
    { preHandler: [app.requireRole(["admin", "super_admin"]), requireExternalHrms] },
    async (req, reply) => {
      const { tenantId } = req.user;
      const parsed = HrmsConfigBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });

      const {
        providerName, baseUrl, apiKey, fieldMappings, isEnabled, syncIntervalHours,
        onboardDepartmentIds, onboardDivisionIds, roleExceptions,
        custodyDepartmentIds,
      } = parsed.data;
      // The server calls this address: public internet only (lib/public-url.ts).
      try {
        await assertPublicUrl(baseUrl, { allowHttp: true });
      } catch (err) {
        if (err instanceof UnsafeUrlError) return reply.code(400).send({ error: err.code, message: err.message });
        throw err;
      }

      let existingIntegration: Awaited<ReturnType<typeof prisma.hrmsIntegration.findUnique>> = null;
      try {
        existingIntegration = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({
            error: "HRMS integration is not initialized. Run Prisma migration first.",
            code: "HRMS_SCHEMA_MISSING",
          });
        }
        throw err;
      }
      const sourceChanged = Boolean(
        existingIntegration
        && normalizeHrmsSource(existingIntegration.baseUrl) !== normalizeHrmsSource(baseUrl),
      );

      // A custody department outside the onboarded scope has no members here at
      // all: nobody in it was ever created as a user, so the setting would look
      // saved and do nothing. Worse, the sync sweep *locks out* anyone dropping
      // out of that scope, so this is also how custody would silently die later.
      // Refusing names the problem while the administrator is still looking at
      // the two lists.
      const onboarded = new Set(onboardDepartmentIds);
      const stranded = custodyDepartmentIds.filter((id) => !onboarded.has(id));
      if (stranded.length > 0 && onboardDivisionIds.length === 0) {
        return reply.code(400).send({
          error:
            "Every inventory-custody department must also be onboarded, or it has no members in this app. " +
            "Add it under \"Who gets onboarded\" as well, or remove it from custody.",
          code: "CUSTODY_NOT_ONBOARDED",
          departmentIds: stranded,
        });
      }

      // If apiKey begins with "••••" keep the existing key
      let resolvedApiKey = apiKey;
      if (apiKey.startsWith("••••")) {
        if (!existingIntegration) return reply.code(400).send({ error: "Cannot preserve key — no existing config found" });
        resolvedApiKey = existingIntegration.apiKey;
      }

      let integration;
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        integration = await (prisma as any).hrmsIntegration.upsert({
          where: { tenantId },
          create: {
            tenantId,
            providerName,
            baseUrl,
            apiKey: resolvedApiKey,
            fieldMappings: fieldMappings as object,
            onboardDepartmentIds,
            onboardDivisionIds,
            custodyDepartmentIds,
            roleExceptions: roleExceptions as object,
            isEnabled,
            syncIntervalHours,
          },
          update: {
            providerName,
            baseUrl,
            apiKey: resolvedApiKey,
            fieldMappings: fieldMappings as object,
            onboardDepartmentIds,
            onboardDivisionIds,
            custodyDepartmentIds,
            roleExceptions: roleExceptions as object,
            isEnabled,
            syncIntervalHours,
            ...(sourceChanged ? {
              lastSyncAt: null,
              lastSyncCount: null,
              lastHeadquarterSyncCount: null,
              lastSyncStatus: "source_changed",
              lastSyncError: "HRMS source changed. Run employee sync to reconcile and archive accounts absent from the new source.",
            } : existingIntegration?.isEnabled && !isEnabled ? {
              lastSyncStatus: "disabled_stale",
              lastSyncError: "Automatic HRMS sync is disabled. The last accepted Headquarters structure remains active but may be stale.",
            } : {}),
          },
        });
        // Custody gates permissions, so a stale read is somebody holding keys
        // they were just given or just lost. The matrix cache is invalidated
        // the same way for the same reason.
        invalidateCustodyCache(tenantId);
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({
            error: "HRMS integration is not initialized. Run Prisma migration first.",
            code: "HRMS_SCHEMA_MISSING",
          });
        }
        throw err;
      }

      return reply.code(200).send({
        integration: {
          providerName: integration.providerName,
          baseUrl: integration.baseUrl,
          apiKey: "••••••••" + integration.apiKey.slice(-4),
          fieldMappings: integration.fieldMappings,
          isEnabled: integration.isEnabled,
          syncIntervalHours: (integration as { syncIntervalHours?: number }).syncIntervalHours ?? 0,
          lastSyncAt: integration.lastSyncAt,
          lastSyncCount: integration.lastSyncCount,
          lastHeadquarterSyncCount: integration.lastHeadquarterSyncCount,
          sourceFingerprint: integration.sourceFingerprint,
          lastSyncStatus: integration.lastSyncStatus ?? null,
          lastSyncError: integration.lastSyncError ?? null,
          sourceChanged,
        },
      });
    },
  );

  // POST /hrms/test — connectivity check
  app.post(
    "/hrms/test",
    { preHandler: [app.requireRole(["admin", "super_admin"]), requireExternalHrms] },
    async (req, reply) => {
      const { tenantId } = req.user;
      let cfg;
      try {
        cfg = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({
            error: "HRMS integration is not initialized. Run Prisma migration first.",
            code: "HRMS_SCHEMA_MISSING",
          });
        }
        throw err;
      }
      if (!cfg) return reply.code(404).send({ error: "No HRMS integration configured. Save a config first." });

      const { employees, error } = await fetchHrmsEmployees(
        cfg.baseUrl,
        cfg.apiKey,
        cfg.fieldMappings as Record<string, string>,
      );
      if (error) return reply.code(502).send({ ok: false, error });

      return { ok: true, employeeCount: employees.length };
    },
  );

  // POST /hrms/sync — pull employees and upsert as Users
  app.post(
    "/hrms/sync",
    { preHandler: [app.requireRole(["admin", "super_admin"]), requireExternalHrms] },
    async (req, reply) => {
      const { tenantId } = req.user;
      const syncOptions = z.object({
        acceptRosterChange: z.boolean().default(false),
        dryRun: z.boolean().default(false),
      })
        .safeParse(req.body ?? {});
      if (!syncOptions.success) return reply.code(400).send({ error: syncOptions.error.flatten() });
      let cfg;
      try {
        cfg = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({
            error: "HRMS integration is not initialized. Run Prisma migration first.",
            code: "HRMS_SCHEMA_MISSING",
          });
        }
        throw err;
      }
      if (!cfg) return reply.code(404).send({ error: "No HRMS integration configured" });
      if (
        syncOptions.data.acceptRosterChange
        && !["refused", "source_changed"].includes(cfg.lastSyncStatus ?? "")
      ) {
        return reply.code(409).send({
          error: "Roster reconciliation is not required. Run the protected employee sync instead.",
          code: "ROSTER_RECONCILIATION_NOT_REQUIRED",
        });
      }

      try {
        const result = await syncHrmsTenant(cfg.tenantId, {
          baseUrl: cfg.baseUrl,
          apiKey: cfg.apiKey,
          fieldMappings: (cfg.fieldMappings ?? {}) as Record<string, string>,
    onboardDepartmentIds: cfg.onboardDepartmentIds ?? [],
    onboardDivisionIds: cfg.onboardDivisionIds ?? [],
    roleExceptions: (cfg.roleExceptions ?? {}) as Record<string, unknown>,
    // Feeds the shrink guard: a roster that lost most of the company is a
    // truncated response far more often than it is a mass resignation.
    // Explicit reconciliation is only offered after the normal safety guard
    // refused a roster. It lets an administrator accept a deliberately changed
    // HRMS source without weakening automatic/scheduled sync protection.
    lastSyncCount: syncOptions.data.acceptRosterChange ? null : cfg.lastSyncCount,
    lastHeadquarterSyncCount: syncOptions.data.acceptRosterChange
      ? null
      : cfg.lastHeadquarterSyncCount,
        }, { dryRun: syncOptions.data.dryRun });
        return result;
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({
            error: "HRMS integration is not initialized. Run Prisma migration first.",
            code: "HRMS_SCHEMA_MISSING",
          });
        }
        const message = err instanceof Error ? err.message : String(err);
        return reply.code(502).send({ error: message });
      }
    },
  );

  /**
   * GET /hrms/org — the departments and divisions an administrator picks from.
   *
   * Live, not cached. The list is short, it is read only when somebody opens the
   * settings screen, and a stale picker is how a department created last week
   * quietly cannot be onboarded.
   *
   * Admin only. Choosing which departments are onboarded decides who can sign in
   * to the app at all.
   */
  app.get(
    "/hrms/org",
    { preHandler: [app.requireRole(["admin", "super_admin"]), requireExternalHrms] },
    async (req, reply) => {
      const { tenantId } = req.user;
      let cfg;
      try {
        cfg = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({ error: "HRMS_SCHEMA_MISSING" });
        }
        throw err;
      }
      if (!cfg) return reply.code(404).send({ error: "No HRMS integration configured" });

      const [departments, divisions, headquarters] = await Promise.all([
        fetchHrmsOrgOptions(cfg.baseUrl, cfg.apiKey, "departments"),
        fetchHrmsOrgOptions(cfg.baseUrl, cfg.apiKey, "divisions"),
        fetchHrmsHeadquarters(cfg.baseUrl, cfg.apiKey),
      ]);

      return {
        departments: departments.options,
        divisions: divisions.options,
        headquarters: headquarters.headquarters,
        // Surfaced rather than swallowed. An empty picker with no explanation
        // reads as "this company has no departments", which is never true.
        errors: {
          departments: departments.error ?? null,
          divisions: divisions.error ?? null,
          headquarters: headquarters.error ?? null,
        },
      };
    },
  );

  // GET /hrms/employees — live employee list from the HRMS
  app.get(
    "/hrms/employees",
    { preHandler: app.requireRole(["admin", "super_admin", "manager"]) },
    async (req, reply) => {
      const { tenantId } = req.user;
      let cfg;
      try {
        cfg = await prisma.hrmsIntegration.findUnique({ where: { tenantId } });
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({ error: "HRMS not initialized", code: "HRMS_SCHEMA_MISSING" });
        }
        throw err;
      }
      if (!cfg) return reply.code(404).send({ error: "No HRMS integration configured", code: "NO_CONFIG" });

      const { employees, error } = await fetchHrmsEmployees(
        cfg.baseUrl,
        cfg.apiKey,
        cfg.fieldMappings as Record<string, string>,
      );
      if (error) return reply.code(502).send({ error, code: "FETCH_ERROR" });

      // The Team client consumes one canonical shape. Field mappings used to
      // apply only during sync, while this live endpoint returned the raw HRMS
      // records. A tenant could therefore test and sync a custom HRMS
      // successfully, then get an empty/broken Team screen because `full_name`
      // was never exposed as `name`, for example.
      const mappings = cfg.fieldMappings as Record<string, string>;
      const mappedValue = (employee: HrmsEmployee, key: string, fallback: string): unknown =>
        employee[mappings[key] ?? fallback];

      const canonicalEmployees = employees.map((employee) => {
        const directRole = mappedValue(employee, "role", "role");
        const mappedRoles = asStringArray(mappedValue(employee, "roles", "roles"));
        const roles = mappedRoles.length > 0
          ? mappedRoles
          : typeof directRole === "string" && directRole.trim()
            ? [directRole.trim()]
            : [];

        const reportingManagerId = employee.reporting_manager_id;
        return {
          ...employee,
          id: String(mappedValue(employee, "id", "id") ?? ""),
          name: String(mappedValue(employee, "name", "name") ?? ""),
          email: String(mappedValue(employee, "email", "email") ?? ""),
          phone: mappedValue(employee, "phone", "phone") == null
            ? null
            : String(mappedValue(employee, "phone", "phone")),
          designation: mappedValue(employee, "designation", "designation") == null
            ? null
            : String(mappedValue(employee, "designation", "designation")),
          status: String(mappedValue(employee, "status", "status") ?? "unknown"),
          roles,
          privileges: asPrivilegeArray(mappedValue(employee, "privileges", "privileges")),
          reporting_manager_id:
            reportingManagerId == null || String(reportingManagerId).trim() === ""
              ? null
              : String(reportingManagerId),
        };
      });

      /**
       * Bridge the two identity spaces.
       *
       * An HRMS employee id is not a PharmaRep `User.id` — `syncHrmsTenant`
       * matches the two on **email** and lets Prisma mint its own cuid. Clients
       * that want to link an employee to anything PharmaRep-side (their field
       * day, their visits) previously had no way to resolve that, so the Team
       * screen could list people but never open their records.
       *
       * `userId` is null for an employee who has not been synced yet.
       */
      // `HrmsEmployee` is an open record — the field mapping is tenant
      // configurable — so read `email` defensively rather than assuming a shape.
      const emailOf = (e: HrmsEmployee): string | null => {
        const raw = e.email;
        return typeof raw === "string" && raw.trim() ? raw.trim().toLowerCase() : null;
      };

      const emails = canonicalEmployees.map(emailOf).filter((e): e is string => e !== null);
      const users = emails.length
        ? await prisma.user.findMany({
            where: { tenantId, email: { in: emails } },
            select: { id: true, email: true, role: true },
          })
        : [];
      const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));

      const linked = canonicalEmployees.map((e) => {
        const email = emailOf(e);
        const match = email ? byEmail.get(email) : undefined;
        return {
          ...e,
          roles: e.roles.length > 0 ? e.roles : match ? [match.role] : [],
          userId: match?.id ?? null,
          appRole: match?.role ?? null,
        };
      });

      return { employees: linked, provider: cfg.providerName, lastSyncAt: cfg.lastSyncAt };
    },
  );

  // DELETE /hrms — remove integration and archive its employee accounts.
  //
  // Deleting only the connection used to strand every synced account as
  // ACTIVE: there was no provider left to refresh them and no sync button left
  // in the UI. Keep their rows for attribution, but withdraw operational access
  // and routing authority in the same transaction as removing the connection.
  app.delete(
    "/hrms",
    { preHandler: app.requireRole(["admin", "super_admin"]) },
    async (req, reply) => {
      const { tenantId } = req.user;
      try {
        const archivedUsers = await prisma.$transaction(async (tx) => {
          const linked = await tx.user.findMany({
            where: { tenantId, hrmsEmployeeId: { not: null } },
            select: { id: true },
          });
          const userIds = linked.map((user) => user.id);
          const now = new Date();

          if (userIds.length > 0) {
            // A former HRMS manager/head must not remain an approver or owner
            // merely because their historical user row is retained.
            await tx.user.updateMany({
              where: { tenantId, OR: [{ id: { in: userIds } }, { managerId: { in: userIds } }] },
              data: { managerId: null },
            });
            await tx.territory.updateMany({
              where: { tenantId, managerId: { in: userIds } },
              data: { managerId: null },
            });
            await tx.orgUnit.updateMany({
              where: { tenantId, headUserId: { in: userIds } },
              data: { headUserId: null },
            });
            await tx.refreshToken.updateMany({
              where: { tenantId, userId: { in: userIds }, revokedAt: null },
              data: { revokedAt: now },
            });
            await tx.user.updateMany({
              where: { tenantId, id: { in: userIds } },
              data: {
                accountStatus: "LOCKED",
                hrmsStatus: "integration_removed",
                hrmsSyncedAt: now,
                lockedAt: now,
                lockReason: { source: "hrms_integration_removed", at: now.toISOString() },
              },
            });
          }

          const hrmsHeadquarters = typeof (tx.territory as any).findMany === "function"
            ? await tx.territory.findMany({
                where: { tenantId, source: "hrms" },
                select: { id: true, headquarterOrgUnitId: true },
              })
            : [];
          await tx.territory.updateMany({
            where: { tenantId, source: "hrms" },
            data: {
              isActive: false,
              readiness: "source_removed",
              managerId: null,
              headAssignmentSource: null,
              headResolution: "hrms_connection_removed",
            },
          });
          const rootIds = hrmsHeadquarters
            .map((headquarter) => headquarter.headquarterOrgUnitId)
            .filter((id): id is string => Boolean(id));
          if (rootIds.length > 0) {
            await tx.orgUnit.updateMany({
              where: { tenantId, id: { in: rootIds } },
              data: { isActive: false, headUserId: null },
            });
          }

          await tx.hrmsIntegration.deleteMany({ where: { tenantId } });
          return { users: userIds.length, headquarters: hrmsHeadquarters.length };
        });
        return reply.code(200).send({
          ok: true,
          archivedUsers: archivedUsers.users,
          inactivatedHeadquarters: archivedUsers.headquarters,
        });
      } catch (err) {
        if (isHrmsTableMissingError(err)) {
          return reply.code(503).send({
            error: "HRMS integration is not initialized. Run Prisma migration first.",
            code: "HRMS_SCHEMA_MISSING",
          });
        }
        throw err;
      }
    },
  );
};
