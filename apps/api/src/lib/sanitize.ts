import sanitizeHtml from "sanitize-html";

/**
 * Phase 6 — input sanitization.
 *
 * Strips HTML/JS from free-text fields supplied by users (notes, DCR text,
 * doctor remarks, etc.) to defend against stored XSS in the web dashboard.
 * Schema-validated identifiers (IDs, emails, enums) do not need this.
 */
export function sanitizeText(input: unknown): string {
  if (typeof input !== "string") return "";
  return sanitizeHtml(input, {
    allowedTags: [],
    allowedAttributes: {},
    disallowedTagsMode: "discard",
  }).trim();
}

export function sanitizeOptional(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  const out = sanitizeText(input);
  return out.length === 0 ? undefined : out;
}
