/**
 * Turning an HRMS roster into this app's org: who is onboarded, who approves
 * for them, and what role they hold.
 *
 * Pure on purpose. Every decision here is made from a plain list of employees
 * and a configuration object, with no database and no network, because these
 * are the decisions that quietly move authority from one person to another and
 * they need to be testable exhaustively rather than observed in production.
 *
 * The three rules, in the order they are applied:
 *
 *  1. **Scope** — an employee is onboarded if their department or division is in
 *     the configured set, or their email is named as a role exception. Matching
 *     is on ids, never names: department and division names in HRMS are free
 *     text typed by hand, so a rename there would silently change who has access
 *     here.
 *  2. **Reporting line** — each onboarded employee is linked to their nearest
 *     onboarded ancestor. A rep whose own manager sits in a department we did
 *     not onboard still needs somebody to approve their expenses.
 *  3. **Role** — derived from the resulting graph. Anyone with at least one
 *     onboarded report is a manager; anyone with none is an MR. Exceptions win,
 *     for the few people whose authority does not follow from the org chart.
 */

export type LocalRole = "super_admin" | "admin" | "manager" | "mr";

/** The subset of the HRMS employee payload these decisions depend on. */
export interface HrmsOrgEmployee {
  id: string;
  email?: string | null;
  department_id?: string | null;
  division_id?: string | null;
  reporting_manager_id?: string | null;
  status?: string | null;
}

export interface OnboardConfig {
  departmentIds: string[];
  divisionIds: string[];
  /** Lower-cased email → role. */
  roleExceptions: Record<string, LocalRole>;
}

/** Something worth telling an administrator about, recorded on the sync run. */
export interface OrgNote {
  kind:
    | "manager_not_onboarded"
    | "manager_missing"
    | "cycle"
    | "no_manager"
    | "exception_ignored";
  employeeId: string;
  detail: string;
}

/**
 * Whether HRMS considers this person able to work.
 *
 * `active` only. HRMS also has `inactive`, `terminated` and `on_leave`; the
 * instruction for this integration is that only active employees may sign in,
 * so `on_leave` withdraws access too. That is one comparison in one place if it
 * ever needs to soften.
 */
export function isHrmsActive(status: string | null | undefined): boolean {
  return String(status ?? "").trim().toLowerCase() === "active";
}

/** Roles an exception may grant. */
const ASSIGNABLE_EXCEPTION_ROLES: ReadonlySet<string> = new Set(["admin", "manager", "mr"]);

/**
 * Normalise a configured exception role, or null if it is not one we allow.
 *
 * `super_admin` is deliberately refused. It is a platform-operations role that
 * exists outside any customer's org chart, and a configuration screen that can
 * mint one turns "which departments do we onboard" into a privilege-escalation
 * surface.
 */
export function normalizeExceptionRole(value: unknown): LocalRole | null {
  const role = String(value ?? "").trim().toLowerCase();
  return ASSIGNABLE_EXCEPTION_ROLES.has(role) ? (role as LocalRole) : null;
}

/**
 * The employees this tenant onboards.
 *
 * An empty configuration onboards nobody. That is the safe direction: the
 * alternative reading — "no filter means everyone" — would hand the whole
 * company access the first time somebody saved the integration form without
 * choosing a department.
 */
export function inScopeEmployees(
  employees: readonly HrmsOrgEmployee[],
  config: OnboardConfig,
): HrmsOrgEmployee[] {
  const departments = new Set(config.departmentIds);
  const divisions = new Set(config.divisionIds);
  const exceptions = new Set(Object.keys(config.roleExceptions).map((e) => e.toLowerCase()));

  return employees.filter((e) => {
    const email = String(e.email ?? "").trim().toLowerCase();
    if (email && exceptions.has(email)) return true;
    if (e.department_id && departments.has(e.department_id)) return true;
    if (e.division_id && divisions.has(e.division_id)) return true;
    return false;
  });
}

/**
 * Each onboarded employee's approver, as an HRMS employee id.
 *
 * Walks up the HRMS chain until it finds somebody who is also onboarded, so a
 * gap in the middle of the org does not leave a rep with no approver. The walk
 * is guarded: HRMS only prevents cycles in application code on its update path,
 * that guard's recursive query filters to active employees — so a cycle routed
 * through an inactive one is invisible to it — and it uses `UNION ALL`, which
 * would not terminate on a real cycle. The graph is treated as untrusted.
 */
