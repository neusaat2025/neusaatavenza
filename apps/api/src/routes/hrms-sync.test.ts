// The sync that builds the org, rather than only the people in it.
//
// The bug this replaces: `syncHrmsTenant` created and updated users and dropped
// `reporting_manager_id` on the floor. `User.managerId` was written by exactly
// one file in the repo — `prisma/seed-demo.ts` — so in every real tenant it was
// null for everyone, `visibleRepIds()` returned an empty list, and managers saw
// nothing on the DCR, visits, expenses, orders, samples and tour-plan lists.
//
// What is under test is the ordering and the guards: a manager can only be
// linked once both people have local ids, roles can only be derived once the
// links exist, and neither may run on a roster that came back short.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    hrmsSyncRun: { create: vi.fn(), update: vi.fn() },
    hrmsIntegration: { update: vi.fn() },
  },
}));

// The URL check and the add-on are tested in services/hrms-bridge.test.ts and
// lib/public-url.test.ts; here the HRMS is a public test double that is switched on.
vi.mock("../services/hrms-bridge.js", () => ({ externalHrmsAllowed: vi.fn(async () => true), hrmsFetch: (url: string, init: RequestInit) => fetch(url, init) }));
vi.mock("../lib/public-url.js", async (orig) => ({ ...(await orig<object>()), assertPublicUrl: vi.fn(async (u: string) => new URL(u)) }));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
// Access-state comparisons have their own database contract tests.
vi.mock('../services/hrms-access-revision.js', () => ({
  withHrmsAccessRevision: (_tenant: string, _dryRun: boolean, task: () => Promise<unknown>) => task(),
}));

const { syncHrmsTenant } = await import("./integrations.js");

/** One HRMS employee, as the widened integration feed returns them. */
const emp = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `Person ${id}`,
  email: `${id}@example.com`,
  phone: null,
  designation: "Territory Business Manager",
  employee_id: `MG${id.toUpperCase()}`,
  department_id: "sm",
  department_name: "Sales & Marketing",
  division_id: "pharma",
  division_name: "Pharma",
  grade_id: null,
  grade_level: 3,
  joining_date: "2024-01-01",
  termination_date: null,
  updated_at: "2026-09-01T00:00:00.000Z",
  reporting_manager_id: null,
  status: "active",
  roles: ["employee"],
  privileges: [],
  ...over,
});

function feed(employees: unknown[]) {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ employees }),
  }) as unknown as typeof fetch;
}

const cfg = (over: Record<string, unknown> = {}) => ({
  baseUrl: "https://hrms.example.com",
  apiKey: "hrms_test",
  fieldMappings: {},
  onboardDepartmentIds: ["sm"],
  onboardDivisionIds: [],
  roleExceptions: {},
  lastSyncCount: null as number | null,
  ...over,
});

/** Every user.update call, as { id, data }. */
const updates = () =>
  prismaMock.user.update.mock.calls.map((c: any) => ({
    id: c[0].where.id,
    data: c[0].data,
  }));

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.hrmsSyncRun.create.mockResolvedValue({ id: "run-1" });
  prismaMock.hrmsSyncRun.update.mockResolvedValue({});
  prismaMock.hrmsIntegration.update.mockResolvedValue({});
  prismaMock.user.findMany.mockResolvedValue([]);
  prismaMock.user.update.mockResolvedValue({});
  let n = 0;
  prismaMock.user.create.mockImplementation(async () => ({ id: `local-${++n}` }));
});

describe("building the reporting line", () => {
  it("links a rep to their manager, both created in the same run", async () => {
    // The heart of it. HRMS ids are not our ids and the manager may not exist
    // locally until this very run, so the link cannot be written in the pass
    // that creates people — it needs a second pass over known local ids.
    feed([emp("mgr"), emp("rep", { reporting_manager_id: "mgr" })]);

    await syncHrmsTenant("t1", cfg());

    const link = updates().find((u) => "managerId" in u.data);
    expect(link).toBeDefined();
    expect(link!.data.managerId).toBe("local-1"); // the manager's local id
    expect(link!.id).toBe("local-2"); // written onto the rep
  });

  it("routes past a manager who is not onboarded", async () => {
    // A rep reporting through someone in a department this tenant does not
    // onboard still needs an approver.
    feed([
      emp("head", { department_id: "sm" }),
      emp("fin", { department_id: "finance", reporting_manager_id: "head" }),
      emp("rep", { department_id: "sm", reporting_manager_id: "fin" }),
    ]);

    await syncHrmsTenant("t1", cfg());

    const link = updates().find((u) => u.data.managerId != null);
    expect(link!.data.managerId).toBe("local-1"); // head, not the finance manager
  });

  it("leaves the top of the chain unmanaged rather than inventing one", async () => {
    feed([emp("head")]);

    await syncHrmsTenant("t1", cfg());

    // Nothing to relink: null was already null.
    expect(updates().some((u) => u.data.managerId)).toBe(false);
  });
});

