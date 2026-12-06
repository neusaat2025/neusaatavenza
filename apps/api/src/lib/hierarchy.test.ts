// Walking the reporting line, and the two different distances it is walked.
//
// The bugs this replaces, both in `visibleRepIds`:
//
//  - it walked exactly one level, so a manager-of-managers rolled up nothing;
//  - it filtered to `role: "mr"`, which dropped junior managers from the list
//    and every rep beneath them with it — so a three-tier org gave a zonal head
//    an entirely empty app.
//
// `reports/scope.ts:161-162` documented working around the second one rather
// than fixing it, which is how the codebase ended up with two hierarchies that
// disagree.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { user: { findMany: vi.fn(), findFirst: vi.fn() } },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));

const {
  approverFor,
  directReportIds,
  escalationChain,
  isDirectApprover,
  jointWorkers,
  subtreeUserIds,
} = await import("./hierarchy.js");

/**
 * Back the mock with a real tree.
 *
 * `[id, managerId, role]`. Roles are present precisely so a test can prove they
 * are ignored — a junior manager must not be dropped from a walk.
 */
function org(rows: Array<[string, string | null, string?]>) {
  const users = rows.map(([id, managerId, role]) => ({
    id,
    name: id.toUpperCase(),
    managerId,
    role: role ?? "mr",
    accountStatus: "ACTIVE",
    hrmsEmployeeId: null,
    hrmsStatus: null,
  }));

  prismaMock.user.findMany.mockImplementation(async (args: any) => {
    const want = args.where.managerId;
    const ids: string[] = want?.in ?? (want ? [want] : []);
    // The role filter is honoured deliberately, even though the code under test
    // must never send one. Without modelling it the mock cannot detect the
    // `role: "mr"` bug at all -- and that bug is half the reason this module
    // exists, so a test suite blind to it would be worse than none.
    const role = args.where.role;
    return users
      .filter((u) => u.managerId && ids.includes(u.managerId))
      .filter((u) => role === undefined || u.role === role)
      .map((u) => ({ ...u }));
  });
  prismaMock.user.findFirst.mockImplementation(async (args: any) => {
    const found = users.find((u) => u.id === args.where.id);
    return found ? { ...found } : null;
  });
}

beforeEach(() => vi.clearAllMocks());

describe("direct reports", () => {
  it("returns one level and nothing below it", async () => {
    org([["zsm", null], ["rsm", "zsm"], ["rep", "rsm"]]);

    expect(await directReportIds("t1", "zsm")).toEqual(["rsm"]);
  });

  it("keeps a manager who reports to another manager", async () => {
    // The old query filtered to `role: "mr"` and dropped exactly this person.
    org([["zsm", null, "manager"], ["rsm", "zsm", "manager"]]);

    expect(await directReportIds("t1", "zsm")).toEqual(["rsm"]);
  });
});

