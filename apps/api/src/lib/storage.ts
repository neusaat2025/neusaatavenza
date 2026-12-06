import { createReadStream, promises as fsp } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { getSignedUrl as awsGetSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * S3-compatible object storage wrapper around MinIO (local dev) or AWS S3
 * in production. All routes that accept uploads should funnel through here
 * so we never store binary blobs on the API host filesystem.
 *
 * Each setting accepts a `STORAGE_*` name or its `S3_*` alias, because
 * deployments use both conventions. Reading only one silently falls back to
 * the localhost defaults below, which surfaces much later as a per-request
 * `ECONNREFUSED 127.0.0.1:9000` — so the aliases are load-bearing, not sugar.
 *
 * Env (first match wins):
 *   STORAGE_ENDPOINT    | S3_ENDPOINT     http://localhost:9000
 *   STORAGE_ACCESS_KEY  | S3_ACCESS_KEY   minioadmin
 *   STORAGE_SECRET_KEY  | S3_SECRET_KEY   minioadmin
 *   STORAGE_REGION      | S3_REGION       us-east-1  (MinIO ignores it, SDK requires it)
 *   STORAGE_BUCKET      | S3_BUCKET       pharmarep
 *   STORAGE_FORCE_PATH  | S3_FORCE_PATH   true       (required for MinIO)
 *   STORAGE_PUBLIC_URL  | S3_PUBLIC_URL   <endpoint> (base for stored asset URLs)
 */

/** First non-empty value among the given env names. */
function envAny(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value && value.trim()) return value.trim();
  }
  return undefined;
}

const endpoint = envAny("STORAGE_ENDPOINT", "S3_ENDPOINT") ?? "http://localhost:9000";
const region = envAny("STORAGE_REGION", "S3_REGION") ?? "us-east-1";
const accessKeyId = envAny("STORAGE_ACCESS_KEY", "S3_ACCESS_KEY") ?? "minioadmin";
const secretAccessKey = envAny("STORAGE_SECRET_KEY", "S3_SECRET_KEY") ?? "minioadmin";
const bucket = envAny("STORAGE_BUCKET", "S3_BUCKET") ?? "pharmarep";
const forcePathStyle = (envAny("STORAGE_FORCE_PATH", "S3_FORCE_PATH") ?? "true").toLowerCase() === "true";
const publicBase = (envAny("STORAGE_PUBLIC_URL", "S3_PUBLIC_URL") ?? endpoint).replace(/\/$/, "");

/**
 * Key prefixes safe to serve without authentication through GET /files/*.
 * These are branding/catalogue assets already visible pre-login (the brand
 * icon renders on the login page). Everything else — receipts, learning
 * material, detailing assets — must go through its own auth-gated route.
 */
export const PUBLIC_KEY_PREFIXES = ["branding/", "products/", "avatars/"] as const;

export function isPublicKey(key: string): boolean {
  return PUBLIC_KEY_PREFIXES.some((p) => key.startsWith(p));
}

/**
 * Recover the object key from a URL that `uploadFile()` produced.
 *
 * Matches on the bucket segment rather than the whole prefix so rows written
 * under an earlier STORAGE_PUBLIC_URL (or none at all) still resolve. Same
 * approach as `keyFromReceiptUrl` in routes/expenses.ts.
 */
export function keyFromStoredUrl(storedUrl: string): string | null {
  const marker = `/${bucket}/`;
  const at = storedUrl.indexOf(marker);
  if (at === -1) return null;
  try {
    return decodeURIComponent(storedUrl.slice(at + marker.length));
  } catch {
    return null;
  }
}

