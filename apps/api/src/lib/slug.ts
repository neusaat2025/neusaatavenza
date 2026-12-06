import { prisma } from "../db.js";

export function toSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 48);
}

export async function uniqueSlug(base: string): Promise<string> {
  const cleaned = base || `tenant-${Date.now()}`;
  let candidate = cleaned;
  for (let i = 0; i < 8; i++) {
    const exists = await prisma.tenant.findUnique({ where: { slug: candidate } });
    if (!exists) return candidate;
    candidate = `${cleaned}-${Math.random().toString(36).slice(2, 6)}`;
  }
  return `${cleaned}-${Date.now().toString(36)}`;
}

/** Client-code prefix (2 to 6 letters) from an organisation name, e.g. "Apex Pharma" -> "AP". */
export function derivePrefix(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z\s]/g, " ").split(/\s+/).filter(Boolean);
  const initials = words.map((w) => w[0]).join("");
  if (initials.length >= 2) return initials.slice(0, 4);
  const first = words[0] ?? "";
  return first.length >= 2 ? first.slice(0, 3) : "AV";
}
