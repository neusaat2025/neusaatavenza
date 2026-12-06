import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("./order-workflow.service.js", () => ({ json: (v: unknown) => v, orderFail: (statusCode: number, message: string) => { throw Object.assign(new Error(message), { statusCode }); } }));
import { bookingPages, bookingPdf, bookingPng, orderDocumentCompanyName, type BookingDocument } from "./order-documents.service.js";
const snapshot: BookingDocument = {
  id: "order-reference", orderNumber: "MGSO26090001", revision: 1, company: "Avenza", confirmedAt: "2026-09-19T12:00:00Z",
  customer: { name: "Dr A Kumar", type: "doctor", address: "Clinic Road, Chennai" },
  stockist: { name: "Apex Distributors", phone: "9876543210" }, repName: "Rep One", totalValue: 100, totalGst: 12,
  items: [{ product: { name: "Catalogue product", packSize: 10 }, quantity: 2, freeQty: 1, ptr: 50, discount: 0, schemeDiscount: 0, cgst: 6, sgst: 6 }],
  customLines: [{ name: "Special formulation", pack: "Box", quantity: 4, manufacturer: "Requested manufacturer" }],
};
describe("immutable booking document rendering", () => {
  it('renders frozen presentation and per-bottle rates, not pack-content multiples', () => {
    const copy = structuredClone(snapshot);
    copy.items[0] = { ...copy.items[0]!, quantity: 3, ptr: 80, freeQty: 0, unitSnapshot: { quantityUnit: 'bottle', contentQuantity: 100, contentUnit: 'ml', unitVersion: 1 } };
    const text = bookingPages(copy).flat().join(' ');
    expect(text).toContain('3 bottles');
    expect(text).toContain('100 ml per bottle');
    expect(text).toContain('per bottle');
    expect(text).not.toContain('300 bottles');
  });
  it("keeps unquoted products separate from the priced subtotal", () => {
    const text = bookingPages(snapshot).flat().join(" ");
    expect(text).toContain("To be confirmed by stockist");
    expect(text).toContain("not the complete order value");
    expect(text).toContain("not a tax invoice");
    expect(text).toContain("Qty 2 units + 1 unit free");
    expect(text).toContain("MGSO26090001");
    expect(text).toContain("Amount INR 112.00");
    expect(text).toContain("INR 100.00");
    expect(text).not.toContain("INR 0.00");
  });
  it("paginates long orders and long addresses without dropping lines", () => {
    const copy = structuredClone(snapshot); copy.customer.address = "Long address ".repeat(80);
    copy.customLines = Array.from({ length: 200 }, (_, i) => ({ name: "Line " + i, pack: "Box", quantity: 1 }));
    const pages = bookingPages(copy);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every(p => p.length <= 42)).toBe(true);
    expect(pages.flat().join(" ")).toContain("Line 199");
    expect(copy.customLines).toHaveLength(200);
  });
  it("cancellation is conspicuous without rewriting the confirmation snapshot", () => {
    const text = bookingPages({ ...snapshot, cancelled: true, cancellationReason: "Replaced order" }).flat().join(" ");
    expect(text).toContain("CANCELLED - DO NOT FULFIL"); expect(snapshot.cancelled).toBeUndefined();
  });
  it("renders actual PDF and readable full-size PNG files from the same content", async () => {
    const pdf = await bookingPdf(snapshot); expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    const png = await bookingPng(snapshot, 1);
    expect(await sharp(png).metadata()).toMatchObject({ format: "png", width: 1190, height: 1684 });
    await expect(bookingPng(snapshot, 99)).rejects.toMatchObject({ statusCode: 404 });
  });
  it("prints the frozen legal header and logo on every page with safe pagination", async () => {
    const logo = await sharp({ create: { width: 300, height: 80, channels: 4, background: '#008080' } }).png().toBuffer();
    const copy = { ...snapshot, orderHeader: { companyName: 'Example Pharmaceuticals Private Limited', address: '123 Clinic Road, Chennai, Tamil Nadu 600001', gstin: '29AABCU9603R1ZM', cin: 'U12345TN2020PTC123456', phone: '9876543210', email: 'orders@example.com', website: 'example.com', logoDataUrl: `data:image/png;base64,${logo.toString('base64')}` }, customLines: Array.from({ length: 100 }, (_, i) => ({ name: `Custom ${i}`, pack: 'Box', quantity: 2 })) };
    const pages = bookingPages(copy);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.length).toBeLessThanOrEqual(38);
      expect(page.join(' ')).toContain('GSTIN: 29AABCU9603R1ZM');
      expect(page.join(' ')).toContain('CIN: U12345TN2020PTC123456');
      expect(page.join(' ')).toContain('123 Clinic Road');
    }
    const pdf = await bookingPdf(copy);
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(pages.length);
    const png = await bookingPng(copy, 1);
    expect(await sharp(png).metadata()).toMatchObject({ width: 1190, height: 1684 });
  });
  it("does not restore the tenant name when the frozen company name is explicitly blank", () => {
    const copy: BookingDocument = {
      ...snapshot,
      orderHeader: {
        companyName: "",
        address: "123 Clinic Road",
        gstin: "",
        cin: "",
        phone: "",
        email: "",
        website: "",
      },
    };
    const rendered = bookingPages(copy).flat();
    expect(orderDocumentCompanyName(copy)).toBe("");
    expect(rendered).not.toContain(snapshot.company);
    expect(rendered).toContain("123 Clinic Road");
  });
});
