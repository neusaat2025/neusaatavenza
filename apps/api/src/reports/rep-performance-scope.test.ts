/**
 * The performance scorecard reads visits and DCRs (keyed `repId`) and field
 * days (keyed `mrId`). A manager's run used to put `repId` on the field-day
 * query, which Prisma refuses, so the report failed for every manager.
 */
import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock("../db.js", () => {
  const model = (name: string) => ({ findMany: vi.fn(async (args: { where: unknown }) => { calls[name] = args.where; return []; }) });
  return { prisma: { visit: model("visit"), fieldDaySession: model("fieldDaySession"), dcr: model("dcr"), user: model("user"), expense: model("expense") } };
});

const { buildContext } = await import("./runner.js");
const { repPerformanceScorecard } = await import("./definitions/field-force.js");

describe("rep performance scorecard for a manager", () => {
  it("scopes field days by mrId and the rest by repId, always inside the tenant", async () => {
    const manager = { sub: "m1", tenantId: "t1", role: "manager" as const };
    const scope = { unrestricted: false, selfOnly: false, repIds: ["r1", "r2"], territoryIds: [] };
    const ctx = buildContext(manager, scope, repPerformanceScorecard, { from: new Date("2026-12-01"), to: new Date("2027-01-01") }, { repIds: ["r1", "r2"], territoryIds: null });
    await repPerformanceScorecard.run(ctx);

    const text = (v: unknown) => JSON.stringify(v);
    expect(calls.fieldDaySession).toMatchObject({ tenantId: "t1" });
    expect(text(calls.fieldDaySession)).toContain('"mrId":{"in":["r1","r2"]}');
    expect(text(calls.fieldDaySession)).not.toContain("repId");
    expect(text(calls.visit)).toContain('"repId":{"in":["r1","r2"]}');
    expect(text(calls.dcr)).toContain('"repId":{"in":["r1","r2"]}');
  });
});