describe("roles follow the graph", () => {
  it("makes somebody with a report a manager and the report an MR", async () => {
    feed([emp("mgr"), emp("rep", { reporting_manager_id: "mgr" })]);

    await syncHrmsTenant("t1", cfg());

    const created = prismaMock.user.create.mock.calls.map((c: any) => c[0].data);
    expect(created.find((d) => d.hrmsEmployeeId === "mgr").role).toBe("manager");
    expect(created.find((d) => d.hrmsEmployeeId === "rep").role).toBe("mr");
  });

  it("never demotes an existing administrator", async () => {
    // Adopting a local admin whose email matches an onboarded employee would
    // otherwise make them an MR on the first sync — and strip access to the very
    // screen where the exception preventing it is configured.
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-admin",
        email: "boss@example.com",
        hrmsEmployeeId: "boss",
        managerId: null,
        role: "admin",
        accountStatus: "ACTIVE",
      },
    ]);
    feed([emp("boss", { email: "boss@example.com" })]);

    await syncHrmsTenant("t1", cfg());

    expect(updates().some((u) => u.data.role === "mr")).toBe(false);
  });

  it("still lets an exception set the role explicitly", async () => {
    feed([emp("md", { email: "md@example.com", department_id: "exec" })]);

    await syncHrmsTenant(
      "t1",
      cfg({ roleExceptions: { "md@example.com": "admin" } }),
    );

    const created = prismaMock.user.create.mock.calls.map((c: any) => c[0].data);
    expect(created[0].role).toBe("admin");
    // …and being named as an exception is itself what puts them in scope, even
    // though their department is not onboarded.
    expect(created[0].hrmsEmployeeId).toBe("md");
  });
});

describe("refusing to act on a bad feed", () => {
  it("does not update employees when the Headquarters catalogue fails", async () => {
    global.fetch = vi.fn().mockImplementation(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/headquarters")) {
        return { ok: false, status: 503, text: async () => "catalogue unavailable" };
      }
      return { ok: true, json: async () => ({ employees: [emp("a")] }) };
    }) as unknown as typeof fetch;

    await expect(syncHrmsTenant("t1", cfg())).rejects.toThrow(/Headquarters returned HTTP 503/);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("refuses a roster that lost most of the company", async () => {
    feed([emp("a")]);

    await expect(syncHrmsTenant("t1", cfg({ lastSyncCount: 100 }))).rejects.toThrow(
      /Refused/,
    );

    // Nothing written. A truncated response must not lock out a company.
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("records the refusal against the run rather than failing silently", async () => {
    feed([emp("a")]);

    await syncHrmsTenant("t1", cfg({ lastSyncCount: 100 })).catch(() => {});

    const run = prismaMock.hrmsSyncRun.update.mock.calls.at(-1)![0].data;
    expect(run.status).toBe("refused");
    expect(run.error).toMatch(/Refused/);
  });
});

describe("withdrawing access", () => {
  it("does not create an Avenza account for a historical inactive employee", async () => {
    feed([emp("gone", { status: "terminated" })]);

    const result = await syncHrmsTenant("t1", cfg());

    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(result.created).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it("locks an already-linked employee HRMS no longer reports as active", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-gone",
        email: "gone@example.com",
        hrmsEmployeeId: "gone",
        managerId: null,
        role: "mr",
        accountStatus: "ACTIVE",
        complianceStatus: "CLEAR",
        hrmsStatus: "active",
        currentCaseId: null,
      },
    ]);
    feed([emp("gone", { status: "terminated" })]);

    await syncHrmsTenant("t1", cfg());

    const locked = updates().find((u) => u.id === "u-gone");
    expect(locked?.data.accountStatus).toBe("LOCKED");
    expect(locked?.data.hrmsStatus).toBe("terminated");
  });

  it("does not let an inactive HRMS row claim a same-email local account", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-local",
        email: "gone@example.com",
        hrmsEmployeeId: null,
        managerId: null,
        role: "admin",
        accountStatus: "ACTIVE",
        complianceStatus: "CLEAR",
        hrmsStatus: null,
        currentCaseId: null,
      },
    ]);
    feed([emp("gone", { status: "inactive" })]);

    await syncHrmsTenant("t1", cfg());

    expect(prismaMock.user.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "u-local" } }),
    );
  });

  it("locks somebody who dropped out of the onboarded scope", async () => {
    // They moved to a department this tenant does not onboard. They are absent
    // from this run's scope but were onboarded before, so access should stop.
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-old",
        email: "old@example.com",
        hrmsEmployeeId: "old",
        managerId: null,
        role: "mr",
        accountStatus: "ACTIVE",
      },
    ]);
    feed([emp("still-here")]);

    await syncHrmsTenant("t1", cfg());

    const lock = updates().find((u) => u.id === "u-old");
    expect(lock?.data.accountStatus).toBe("LOCKED");
  });

  it("leaves a local, non-HRMS account alone", async () => {
    // Local admins have no HRMS id and must not be swept up by a sync that
    // simply does not know about them.
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: "u-local",
        email: "local@example.com",
        hrmsEmployeeId: null,
        managerId: null,
        role: "admin",
        accountStatus: "ACTIVE",
      },
    ]);
    feed([emp("a")]);

    await syncHrmsTenant("t1", cfg());

    expect(updates().some((u) => u.id === "u-local")).toBe(false);
  });
});

describe("a dry run", () => {
  it("reports what would change without writing anything", async () => {
    // What an administrator runs before the first real sync of a live tenant.
    feed([emp("mgr"), emp("rep", { reporting_manager_id: "mgr" })]);

    const result = await syncHrmsTenant("t1", cfg(), { dryRun: true });

    expect(result.created).toBe(2);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("does not stamp lastSyncAt, so it cannot satisfy the schedule", async () => {
    feed([emp("a")]);

    await syncHrmsTenant("t1", cfg(), { dryRun: true });

    const data = prismaMock.hrmsIntegration.update.mock.calls.at(-1)![0].data;
    expect(data.lastSyncAt).toBeUndefined();
  });
});

describe("asking HRMS for the whole roster", () => {
  it("requests leavers, which the org chart deliberately does not", async () => {
    feed([emp("a")]);

    await syncHrmsTenant("t1", cfg());

    const url = (global.fetch as unknown as { mock: { calls: any[][] } }).mock.calls[0]![0];
    // Without this the feed returns active employees only, and somebody leaving
    // is indistinguishable from a response that came back short.
    expect(String(url)).toContain("includeInactive=true");
  });
});