/**
 * Rewrite a stored asset URL so a browser can actually load it.
 *
 * `uploadFile()` returns `${STORAGE_PUBLIC_URL ?? STORAGE_ENDPOINT}/${bucket}/${key}`.
 * When STORAGE_PUBLIC_URL is unset that points straight at object storage, and
 * the request goes out unauthenticated — so a private bucket answers 403 and
 * the image silently never renders. (If the endpoint is an internal host it is
 * worse: unreachable entirely.)
 *
 * Public assets are streamed through `GET /files/*` instead, which reads them
 * with the server's credentials. `origin` should be this API's externally
 * visible base; when it cannot be determined the stored value is returned
 * unchanged rather than being replaced with something certainly broken.
 */
/**
 * This API's externally visible origin, taken from the proxy's forwarded
 * headers. Requires `trustProxy` on the Fastify instance, otherwise `protocol`
 * is always "http" and the host is the container's.
 *
 * Returns null when there is no request to derive it from, which keeps
 * `publicAssetUrl` conservative rather than emitting a wrong absolute URL.
 */
export function requestOrigin(
  req?: { protocol?: string; host?: string; hostname?: string; headers?: Record<string, unknown> },
): string | null {
  if (!req) return null;
  const forwardedHost = req.headers?.["x-forwarded-host"];
  // `host` keeps the port; Fastify 5's `hostname` drops it, which broke file
  // links whenever the API ran on a port of its own (e.g. :4300 locally).
  const host =
    (typeof forwardedHost === "string" ? forwardedHost.split(",")[0]!.trim() : undefined) ||
    req.host ||
    req.hostname;
  if (!host) return null;
  const forwardedProto = req.headers?.["x-forwarded-proto"];
  const proto =
    (typeof forwardedProto === "string" ? forwardedProto.split(",")[0]!.trim() : undefined) ||
    req.protocol ||
    "https";
  return `${proto}://${host}`;
}

export function publicAssetUrl(storedUrl: string | null | undefined, origin: string | null): string | null {
  if (!storedUrl) return null;
  // Inline data URIs (the fallback when storage is down) are already loadable.
  if (storedUrl.startsWith("data:")) return storedUrl;
  const key = keyFromStoredUrl(storedUrl);
  if (!key || !isPublicKey(key)) return storedUrl;
  if (!origin) return storedUrl;
  return `${origin.replace(/\/$/, "")}/api/v1/files/${encodeURI(key)}`;
}

/**
 * Fail fast on the misconfiguration that silently breaks every upload:
 * pointing STORAGE_ENDPOINT at localhost from inside a container yields a
 * per-request `ECONNREFUSED 127.0.0.1:9000` that looks like a code bug.
 * In production the endpoint must name a reachable host (e.g. http://minio:9000).
 */
export function assertStorageConfig(log: { warn: (msg: string) => void }): void {
  if ((process.env.NODE_ENV ?? "development") !== "production") return;

  if (!envAny("STORAGE_ENDPOINT", "S3_ENDPOINT")) {
    throw new Error(
      "Refusing to start: neither STORAGE_ENDPOINT nor S3_ENDPOINT is set. Every file upload " +
        "would fail with ECONNREFUSED against the localhost default. Set it to the storage host " +
        "reachable from this container (e.g. http://minio:9000 or https://s3.example.com).",
    );
  }
  if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(endpoint)) {
    throw new Error(
      `Refusing to start: storage endpoint is "${endpoint}", which points at this container itself. ` +
        "Set it to the storage service hostname (e.g. http://minio:9000).",
    );
  }
  if (!envAny("STORAGE_ACCESS_KEY", "S3_ACCESS_KEY") || !envAny("STORAGE_SECRET_KEY", "S3_SECRET_KEY")) {
    throw new Error(
      "Refusing to start: storage credentials are not set (STORAGE_ACCESS_KEY/STORAGE_SECRET_KEY, " +
        "or their S3_* aliases). Uploads would be attempted with the 'minioadmin' default and be rejected.",
    );
  }
  if (!envAny("STORAGE_PUBLIC_URL", "S3_PUBLIC_URL")) {
    log.warn(
      `[storage] STORAGE_PUBLIC_URL is not set, so stored asset URLs fall back to the endpoint ("${endpoint}"). ` +
        "Branding, product and avatar images are unaffected — they are rewritten to GET /files/* on read " +
        "(see publicAssetUrl). Anything outside those prefixes is served by its own auth-gated route, so " +
        "this is informational; set it only if you intend to expose object storage directly.",
    );
  }
}

