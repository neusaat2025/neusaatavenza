// A company shows its own name and logo in its workspace; the product is always
// "Neusaat Avenza" (sign-in, browser tab, app name, subtitle).
import { describe, expect, it } from "vitest";
import { companyBranding } from "./company-branding.js";

describe("companyBranding", () => {
  it("uses the company's display name and logo, and the product's own names", () => {
    expect(companyBranding({ name: "Acme Pharma" }, { branding: { title: "Acme Healthcare", appName: "AcmeApp", subtitle: "Our suite", browserTitle: "ACME", iconText: "XX" } }, "https://cdn/x.png")).toEqual({
      appName: "Neusaat Avenza", title: "Acme Healthcare", subtitle: "Field intelligence suite", browserTitle: "Neusaat Avenza", iconText: "AH", iconUrl: "https://cdn/x.png",
    });
  });

  it("falls back to the company's registered name", () => {
    expect(companyBranding({ name: "Demo Pharma" }, {}, "")).toMatchObject({ title: "Demo Pharma", iconText: "DP", iconUrl: "" });
    expect(companyBranding({ name: "Demo Pharma" }, { branding: { title: "   " } }, "").title).toBe("Demo Pharma");
    expect(companyBranding(null, null, "").title).toBe("Workspace");
  });

  it("keeps the display name short", () => {
    expect(companyBranding({ name: "X" }, { branding: { title: "A".repeat(200) } }, "").title).toHaveLength(60);
    expect(companyBranding({ name: "Single" }, {}, "").iconText).toBe("S");
  });
});

describe("normalizeBrandIcon", () => {
  it("accepts PNG, JPG and WebP by their content and stores a square-fitting PNG", async () => {
    const sharp = (await import("sharp")).default;
    const { normalizeBrandIcon } = await import("./company-branding.js");
    for (const format of ["png", "jpeg", "webp"] as const) {
      const input = await sharp({ create: { width: 800, height: 400, channels: 3, background: "#0a7" } })[format]().toBuffer();
      const out = await normalizeBrandIcon(input);
      const meta = await sharp(out).metadata();
      expect(meta.format, format).toBe("png");
      expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(256);
    }
  });

  it("refuses SVG, other files and anything over 2 MB", async () => {
    const { normalizeBrandIcon } = await import("./company-branding.js");
    await expect(normalizeBrandIcon(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).rejects.toThrow(/PNG, JPG or WebP/);
    await expect(normalizeBrandIcon(Buffer.from("not an image"))).rejects.toThrow(/PNG, JPG or WebP/);
    await expect(normalizeBrandIcon(Buffer.alloc(2 * 1024 * 1024 + 1))).rejects.toThrow(/2 MB/);
  });
});