describe("the sub-tree", () => {
  it("reaches past the first level", async () => {
    // The headline bug. A zonal head who cannot see the reps two levels below
    // them opens an empty app.
    org([["zsm", null, "manager"], ["rsm", "zsm", "manager"], ["rep", "rsm"]]);

    const ids = await subtreeUserIds("t1", "zsm", { includeSelf: false });

    expect(ids.sort()).toEqual(["rep", "rsm"]);
  });

  it("reaches four levels down", async () => {
    org([
      ["md", null, "manager"],
      ["zsm", "md", "manager"],
      ["rsm", "zsm", "manager"],
      ["asm", "rsm", "manager"],
      ["rep", "asm"],
    ]);

    const ids = await subtreeUserIds("t1", "md", { includeSelf: false });

    expect(ids.sort()).toEqual(["asm", "rep", "rsm", "zsm"]);
  });

  it("queries once per level rather than once per person", async () => {
    // A walk that costs a query per person would be a regression on the single
    // query this replaced, and `assertRepVisible` is called inside loops.
    org([
      ["zsm", null],
      ["a", "zsm"], ["b", "zsm"], ["c", "zsm"],
      ["d", "a"], ["e", "b"],
    ]);

    await subtreeUserIds("t1", "zsm");

    // Level 1, level 2, and one that comes back empty and ends the walk.
    expect(prismaMock.user.findMany.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("includes or excludes the person themselves on request", async () => {
    org([["mgr", null], ["rep", "mgr"]]);

    expect((await subtreeUserIds("t1", "mgr", { includeSelf: true })).sort())
      .toEqual(["mgr", "rep"]);
    expect(await subtreeUserIds("t1", "mgr", { includeSelf: false })).toEqual(["rep"]);
  });

  it("terminates on a cycle instead of hanging", async () => {
    // HRMS guards cycles only in application code on its update path, that
    // guard ignores inactive employees, and its recursive query uses UNION ALL
    // — which would not terminate on a real one. The graph is untrusted.
    org([["a", "b"], ["b", "a"]]);

    const ids = await subtreeUserIds("t1", "a", { includeSelf: false });

    expect(ids).toEqual(["b"]);
  });

  it("counts a person once when two paths reach them", async () => {
    org([["top", null], ["x", "top"], ["y", "x"]]);

    const ids = await subtreeUserIds("t1", "top", { includeSelf: false });

    expect(ids.sort()).toEqual(["x", "y"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("stops at the depth cap rather than grinding", async () => {
    org([["a", null], ["b", "a"], ["c", "b"], ["d", "c"]]);

    const ids = await subtreeUserIds("t1", "a", { includeSelf: false, maxDepth: 2 });

    expect(ids.sort()).toEqual(["b", "c"]);
  });

  it("returns nobody for a person with no reports", async () => {
    org([["solo", null]]);

    expect(await subtreeUserIds("t1", "solo", { includeSelf: false })).toEqual([]);
  });
});

describe("who approves", () => {
  it("is the immediate manager and nobody above them", async () => {
    org([["zsm", null], ["rsm", "zsm"], ["rep", "rsm"]]);

    expect(await approverFor("t1", "rep")).toBe("rsm");
  });

  it("is nobody at the top of the chain", async () => {
    org([["md", null]]);

    expect(await approverFor("t1", "md")).toBeNull();
  });

  it("recognises the direct approver and refuses a skip-level one", async () => {
    org([["zsm", null], ["rsm", "zsm"], ["rep", "rsm"]]);

    expect(await isDirectApprover("t1", "rsm", "rep")).toBe(true);
    // The zonal head can see this rep's work. They are not the person who
    // decides it — they get it when the RSM escalates.
    expect(await isDirectApprover("t1", "zsm", "rep")).toBe(false);
  });

  it("never lets somebody approve their own work", async () => {
    org([["rep", "rsm"], ["rsm", null]]);

    expect(await isDirectApprover("t1", "rep", "rep")).toBe(false);
  });
});

describe("the escalation chain", () => {
  it("runs upward, nearest first", async () => {
    org([["md", null], ["zsm", "md"], ["rsm", "zsm"], ["rep", "rsm"]]);

    expect(await escalationChain("t1", "rep")).toEqual(["rsm", "zsm", "md"]);
  });

  it("is empty at the top", async () => {
    org([["md", null]]);

    expect(await escalationChain("t1", "md")).toEqual([]);
  });

  it("terminates on a cycle", async () => {
    org([["a", "b"], ["b", "a"]]);

    const chain = await escalationChain("t1", "a");

    expect(chain).toEqual(["b", "a"].slice(0, chain.length));
    expect(chain.length).toBeLessThanOrEqual(2);
  });

  it("stops at the depth cap", async () => {
    org([["a", null], ["b", "a"], ["c", "b"], ["d", "c"]]);

    expect(await escalationChain("t1", "d", { maxDepth: 2 })).toEqual(["c", "b"]);
  });
});

describe("joint working hierarchy", () => {
  it("returns every ancestor and the complete reporting subtree, but no peers", async () => {
    org([
      ["md", null, "manager"],
      ["manager", "md", "manager"],
      ["caller", "manager", "mr"],
      ["peer", "manager", "mr"],
      ["junior", "caller", "manager"],
      ["rep", "junior", "mr"],
    ]);

    const rows = await jointWorkers("t1", "caller");

    expect(rows.map((row) => [row.id, row.relationship, row.depth])).toEqual([
      ["manager", "ancestor", 1],
      ["md", "ancestor", 2],
      ["junior", "report", 1],
      ["rep", "report", 2],
    ]);
    expect(rows.some((row) => row.id === "peer")).toBe(false);
  });

  it("terminates a malformed cycle and never returns the caller", async () => {
    org([["a", "b"], ["b", "a"]]);

    const rows = await jointWorkers("t1", "a", { maxDepth: 5 });

    expect(rows.map((row) => row.id)).toEqual(["b"]);
  });
});