/**
 * Development only: `STORAGE_DRIVER=local` keeps objects in `STORAGE_LOCAL_DIR`
 * on this machine, so uploads can be tried without MinIO. Refused in
 * production, where files must never sit on the API host.
 */
const localDir = (() => {
  if ((envAny("STORAGE_DRIVER") ?? "s3").toLowerCase() !== "local") return null;
  if ((process.env.NODE_ENV ?? "development") === "production") throw new Error("Refusing to start: STORAGE_DRIVER=local is for development only.");
  const dir = envAny("STORAGE_LOCAL_DIR");
  if (!dir) throw new Error("Set STORAGE_LOCAL_DIR when STORAGE_DRIVER=local.");
  return resolve(dir);
})();
/** A key can never reach outside the folder. */
function localPath(key: string): string {
  const path = resolve(localDir!, key);
  if (!path.startsWith(join(localDir!, "/"))) throw new Error("bad_key");
  return path;
}

let _client: S3Client | undefined;
function client(): S3Client {
  if (_client) return _client;
  _client = new S3Client({
    endpoint,
    region,
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
  });
  return _client;
}

export interface UploadInput {
  key: string;
  body: Buffer | Uint8Array | string;
  contentType?: string;
  cacheControl?: string;
}

export async function uploadFile({ key, body, contentType, cacheControl }: UploadInput): Promise<string> {
  if (localDir) {
    const path = localPath(key);
    await fsp.mkdir(dirname(path), { recursive: true });
    await fsp.writeFile(path, body);
    await fsp.writeFile(`${path}.type`, contentType ?? "application/octet-stream");
    return `${publicBase}/${bucket}/${encodeURI(key)}`;
  }
  await client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: cacheControl,
    }),
  );
  return `${publicBase}/${bucket}/${encodeURI(key)}`;
}

/**
 * @deprecated Do NOT hand these URLs to a browser. They are signed against
 * STORAGE_ENDPOINT — the internal storage host (e.g. http://minio:9000) —
 * which is unreachable from a client, producing "Failed to fetch". Every
 * route that used these was migrated to server-side transfer instead:
 * upload via multipart to the API, download via `getObjectStream()`.
 * Only reintroduce if object storage is genuinely exposed publicly.
 */
export async function getSignedUrl(key: string, expiresInSeconds = 600): Promise<string> {
  return awsGetSignedUrl(
    client(),
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn: expiresInSeconds },
  );
}

/** @deprecated See `getSignedUrl` — presigned PUT is unreachable from the browser. */
export async function getUploadUrl(key: string, contentType?: string, expiresInSeconds = 600): Promise<string> {
  return awsGetSignedUrl(
    client(),
    new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
    { expiresIn: expiresInSeconds },
  );
}

