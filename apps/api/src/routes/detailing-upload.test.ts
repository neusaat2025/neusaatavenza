// The detailing upload stored whatever the browser called the file, so an
// HTML file could be kept as text/html. The type now comes from the extension,
// from the same list the upload form offers.
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { describe, expect, it, vi } from "vitest";

const uploadFile = vi.hoisted(() => vi.fn(async () => "url"));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn() }));
vi.mock("../services/daily-dcr.service.js", () => ({ upsertDayDcr: vi.fn() }));
vi.mock("../lib/storage.js", () => ({ uploadFile, getObjectStream: vi.fn(), storageKeys: { detailingAsset: (_t: string, _id: string, ext: string) => `detailing/t1/x.${ext}` } }));

const { detailingRoutes } = await import("./detailing.js");

async function upload(filename: string, mimetype: string) {
  const app = Fastify();
  await app.register(multipart);
  app.decorate("authenticate", async () => {});
  app.decorate("requireRole", () => async () => {});
  app.decorate("requirePermission", () => async (req: any) => { req.user = { sub: "u1", tenantId: "t1", role: "admin" }; });
  await app.register(detailingRoutes, { prefix: "/detailing" });
  const boundary = "----b";
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimetype}\r\n\r\nhello\r\n--${boundary}--\r\n`;
  return app.inject({ method: "POST", url: "/detailing/upload", headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, payload: body });
}

describe("detailing upload", () => {
  it("refuses a file outside the form's list, whatever type the browser claims", async () => {
    for (const [name, type] of [["page.html", "text/html"], ["x.svg", "image/svg+xml"], ["deck.pdf.html", "application/pdf"], ["noext", "application/pdf"]] as const) {
      const res = await upload(name, type);
      expect(res.statusCode, name).toBe(400);
      expect(res.json().error).toBe("unsupported_type");
    }
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("stores an allowed file with the type of its extension, not the browser's", async () => {
    const res = await upload("Brochure.PDF", "text/html");
    expect(res.statusCode, res.body).toBe(200);
    expect(uploadFile).toHaveBeenCalledWith(expect.objectContaining({ key: "detailing/t1/x.pdf", contentType: "application/pdf" }));
  });
});
