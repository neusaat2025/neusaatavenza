import { expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));
const { demoCompanyEnabled } = await import("./demo-reset.worker.js");

it("runs only where DEMO_COMPANY=1", () => {
  expect(demoCompanyEnabled({ DEMO_COMPANY: "1" })).toBe(true);
  expect(demoCompanyEnabled({})).toBe(false);
  expect(demoCompanyEnabled({ DEMO_COMPANY: "0" })).toBe(false);
  expect(demoCompanyEnabled({ DEMO_COMPANY: "true" })).toBe(false);
});
