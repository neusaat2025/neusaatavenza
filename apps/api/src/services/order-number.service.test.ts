import { describe, expect, it, vi } from "vitest";
import { allocatePrimaryOrderNumber, allocateSecondaryOrderNumber, legacyOrderReference, legacySecondaryOrderReference } from "./order-number.service.js";

function db(settings: Record<string, unknown> = {}) {
  let counter = 0;
  return {
    tenant: { findUnique: vi.fn(async () => ({ settings })) },
    codeSequence: {
      upsert: vi.fn(async ({ where }: any) => ({
        entity: where.tenantId_entity.entity,
        counter: ++counter,
      })),
    },
  } as any;
}

describe("primary order business numbers", () => {
  it("uses the tenant-calendar year/month and a four-digit sequence", async () => {
    const tx = db({ timezone: "Asia/Kolkata", codePrefix: "MG" });
    const at = new Date("2026-08-31T19:15:00.000Z"); // 1 September in India
    expect(await allocatePrimaryOrderNumber(tx, "tenant", at)).toBe("MG26090001");
    expect(await allocatePrimaryOrderNumber(tx, "tenant", at)).toBe("MG26090002");
  });

  it("sanitizes the configured prefix and falls back for historical rows", async () => {
    expect(await allocatePrimaryOrderNumber(db({ codePrefix: " av-1 " }), "tenant", new Date("2026-09-10T00:00:00Z")))
      .toBe("AV26090001");
    expect(legacyOrderReference("cuidabcdefgh12345678")).toBe("ORD-12345678");
    expect(legacySecondaryOrderReference("cuidabcdefgh12345678")).toBe("SO-12345678");
  });

  it("uses an independent monthly sequence for secondary orders", async () => {
    const tx = db({ timezone: "Asia/Kolkata", codePrefix: "MG" });
    const at = new Date("2026-09-23T10:00:00.000Z");
    expect(await allocateSecondaryOrderNumber(tx, "tenant", at)).toBe("MGSO26090001");
    expect(await allocateSecondaryOrderNumber(tx, "tenant", at)).toBe("MGSO26090002");
  });
});
