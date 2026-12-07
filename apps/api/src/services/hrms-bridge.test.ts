// The external HRMS connection: only for companies the platform switched it on
// for, and its calls only ever go to public addresses.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { entitlements, guard } = vi.hoisted(() => ({ entitlements: vi.fn(), guard: vi.fn() }));
vi.mock("./entitlements/entitlements.service.js", () => ({ getTenantEntitlements: entitlements }));
vi.mock("../lib/public-url.js", async (orig) => ({ ...(await orig<object>()), assertPublicUrl: guard }));

const { externalHrmsAllowed, hrmsFetch } = await import("./hrms-bridge.js");

beforeEach(() => vi.clearAllMocks());

describe("externalHrmsAllowed", () => {
  it("follows the company's own add-on, never another company's", async () => {
    entitlements.mockImplementation(async (id: string) => ({ blockedModules: new Set(id === "with" ? [] : ["hrms_bridge"]) }));
    expect(await externalHrmsAllowed("with")).toBe(true);
    expect(await externalHrmsAllowed("without")).toBe(false);
    expect(entitlements).toHaveBeenCalledWith("without");
  });

  it("allows an install without plans (no entitlements)", async () => {
    entitlements.mockResolvedValue(null);
    expect(await externalHrmsAllowed("t1")).toBe(true);
  });
});

describe("hrmsFetch", () => {
  it("refuses an internal address without calling it", async () => {
    const { UnsafeUrlError } = await import("../lib/public-url.js");
    guard.mockRejectedValue(new UnsafeUrlError("The address must be on the public internet."));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(hrmsFetch("http://minio:9000/api/employees", {})).rejects.toThrow(/public internet/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("calls a public address and does not follow redirects", async () => {
    guard.mockResolvedValue(new URL("https://hr.example.org/api/employees"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    await hrmsFetch("https://hr.example.org/api/employees", { headers: { a: "b" } });
    expect(guard).toHaveBeenCalledWith("https://hr.example.org/api/employees", { allowHttp: true });
    expect(fetchSpy).toHaveBeenCalledWith("https://hr.example.org/api/employees", expect.objectContaining({ redirect: "error", headers: { a: "b" } }));
    fetchSpy.mockRestore();
  });
});
