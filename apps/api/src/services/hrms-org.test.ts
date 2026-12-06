// Turning an HRMS roster into an org chart that decides who approves what.
//
// These are the decisions that silently move authority between people: a record
// edited in another system changes who can approve a rep's expenses here. No
// database and no network — just the rules, so the edges can be enumerated
// rather than discovered in production.
import { describe, expect, it } from "vitest";

import {
  deriveRoles,
  inScopeEmployees,
  isHrmsActive,
  normalizeExceptionRole,
  resolveManagerLinks,
  rosterShrankTooMuch,
  type HrmsOrgEmployee,
  type OnboardConfig,
} from "./hrms-org.js";

const config = (over: Partial<OnboardConfig> = {}): OnboardConfig => ({
  departmentIds: [],
  divisionIds: [],
  roleExceptions: {},
  ...over,
});

const emp = (
  id: string,
  over: Partial<HrmsOrgEmployee> = {},
): HrmsOrgEmployee => ({ id, email: `${id}@example.com`, status: "active", ...over });

describe("who is onboarded", () => {
  it("takes employees in a configured department", () => {
    const rows = [emp("a", { department_id: "sm" }), emp("b", { department_id: "hr" })];

    const scope = inScopeEmployees(rows, config({ departmentIds: ["sm"] }));

    expect(scope.map((e) => e.id)).toEqual(["a"]);
  });

  it("takes employees in a configured division", () => {
    // Department is function (Sales & Marketing); division is business line
    // (Pharma, VET). Either can put somebody in scope.
    const rows = [emp("a", { division_id: "pharma" }), emp("b", { division_id: "vet" })];

    const scope = inScopeEmployees(rows, config({ divisionIds: ["pharma"] }));

    expect(scope.map((e) => e.id)).toEqual(["a"]);
  });

  it("onboards nobody when nothing is configured", () => {
    // The safe direction. Reading an empty filter as "everyone" would hand the
    // whole company access the first time somebody saved the form without
    // picking a department.
    const rows = [emp("a", { department_id: "sm" }), emp("b", { division_id: "pharma" })];

    expect(inScopeEmployees(rows, config())).toEqual([]);
  });

  it("includes a named exception who is in no onboarded department", () => {
    // The MD sits outside Sales & Marketing and still needs to be here.
    const rows = [emp("md", { department_id: "exec", email: "md@example.com" })];

    const scope = inScopeEmployees(
      rows,
      config({ departmentIds: ["sm"], roleExceptions: { "md@example.com": "admin" } }),
    );

    expect(scope.map((e) => e.id)).toEqual(["md"]);
  });

  it("matches an exception regardless of the case HRMS stored", () => {
    const rows = [emp("md", { department_id: "exec", email: "MD@Example.com" })];

    const scope = inScopeEmployees(
      rows,
      config({ roleExceptions: { "md@example.com": "admin" } }),
    );

    expect(scope).toHaveLength(1);
  });

  it("does not treat a missing email as matching an exception", () => {
    // Wage employees in HRMS have no email. An empty string must not collide
    // with an exception entry.
    const rows = [emp("w", { email: null, department_id: "other" })];

    expect(inScopeEmployees(rows, config({ roleExceptions: { "": "admin" } }))).toEqual([]);
  });
});

describe("who approves for whom", () => {
  it("links a rep to their own manager when both are onboarded", () => {
    const rows = [emp("mgr"), emp("rep", { reporting_manager_id: "mgr" })];

    const { links, notes } = resolveManagerLinks(rows, rows);

    expect(links.get("rep")).toBe("mgr");
    expect(notes.filter((n) => n.kind === "manager_not_onboarded")).toEqual([]);
  });

  it("climbs past a manager who was not onboarded", () => {
    // A Pharma rep reporting through someone in a function this tenant does not
    // onboard still needs an approver. Without this they would have none, and
    // every expense they file would be unactionable.
    const rows = [
      emp("head", { department_id: "sm" }),
      emp("finance", { department_id: "fin", reporting_manager_id: "head" }),
      emp("rep", { department_id: "sm", reporting_manager_id: "finance" }),
    ];
    const scope = inScopeEmployees(rows, config({ departmentIds: ["sm"] }));

    const { links, notes } = resolveManagerLinks(rows, scope);

    expect(links.get("rep")).toBe("head");
    const note = notes.find((n) => n.employeeId === "rep" && n.kind === "manager_not_onboarded");
    expect(note?.detail).toContain("1 level");
  });

  it("leaves the top of the chain without a manager", () => {
    const rows = [emp("head"), emp("rep", { reporting_manager_id: "head" })];

    const { links, notes } = resolveManagerLinks(rows, rows);

    expect(links.get("head")).toBeNull();
    expect(notes.some((n) => n.employeeId === "head" && n.kind === "no_manager")).toBe(true);
  });

  it("survives a cycle rather than looping forever", () => {
    // HRMS guards cycles only in application code on its update path, that
    // guard ignores inactive employees, and its recursive query would not
    // terminate on a real one. The graph is untrusted.
    const rows = [
      emp("a", { reporting_manager_id: "b" }),
      emp("b", { reporting_manager_id: "a" }),
    ];

    const { links, notes } = resolveManagerLinks(rows, rows);

    expect(links.get("a")).toBe("b");
    expect(links.get("b")).toBe("a");
    expect(notes.filter((n) => n.kind === "cycle")).toEqual([]);
  });

  it("breaks a cycle that runs through people who are not onboarded", () => {
    // The dangerous shape: the climb has to keep walking, and without a guard
    // it walks forever.
    const rows = [
      emp("a", { department_id: "sm", reporting_manager_id: "x" }),
      emp("x", { department_id: "other", reporting_manager_id: "y" }),
      emp("y", { department_id: "other", reporting_manager_id: "x" }),
    ];
    const scope = inScopeEmployees(rows, config({ departmentIds: ["sm"] }));

    const { links, notes } = resolveManagerLinks(rows, scope);

    expect(links.get("a")).toBeNull();
    expect(notes.some((n) => n.employeeId === "a" && n.kind === "cycle")).toBe(true);
  });

  it("records a manager who is absent from the feed entirely", () => {
    const rows = [emp("rep", { reporting_manager_id: "ghost" })];

    const { links, notes } = resolveManagerLinks(rows, rows);

    expect(links.get("rep")).toBeNull();
    expect(notes.some((n) => n.kind === "manager_missing")).toBe(true);
  });

  it("never links somebody to themselves", () => {
    const rows = [emp("a", { reporting_manager_id: "a" })];

    const { links } = resolveManagerLinks(rows, rows);

    // A self-approver is an approval that never has to leave the person who
    // raised it.
    expect(links.get("a")).toBeNull();
  });
});

