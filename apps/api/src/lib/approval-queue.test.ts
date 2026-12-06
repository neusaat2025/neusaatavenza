// "Waiting on you" on the manager home must count the same claims the
// "Needs my review" list shows. It counted every pending claim in the team,
// including claims waiting on someone else (a later approval stage) and the
// manager's own claims, so the tile said 6 while the list was empty.
import { describe, expect, it } from "vitest";
import { pendingExpenseQueueWhere } from "./approval-queue.js";

describe("pendingExpenseQueueWhere", () => {
  it("counts only claims addressed to the manager, not their own", () => {
    expect(pendingExpenseQueueWhere({ sub: "mgr-1", role: "manager" }, { repId: { in: ["r1"] } })).toEqual({
      status: "pending",
      currentApproverId: "mgr-1",
      repId: { not: "mgr-1" },
    });
  });

  it("keeps the team scope for admins, who can decide any pending claim", () => {
    expect(pendingExpenseQueueWhere({ sub: "a1", role: "admin" }, { repId: { in: ["r1"] } })).toEqual({
      status: "pending",
      repId: { in: ["r1"] },
    });
    expect(pendingExpenseQueueWhere({ sub: "s1", role: "super_admin" }, {})).toEqual({ status: "pending" });
  });
});
