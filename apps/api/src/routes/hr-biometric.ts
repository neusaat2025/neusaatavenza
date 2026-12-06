/**
 * Biometric devices (Enterprise).
 *
 *   /hr-biometric     connections, device codes, days to review, history   module hr_biometric
 *   /biometric-sync   the sync agent on the customer's PC                  a connection's key
 *
 * `/hr-biometric` is company-wide, so every route also needs a company admin or
 * a custom HR role. Keys are for company admins only: whoever holds one can
 * send attendance for anybody.
 *
 * `/biometric-sync` has no signed-in user. `authenticateKey` checks the key, the
 * subscription, the plan and the connection on every request.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  BatchQuery, CreateConnection, CreateKey, EndMapping, PageQuery, SaveMappings, UpdateConnection, UsePunches,
  createConnection, createKey, deleteMapping, endMapping, getBatch, listBatches, listConnections, listMappings, listReviews,
  mappablePeople, revokeKey, saveMappings, updateConnection,
} from "../services/hr/biometric-setup.service.js";
import { SyncBatch, authenticateKey, saveBatch, usePunches, watermark } from "../services/hr/biometric-sync.service.js";
import { actorOf, audit, handleError, idOf, parse, requireAdmin, requireCompanyHr } from "./hr.js";

export const hrBiometricRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "write" | "full") => ({ preHandler: [app.requirePermission("hr_biometric", level), requireCompanyHr("hr_biometric", level)] });
  const read = guard("read"), write = guard("write"), full = guard("full");
  const admin = { preHandler: [app.requirePermission("hr_biometric", "full"), requireAdmin] };
  const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;

  app.get("/connections", read, async (req) => ({ items: await listConnections(tenantOf(req)) }));
  app.post("/connections", full, async (req, reply) => {
    const connection = await createConnection(tenantOf(req), parse(CreateConnection, req.body));
    await audit(req, "biometric_connection_created", connection.id, { code: connection.code }, "biometric_connection");
    return reply.code(201).send({ connection });
  });
  app.patch("/connections/:id", full, async (req) => {
    const input = parse(UpdateConnection, req.body);
    const connection = await updateConnection(actorOf(req), idOf(req), input);
    await audit(req, "biometric_connection_updated", connection.id, input, "biometric_connection");
    return { connection };
  });

  app.post("/connections/:id/keys", admin, async (req, reply) => {
    const { key, ...row } = await createKey(actorOf(req), idOf(req), parse(CreateKey, req.body));
    await audit(req, "biometric_key_created", row.id, { name: row.name, connectionId: row.connectionId }, "biometric_key");
    return reply.code(201).header("cache-control", "no-store").send({ ...row, key });
  });
  app.post("/keys/:id/revoke", admin, async (req) => {
    const row = await revokeKey(tenantOf(req), idOf(req));
    await audit(req, "biometric_key_revoked", row.id, { name: row.name }, "biometric_key");
    return { ok: true };
  });

  app.get("/people", write, async (req) => ({ items: await mappablePeople(tenantOf(req)) }));
  app.get("/connections/:id/mappings", read, async (req) => listMappings(tenantOf(req), idOf(req)));
  app.post("/connections/:id/mappings", write, async (req) => {
    const input = parse(SaveMappings, req.body);
    const result = await saveMappings(actorOf(req), idOf(req), input);
    if (!input.preview) await audit(req, "biometric_codes_added", idOf(req), { saved: result.saved, ...result.applied }, "biometric_connection");
    return result;
  });
  app.patch("/mappings/:id", write, async (req) => {
    const input = parse(EndMapping, req.body);
    const result = await endMapping(actorOf(req), idOf(req), input);
    await audit(req, "biometric_code_ended", idOf(req), { ...input, userId: result.userId, code: result.code, ...result.applied }, "biometric_mapping");
    return result;
  });
  app.delete("/mappings/:id", full, async (req) => {
    const result = await deleteMapping(actorOf(req), idOf(req));
    await audit(req, "biometric_code_deleted", idOf(req), { userId: result.userId, code: result.code, ...result.applied }, "biometric_mapping");
    return result;
  });

  app.get("/reviews", read, async (req) => listReviews(tenantOf(req), parse(PageQuery, req.query)));
  app.post("/use-punches", full, async (req) => {
    const { userId, date } = parse(UsePunches, req.body);
    const result = await usePunches(actorOf(req), userId, date);
    await audit(req, "biometric_day_used", userId, { userId, date }, "attendance");
    return result;
  });
  app.get("/batches", read, async (req) => listBatches(tenantOf(req), parse(BatchQuery, req.query)));
  app.get("/batches/:id", read, async (req) => getBatch(tenantOf(req), idOf(req)));
};

const Caller = z.object({ connectionCode: z.string().max(100).optional() }).passthrough();

export const biometricSyncRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  // Per network address, so trying many made-up keys does not get round it.
  const limited = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };
  const callerOf = (req: FastifyRequest) => authenticateKey(req.headers["x-api-key"], parse(Caller, req.method === "GET" ? req.query : req.body).connectionCode);

  app.get("/watermark", limited, async (req) => watermark(await callerOf(req)));
  app.post("/heartbeat", limited, async (req) => {
    const caller = await callerOf(req);
    return { status: "ok", connection: caller.code, keyName: caller.keyName, serverTime: new Date().toISOString() };
  });
  app.post("/", limited, async (req) => {
    const caller = await callerOf(req); // before the batch is read, so a stranger learns nothing about it
    return saveBatch(caller, parse(SyncBatch, req.body));
  });
};