export function resolveManagerLinks(
  employees: readonly HrmsOrgEmployee[],
  scope: readonly HrmsOrgEmployee[],
): { links: Map<string, string | null>; notes: OrgNote[] } {
  const byId = new Map(employees.map((e) => [e.id, e]));
  const inScope = new Set(scope.map((e) => e.id));
  const links = new Map<string, string | null>();
  const notes: OrgNote[] = [];

  for (const employee of scope) {
    const seen = new Set<string>([employee.id]);
    let cursor = employee.reporting_manager_id ?? null;
    let climbed = 0;
    let resolved: string | null = null;

    while (cursor) {
      if (seen.has(cursor)) {
        notes.push({
          kind: "cycle",
          employeeId: employee.id,
          detail: `Reporting chain loops at ${cursor}; left without a manager.`,
        });
        break;
      }
      seen.add(cursor);

      if (inScope.has(cursor)) {
        resolved = cursor;
        break;
      }

      const next = byId.get(cursor);
      if (!next) {
        // Named a manager who is not in the feed at all. With leavers now
        // included this is a genuine data gap rather than someone who left.
        notes.push({
          kind: "manager_missing",
          employeeId: employee.id,
          detail: `Manager ${cursor} is not present in the HRMS feed.`,
        });
        break;
      }

      climbed += 1;
      cursor = next.reporting_manager_id ?? null;
    }

    if (resolved && climbed > 0) {
      notes.push({
        kind: "manager_not_onboarded",
        employeeId: employee.id,
        detail:
          `Direct manager is not onboarded; approvals routed ${climbed} level` +
          `${climbed === 1 ? "" : "s"} up to ${resolved}.`,
      });
    }
    if (!resolved && !employee.reporting_manager_id) {
      notes.push({
        kind: "no_manager",
        employeeId: employee.id,
        detail: "No reporting manager in HRMS; sits at the top of the chain here.",
      });
    }

    links.set(employee.id, resolved);
  }

  return { links, notes };
}

/**
 * Role per onboarded employee, derived from the resolved graph.
 *
 * Someone with reports manages; someone without does not. This is computed on
 * the **onboarded** graph, so a person whose only reports sit in a department
 * this tenant does not onboard is an MR here — which is correct, because there
 * is nobody for them to approve.
 *
 * The consequence worth knowing: when a manager's last report leaves, they
 * become an MR at the next sync. That is the rule working, not a bug, but it is
 * why `roleChanged` is counted separately on the sync run.
 */
export function deriveRoles(
  scope: readonly HrmsOrgEmployee[],
  links: ReadonlyMap<string, string | null>,
  config: OnboardConfig,
): { roles: Map<string, LocalRole>; notes: OrgNote[] } {
  const notes: OrgNote[] = [];
  const hasReports = new Set<string>();
  for (const managerId of links.values()) {
    if (managerId) hasReports.add(managerId);
  }

  const roles = new Map<string, LocalRole>();
  for (const employee of scope) {
    const email = String(employee.email ?? "").trim().toLowerCase();
    const configured = email ? config.roleExceptions[email] : undefined;

    if (configured !== undefined) {
      const role = normalizeExceptionRole(configured);
      if (role) {
        roles.set(employee.id, role);
        continue;
      }
      notes.push({
        kind: "exception_ignored",
        employeeId: employee.id,
        detail: `Role exception "${String(configured)}" is not assignable; derived from the org chart instead.`,
      });
    }

    roles.set(employee.id, hasReports.has(employee.id) ? "manager" : "mr");
  }

  return { roles, notes };
}

/**
 * Refuse a roster that shrank implausibly.
 *
 * The feed now returns leavers explicitly, so a departure is a status change
 * rather than a disappearance — but a truncated response, a partial outage or a
 * filter changed at the far end still looks exactly like everybody having left.
 * Acting on that would lock out a company.
 *
 * Only ever guards against shrinkage. A roster that grows is somebody being
 * hired, and refusing that would be its own kind of wrong.
 */
export function rosterShrankTooMuch(
  fetched: number,
  lastCount: number | null | undefined,
  maxShrinkRatio = 0.3,
): boolean {
  if (!lastCount || lastCount <= 0) return false;
  if (fetched >= lastCount) return false;
  return (lastCount - fetched) / lastCount > maxShrinkRatio;
}
