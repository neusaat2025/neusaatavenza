import sharp from "sharp";
import { z } from "zod";

// Dedicated document settings, not the public login/header branding. Store a
// small decoded/re-encoded PNG so rendering never fetches arbitrary URLs and
// confirmed copies retain their original logo even after an administrator edits it.
export const OrderDocumentSettings = z.object({
  companyName: z.string().trim().max(120).default(""),
  address: z.string().trim().max(500).default(""),
  gstin: z.string().trim().toUpperCase().refine(v => !v || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v), "Enter a valid 15-character GSTIN, or leave it blank").default(""),
  cin: z.string().trim().toUpperCase().refine(v => !v || /^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/.test(v), "Enter a valid 21-character CIN, or leave it blank").default(""),
  phone: z.string().trim().max(60).default(""),
  email: z.union([z.string().trim().email().max(160), z.literal("")]).default(""),
  website: z.string().trim().max(160).default(""),
});
export type OrderDocumentHeader = z.infer<typeof OrderDocumentSettings> & { logoDataUrl?: string };
export function orderDocumentHeader(tenant: { name?: string; settings?: unknown } | null): OrderDocumentHeader {
  const settings = (tenant?.settings ?? {}) as Record<string, any>;
  const stored = settings.orderDocument ?? {};
  const fields = Object.fromEntries(Object.keys(OrderDocumentSettings.shape).map(key => [key, typeof stored[key] === "string" ? stored[key] : ""])) as z.infer<typeof OrderDocumentSettings>;
  // Fall back only for legacy tenants that have never saved this field. An
  // explicitly stored empty string means "do not print a company name" and
  // must survive a save/read round trip unchanged.
  const companyName = Object.prototype.hasOwnProperty.call(stored, "companyName")
    ? fields.companyName
    : settings.branding?.title || tenant?.name || "Order booking";
  return { ...fields, companyName, ...(typeof stored.logoDataUrl === "string" ? { logoDataUrl: stored.logoDataUrl } : {}) };
}
export async function normalizeOrderLogo(input: Buffer): Promise<string> {
  if (!input.length || input.length > 2 * 1024 * 1024) throw new Error("Logo must be at most 2 MB");
  const source = sharp(input, { limitInputPixels: 16_000_000, animated: false });
  const metadata = await source.metadata();
  if (!["png", "jpeg", "webp"].includes(metadata.format ?? "")) throw new Error("Use a PNG, JPG or WebP logo");
  const bytes = await source.rotate().resize({ width: 600, height: 180, fit: "inside", withoutEnlargement: true }).png().toBuffer();
  return `data:image/png;base64,${bytes.toString("base64")}`;
}