describe("what role somebody holds", () => {
  const linksOf = (pairs: Array<[string, string | null]>) => new Map(pairs);

  it("makes anyone with a report a manager", () => {
    const scope = [emp("mgr"), emp("rep")];
    const links = linksOf([["rep", "mgr"], ["mgr", null]]);

    const { roles } = deriveRoles(scope, links, config());

    expect(roles.get("mgr")).toBe("manager");
    expect(roles.get("rep")).toBe("mr");
  });

  it("makes anyone without reports an MR, however senior their title", () => {
    // Grade and designation do not grant authority here. Having somebody to
    // approve for does.
    const scope = [emp("solo")];

    const { roles } = deriveRoles(scope, linksOf([["solo", null]]), config());

    expect(roles.get("solo")).toBe("mr");
  });

  it("counts only onboarded reports", () => {
    // Somebody whose entire team sits in a department this tenant does not
    // onboard has nobody to approve for, so they are not a manager here.
    const scope = [emp("mgr")];

    const { roles } = deriveRoles(scope, linksOf([["mgr", null]]), config());

    expect(roles.get("mgr")).toBe("mr");
  });

  it("lets an exception override the org chart", () => {
    const scope = [emp("md", { email: "md@example.com" })];

    const { roles } = deriveRoles(
      scope,
      linksOf([["md", null]]),
      config({ roleExceptions: { "md@example.com": "admin" } }),
    );

    expect(roles.get("md")).toBe("admin");
  });

  it("refuses to mint a super_admin from configuration", () => {
    // Platform operations sit outside any customer's org chart. A screen that
    // chooses which departments to onboard must not also be able to create a
    // platform superuser.
    const scope = [emp("md", { email: "md@example.com" })];

    const { roles, notes } = deriveRoles(
      scope,
      linksOf([["md", null]]),
      config({ roleExceptions: { "md@example.com": "super_admin" as never } }),
    );

    expect(roles.get("md")).toBe("mr");
    expect(notes.some((n) => n.kind === "exception_ignored")).toBe(true);
  });

  it("normalises what an exception may grant", () => {
    expect(normalizeExceptionRole("ADMIN")).toBe("admin");
    expect(normalizeExceptionRole(" manager ")).toBe("manager");
    expect(normalizeExceptionRole("super_admin")).toBeNull();
    expect(normalizeExceptionRole("wizard")).toBeNull();
    expect(normalizeExceptionRole(null)).toBeNull();
  });
});

describe("who may sign in", () => {
  it("permits only an active employee", () => {
    expect(isHrmsActive("active")).toBe(true);
    expect(isHrmsActive("ACTIVE")).toBe(true);
    expect(isHrmsActive(" active ")).toBe(true);
  });

  it("refuses every other state, including leave", () => {
    // The instruction is that only active employees may sign in, so `on_leave`
    // withdraws access too.
    for (const status of ["inactive", "terminated", "on_leave", "", null, undefined]) {
      expect(isHrmsActive(status)).toBe(false);
    }
  });
});

describe("refusing an implausible roster", () => {
  it("refuses a feed that lost most of the company", () => {
    // A truncated response, a partial outage, or a filter changed at the far end
    // all look exactly like everybody having left.
    expect(rosterShrankTooMuch(10, 100)).toBe(true);
  });

  it("accepts ordinary attrition", () => {
    expect(rosterShrankTooMuch(98, 100)).toBe(false);
  });

  it("accepts a roster that grew", () => {
    // Hiring is not a failure mode.
    expect(rosterShrankTooMuch(140, 100)).toBe(false);
  });

  it("does not refuse the very first sync", () => {
    expect(rosterShrankTooMuch(50, null)).toBe(false);
    expect(rosterShrankTooMuch(50, 0)).toBe(false);
  });

  it("refuses an empty feed against a real roster", () => {
    // The single most dangerous response: acting on it would lock out everyone.
    expect(rosterShrankTooMuch(0, 40)).toBe(true);
  });
});
