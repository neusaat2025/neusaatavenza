/**
 * What a company's people see as its branding (owner's decision, 2026-12-07):
 * its own display name and logo in the workspace header (web sidebar, mobile
 * menu) and on order documents. The product itself is always Neusaat Avenza:
 * the app name, the subtitle and the browser-tab title are not the company's
 * to change. Older stored values for those fields are ignored.
 */
export const PRODUCT_BRANDING = {
  appName: "Neusaat Avenza",
  subtitle: "Field intelligence suite",
  browserTitle: "Neusaat Avenza",
} as const;

const MAX_TITLE = 60;

function initials(title: string): string {
  return title.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "NA";
}

export function companyBranding(tenant: { name: string } | null, settings: unknown, iconUrl: string) {
  const root = settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
  const branding = root.branding && typeof root.branding === "object" ? (root.branding as Record<string, unknown>) : {};
  const stored = typeof branding.title === "string" ? branding.title.trim() : "";
  const title = (stored || tenant?.name || "Workspace").slice(0, MAX_TITLE);
  return { ...PRODUCT_BRANDING, title, iconText: initials(title), iconUrl };
}

/**
 * A company logo as uploaded: PNG, JPG or WebP by its content (not the name or
 * the type the browser claims), at most 2 MB, re-encoded as a PNG that fits
 * 256 × 256. SVG is refused: it can carry scripts.
 */
export async function normalizeBrandIcon(input: Buffer): Promise<Buffer> {
  if (!input.length || input.length > 2 * 1024 * 1024) throw new Error("The logo must be at most 2 MB.");
  const sharp = (await import("sharp")).default;
  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: 16_000_000, animated: false }).metadata()).format;
  } catch {
    format = undefined;
  }
  if (!["png", "jpeg", "webp"].includes(format ?? "")) throw new Error("Use a PNG, JPG or WebP logo.");
  return sharp(input, { limitInputPixels: 16_000_000, animated: false }).rotate()
    .resize({ width: 256, height: 256, fit: "inside", withoutEnlargement: true }).png().toBuffer();
}
