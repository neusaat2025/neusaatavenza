import type { FastifyPluginAsync } from "fastify";
import { getObjectStream, isPublicKey, storageConfig } from "../lib/storage.js";

/**
 * Serves stored assets through the API instead of linking straight at object
 * storage. Storage (MinIO) is only reachable on the internal Docker network,
 * so a URL pointing at it is unreachable from a browser.
 *
 * Only branding/catalogue assets are exposed here, and without auth on
 * purpose: the brand icon renders on the login page and as the favicon,
 * before any token exists. Sensitive files (receipts, learning material,
 * detailing assets) are deliberately excluded and served by their own
 * auth-gated routes.
 *
 * URLs are produced by `uploadFile()` as `${STORAGE_PUBLIC_URL}/${bucket}/${key}`,
 * so point STORAGE_PUBLIC_URL at this prefix (e.g. https://api.example.com/api/v1/files).
 */
/** For any stored file the API serves: shown, never run. */
export const FILE_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";

export const fileRoutes: FastifyPluginAsync = async (app) => {
  app.get("/*", async (req, reply) => {
    const raw = (req.params as Record<string, string>)["*"] ?? "";
    if (!raw) return reply.code(404).send({ error: "Not found" });

    let path: string;
    try {
      path = decodeURIComponent(raw);
    } catch {
      return reply.code(400).send({ error: "bad_key" });
    }

    // Stored URLs include the bucket segment; accept it with or without.
    const bucketPrefix = `${storageConfig.bucket}/`;
    const key = path.startsWith(bucketPrefix) ? path.slice(bucketPrefix.length) : path;

    // Block traversal and anything outside the public asset prefixes.
    if (key.includes("..") || !isPublicKey(key)) {
      return reply.code(404).send({ error: "Not found" });
    }

    try {
      const { body, contentType, contentLength } = await getObjectStream(key);
      reply.header("Content-Type", contentType ?? "application/octet-stream");
      if (contentLength) reply.header("Content-Length", String(contentLength));
      reply.header("Cache-Control", "public, max-age=86400");
      // An uploaded SVG (or anything mislabelled as an image) opened directly
      // would otherwise run its script on the API's own origin, where it can
      // call the API with the visitor's cookies. Sandboxed, it only displays.
      reply.header("Content-Security-Policy", FILE_CSP);
      return reply.send(body);
    } catch {
      return reply.code(404).send({ error: "Not found" });
    }
  });
};
