import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Company admins enter URLs that this server then calls: webhooks and an
 * external HRMS. Those must only ever reach the public internet, never the
 * server's own network (the database, MinIO, Redis, the API's metrics, the
 * cloud metadata address, localhost). Checked when the URL is saved and again
 * before every call, because a name can be re-pointed after it was saved.
 */
export class UnsafeUrlError extends Error {
  readonly code = "URL_NOT_ALLOWED";
}

type Resolver = (host: string) => Promise<Array<{ address: string; family: number }>>;
const defaultResolve: Resolver = (host) => lookup(host, { all: true, verbatim: true });

function ipv4Private(a: string): boolean {
  const p = a.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  const [x, y] = p as [number, number, number, number];
  return x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) ||
    (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || (x === 192 && y === 0) || (x === 198 && (y === 18 || y === 19)) || x >= 224;
}

export function isPrivateAddress(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(a) === 4) return ipv4Private(a);
  if (isIP(a) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return ipv4Private(mapped[1]!);
    return a === "::" || a === "::1" || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a) || a.startsWith("ff");
  }
  return true;
}

export async function assertPublicUrl(raw: string, opts: { allowHttp?: boolean; resolve?: Resolver } = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("Enter a valid web address, starting with https://.");
  }
  const schemes = opts.allowHttp ? ["https:", "http:"] : ["https:"];
  if (!schemes.includes(url.protocol)) throw new UnsafeUrlError("Use an https:// address.");
  if (url.username || url.password) throw new UnsafeUrlError("Do not put a user name or password in the address; use the token field.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new UnsafeUrlError("The address must be on the public internet.");
  }
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new UnsafeUrlError("The address must be on the public internet.");
    return url;
  }
  let answers: Array<{ address: string }>;
  try {
    answers = await (opts.resolve ?? defaultResolve)(host);
  } catch {
    throw new UnsafeUrlError("That address could not be found. Check the host name.");
  }
  if (answers.length === 0 || answers.some((a) => isPrivateAddress(a.address))) {
    throw new UnsafeUrlError("The address must be on the public internet.");
  }
  return url;
}
