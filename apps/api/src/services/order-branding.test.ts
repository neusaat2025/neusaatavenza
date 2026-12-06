import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { normalizeOrderLogo, OrderDocumentSettings, orderDocumentHeader } from "./order-branding.service.js";

describe("order document identity", () => {
  it("keeps old tenants usable and never invents tax identifiers", () => {
    expect(orderDocumentHeader({ name: "Tenant Ltd", settings: {} })).toMatchObject({ companyName: "Tenant Ltd", address: "", gstin: "", cin: "" });
    expect(orderDocumentHeader({ name: "Tenant Ltd", settings: { branding: { title: "Brand" } } }).companyName).toBe("Brand");
  });
  it("preserves an explicitly blank company name", () => {
    expect(orderDocumentHeader({
      name: "Neusaat Avenza",
      settings: { branding: { title: "Neusaat Avenza" }, orderDocument: { companyName: "" } },
    }).companyName).toBe("");
  });
  it("captures independent copies instead of a mutable settings reference", () => {
    const settings = { orderDocument: { companyName: "Company Ltd", address: "Old street", logoDataUrl: "data:image/png;base64,old" } };
    const frozen = orderDocumentHeader({ settings });
    settings.orderDocument.address = "New street"; settings.orderDocument.logoDataUrl = "replacement";
    expect(frozen.address).toBe("Old street"); expect(frozen.logoDataUrl).toBe("data:image/png;base64,old");
  });
  it("validates optional identifiers and normalizes their casing", () => {
    expect(OrderDocumentSettings.parse({ gstin: "29aabcu9603r1zm", cin: "u12345tn2020ptc123456" })).toMatchObject({ gstin: "29AABCU9603R1ZM", cin: "U12345TN2020PTC123456" });
    expect(OrderDocumentSettings.safeParse({ gstin: "wrong" }).success).toBe(false);
    expect(OrderDocumentSettings.safeParse({ cin: "wrong" }).success).toBe(false);
    expect(OrderDocumentSettings.safeParse({ email: "wrong" }).success).toBe(false);
    expect(OrderDocumentSettings.safeParse({}).success).toBe(true);
  });
  it("re-encodes and bounds raster logos; rejects arbitrary content and huge inputs", async () => {
    const original = await sharp({ create: { width: 1200, height: 300, channels: 4, background: '#008080' } }).webp().toBuffer();
    const logo = await normalizeOrderLogo(original);
    const metadata = await sharp(Buffer.from(logo.slice(22), 'base64')).metadata();
    expect(metadata).toMatchObject({ format: 'png', width: 600, height: 150 });
    await expect(normalizeOrderLogo(Buffer.from('<svg/>'))).rejects.toThrow();
    await expect(normalizeOrderLogo(Buffer.alloc(2 * 1024 * 1024 + 1))).rejects.toThrow();
    await expect(normalizeOrderLogo(Buffer.from('https://internal.example/logo'))).rejects.toThrow();
  });
});