export async function deleteFile(key: string): Promise<void> {
  if (localDir) {
    await fsp.rm(localPath(key), { force: true });
    await fsp.rm(`${localPath(key)}.type`, { force: true });
    return;
  }
  await client().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

/**
 * Delete every object whose key starts with `prefix`; returns how many went.
 * Used when a company is deleted. The prefix must name a folder or a file
 * stem (at least "kind/x"), never the whole bucket.
 */
export async function deletePrefix(prefix: string): Promise<number> {
  if (!/^[a-z-]+\/[^/]+/.test(prefix)) throw new Error("bad_prefix");
  if (localDir) {
    const base = localPath(prefix);
    if (prefix.endsWith("/")) {
      const entries = await fsp.readdir(base, { recursive: true, withFileTypes: true }).catch(() => []);
      const files = entries.filter((e) => e.isFile() && !e.name.endsWith(".type")).length;
      await fsp.rm(base, { recursive: true, force: true });
      return files;
    }
    const dir = dirname(base);
    const stem = base.slice(dir.length + 1);
    const names = await fsp.readdir(dir).catch(() => [] as string[]);
    const hits = names.filter((n) => n.startsWith(stem));
    await Promise.all(hits.map((n) => fsp.rm(join(dir, n), { force: true })));
    return hits.filter((n) => !n.endsWith(".type")).length;
  }
  let removed = 0;
  let token: string | undefined;
  do {
    const page = await client().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }));
    const keys = (page.Contents ?? []).map((o) => o.Key!).filter(Boolean);
    if (keys.length) {
      const res = await client().send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }));
      if (res.Errors?.length) throw new Error(`could not delete ${res.Errors.length} objects under ${prefix}`);
      removed += keys.length;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return removed;
}

export interface ObjectStream {
  body: Readable;
  contentType?: string;
  contentLength?: number;
  /// Set only for a ranged read: the `bytes a-b/total` this body covers.
  contentRange?: string;
  /// Size of the whole object, which `contentLength` does not give for a range.
  totalLength?: number;
}

/**
 * Read an object back through the API rather than a signed URL. Storage
 * (MinIO) is only reachable on the internal Docker network, so any file the
 * browser needs to view/download must be proxied through a server route
 * that calls this — a presigned GET URL would point at an address the
 * browser can't reach.
 */
export async function getObjectStream(key: string, range?: string): Promise<ObjectStream> {
  if (localDir) {
    const path = localPath(key);
    const stat = await fsp.stat(path); // throws when missing, like a storage 404
    const contentType = await fsp.readFile(`${path}.type`, "utf8").catch(() => undefined);
    return { body: createReadStream(path), contentType, contentLength: stat.size, totalLength: stat.size };
  }
  // `Range` is passed straight through to storage rather than read fully and
  // sliced here: the point of a ranged read is not to move the whole object.
  const res = await client().send(
    new GetObjectCommand({ Bucket: bucket, Key: key, ...(range ? { Range: range } : {}) }),
  );
  // `ContentRange` comes back as `bytes 0-1023/98765`; the tail is the true
  // object size, which `ContentLength` reports only for an unranged read.
  const total = res.ContentRange
    ? Number(res.ContentRange.split("/").pop())
    : res.ContentLength;
  return {
    body: res.Body as Readable,
    contentType: res.ContentType,
    contentLength: res.ContentLength,
    contentRange: res.ContentRange,
    totalLength: Number.isFinite(total) ? total : undefined,
  };
}

/** Build canonical storage keys per resource. */
export const storageKeys = {
  avatar: (userId: string, ext: string) => `avatars/${userId}.${ext.replace(/^\./, "")}`,
  brandIcon: (tenantId: string, ext: string) => `branding/${tenantId}/icon.${ext.replace(/^\./, "")}`,
  receipt: (tenantId: string, expenseId: string, ext: string) =>
    `receipts/${tenantId}/${expenseId}.${ext.replace(/^\./, "")}`,
  report: (tenantId: string, reportId: string, ext = "csv") =>
    `reports/${tenantId}/${reportId}.${ext.replace(/^\./, "")}`,
  detailingAsset: (tenantId: string, id: string, ext: string) =>
    `detailing/${tenantId}/${id}.${ext.replace(/^\./, "")}`,
  learningContent: (tenantId: string, id: string, ext: string) =>
    `learning/${tenantId}/${id}.${ext.replace(/^\./, "")}`,
  productImage: (tenantId: string, productId: string, ext: string) =>
    `products/${tenantId}/${productId}.${ext.replace(/^\./, "")}`,
};

export const storageConfig = {
  endpoint,
  bucket,
  region,
  publicBase,
};
