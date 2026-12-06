import type { FastifyInstance, FastifyRequest } from "fastify";
import { recordHttpComplete, recordHttpStart } from "./metrics.js";

const CLIENT_CATEGORIES = new Set(["android", "ios", "web", "internal"]);

export function normalizedRoute(req: Pick<FastifyRequest, "routeOptions" | "url">): string {
  const configured = req.routeOptions?.url;
  if (configured) return configured.split("?")[0] || "/unknown";
  // A 404 has no route template. Never fall back to its raw path because it
  // may contain IDs or personal search text and would create unbounded labels.
  return "/unmatched";
}

export function requestClientCategory(headers: FastifyRequest["headers"]): string {
  const explicit = String(headers["x-client-platform"] ?? "").trim().toLowerCase();
  if (CLIENT_CATEGORIES.has(explicit)) return explicit;
  const agent = String(headers["user-agent"] ?? "").toLowerCase();
  if (agent.includes("dart") || agent.includes("okhttp") || agent.includes("mthavenza")) return "android";
  if (agent.includes("iphone") || agent.includes("ipad")) return "ios";
  if (agent.includes("mozilla") || agent.includes("chrome") || agent.includes("safari")) return "web";
  if (!agent) return "internal";
  return "unknown";
}

export function slowRequestThresholdMs(): number {
  const configured = Number(process.env.SLOW_REQUEST_MS ?? 1000);
  return Number.isFinite(configured) && configured >= 1 ? configured : 1000;
}

export function accessLogsEnabled(): boolean {
  return (process.env.HTTP_ACCESS_LOG_MODE ?? "completion") !== "off";
}

export function registerHttpObservability(app: FastifyInstance): void {
  app.addHook("onRequest", async (req, reply) => {
    req.log = req.log.child({ reqId: req.id });
    reply.header("x-request-id", req.id);
    recordHttpStart();
  });

  app.addHook("onResponse", async (req, reply) => {
    const durationMs = Number(reply.elapsedTime.toFixed(2));
    const route = normalizedRoute(req);
    const client = requestClientCategory(req.headers);
    recordHttpComplete({ method: req.method, route, statusCode: reply.statusCode, client, durationMs });

    if (!accessLogsEnabled()) return;
    const slow = durationMs >= slowRequestThresholdMs();
    const successfulProbe = ["/health", "/healthz", "/readyz", "/internal/metrics"].includes(route)
      && reply.statusCode < 400
      && !slow;
    const fields = {
      event: "http_request",
      method: req.method,
      route,
      statusCode: reply.statusCode,
      durationMs,
      tenantId: req.user?.tenantId ?? null,
      userId: req.user?.sub ?? null,
      role: req.user?.role ?? null,
      client,
      slow,
    };
    if (successfulProbe) req.log.debug(fields, "request completed");
    else if (slow || reply.statusCode >= 400) req.log.warn(fields, "request completed");
    else req.log.info(fields, "request completed");
  });
}
