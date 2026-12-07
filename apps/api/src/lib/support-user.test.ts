// The hidden "Neusaat Support" user must not appear in any list, count or
// lookup that is not about that exact user.
import { describe, expect, it, vi } from "vitest";
import { SUPPORT_ACCOUNT_STATUS, hideSupportUsers } from "./support-user.js";

const hidden = { accountStatus: { not: SUPPORT_ACCOUNT_STATUS } };

describe("hideSupportUsers", () => {
  it("adds the filter to ordinary lists and counts", () => {
    expect(hideSupportUsers({ where: { tenantId: "t1", role: "admin" } })).toEqual({ where: { AND: [{ tenantId: "t1", role: "admin" }, hidden] } });
    expect(hideSupportUsers({})).toEqual({ where: { AND: [{}, hidden] } });
    expect(hideSupportUsers(undefined)).toEqual({ where: { AND: [{}, hidden] } });
  });

  it("leaves lookups of a named user alone", () => {
    const byId = { where: { id: "u1", tenantId: "t1" } };
    expect(hideSupportUsers(byId)).toBe(byId);
    const byIds = { where: { id: { in: ["u1", "u2"] } } };
    expect(hideSupportUsers(byIds)).toBe(byIds);
  });

  it("still hides support when a query filters status another way", () => {
    expect(hideSupportUsers({ where: { tenantId: "t1", accountStatus: { not: "NO_SIGN_IN" } } }))
      .toEqual({ where: { AND: [{ tenantId: "t1", accountStatus: { not: "NO_SIGN_IN" } }, hidden] } });
  });

  it("leaves queries that ask for support users alone", () => {
    const own = { where: { tenantId: "t1", accountStatus: "SUPPORT" } };
    expect(hideSupportUsers(own)).toBe(own);
    const eq = { where: { tenantId: "t1", accountStatus: { equals: "SUPPORT" } } };
    expect(hideSupportUsers(eq)).toBe(eq);
  });

  it("keeps the rest of the arguments", () => {
    expect(hideSupportUsers({ where: { tenantId: "t1" }, select: { id: true }, take: 5 })).toEqual({ where: { AND: [{ tenantId: "t1" }, hidden] }, select: { id: true }, take: 5 });
  });
});

describe("support actions stay out of the company's audit log", () => {
  const isSupport = async (id: string | null | undefined) => id === "sup1";

  it("keeps only rows by real users", async () => {
    const { withoutSupportRows } = await import("./support-user.js");
    const rows = [{ userId: "u1", action: "a" }, { userId: "sup1", action: "b" }, { userId: null, action: "c" }];
    expect(await withoutSupportRows(rows, isSupport)).toEqual([{ userId: "u1", action: "a" }, { userId: null, action: "c" }]);
  });

  it("caches the lookup per user id", async () => {
    const { supportUserCheck } = await import("./support-user.js");
    const lookup = vi.fn(async (id: string) => id === "sup1");
    const check = supportUserCheck(lookup);
    expect(await check("sup1")).toBe(true);
    expect(await check("sup1")).toBe(true);
    expect(await check("u1")).toBe(false);
    expect(await check(null)).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
