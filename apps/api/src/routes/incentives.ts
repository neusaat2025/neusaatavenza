/**
 * Incentives.   /incentives   module targets (Sales Targets, Pro)
 *
 * Read: schemes that are not drafts, payouts in the caller's scope, and a rep's
 * own estimates. Full: build schemes, work out payouts, adjust, decide, pay.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db.js";
import type { AuthContext } from "../lib/access-control.js";
import { enqueueAudit } from "../queues.js";
import { renderWorkbook } from "../reports/render/excel.js";
import type { ReportDefinition } from "../reports/types.js";
import {
  AdjustPayout, CreateScheme, DecidePayouts, IncentiveError, MarkPaid, SchemeStatus, UpdateScheme,
  adjustPayout, computePayouts, createScheme, decidePayouts, deleteScheme, getScheme, listPayouts, listSchemes, markPaid, myIncentives, setSchemeStatus, updateScheme,
} from "../services/incentive.service.js";
import { appendNotification } from "./notifications.js";
import { accessAtLeast, permissionForUser } from "./rbac.js";
import type { ZodTypeAny, z } from "zod";

const actorOf = (req: FastifyRequest) => req.user as AuthContext;
const idOf = (req: FastifyRequest) => (req.params as { id: string }).id;
function parse<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value ?? {});
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue?.path.join(".");
  throw new IncentiveError(400, "INVALID_INPUT", field ? `${field}: ${issue!.message}` : (issue?.message ?? "Invalid input."), { field });
}
const audit = (req: FastifyRequest, action: string, entityId: string, diff?: Record<string, unknown>) =>
  enqueueAudit({ tenantId: actorOf(req).tenantId, userId: actorOf(req).sub, action, entityType: "incentive", entityId, diff, ip: req.ip });
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export const incentiveRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((err, _req, reply: FastifyReply) => {
    if (err instanceof IncentiveError) return reply.code(err.statusCode).send({ error: err.code, code: err.code, message: err.message, ...err.details });
    throw err;
  });
  const read = { preHandler: app.requirePermission("targets", "read") };
  const full = { preHandler: app.requirePermission("targets", "full") };
  const manages = async (req: FastifyRequest) => accessAtLeast(await permissionForUser(actorOf(req), "targets"), "full");

  app.get("/schemes", read, async (req) => ({ items: await listSchemes(actorOf(req).tenantId, await manages(req)), manage: await manages(req) }));
  app.get("/schemes/:id", read, async (req) => ({ scheme: await getScheme(actorOf(req).tenantId, idOf(req), await manages(req)) }));
  app.post("/schemes", full, async (req, reply) => {
    const scheme = await createScheme(actorOf(req), parse(CreateScheme, req.body));
    await audit(req, "incentive_scheme_created", scheme.id, { period: scheme.periodKey });
    return reply.code(201).send({ scheme });
  });
  app.patch("/schemes/:id", full, async (req) => {
    const input = parse(UpdateScheme, req.body);
    const scheme = await updateScheme(actorOf(req), idOf(req), input);
    await audit(req, "incentive_scheme_updated", scheme.id, { fields: Object.keys(input) });
    return { scheme };
  });
  app.post("/schemes/:id/status", full, async (req) => {
    const { status } = parse(SchemeStatus, req.body);
    const scheme = await setSchemeStatus(actorOf(req), idOf(req), status);
    await audit(req, "incentive_scheme_status", scheme.id, { status });
    return { scheme };
  });
  app.delete("/schemes/:id", full, async (req) => {
    await deleteScheme(actorOf(req), idOf(req));
    await audit(req, "incentive_scheme_deleted", idOf(req));
    return { ok: true };
  });

  app.post("/schemes/:id/compute", full, async (req) => {
    const result = await computePayouts(actorOf(req), idOf(req));
    await audit(req, "incentive_payouts_computed", idOf(req), result);
    return result;
  });
  app.get("/schemes/:id/payouts", read, async (req) => listPayouts(actorOf(req), idOf(req), await manages(req)));
  app.get("/schemes/:id/payouts/download", read, async (req, reply) => {
    const actor = actorOf(req);
    const [scheme, { items }, me] = await Promise.all([
      getScheme(actor.tenantId, idOf(req), await manages(req)),
      listPayouts(actor, idOf(req), await manages(req)),
      prisma.user.findUnique({ where: { id: actor.sub }, select: { name: true } }),
    ]);
    const definition = {
      name: `Incentives ${scheme.periodKey}`, description: `${scheme.name}, ${scheme.periodKey}`,
      columns: [
        { key: "rep", header: "Rep", width: 24 }, { key: "target", header: "Target", type: "money" }, { key: "sales", header: "Sales", type: "money" },
        { key: "achievement", header: "Achieved %", type: "number" }, { key: "visits", header: "Completed visits", type: "number" },
        { key: "gross", header: "Earned", type: "money" }, { key: "adjustment", header: "Adjustment", type: "money" }, { key: "note", header: "Adjustment note", width: 26 },
        { key: "net", header: "Payout", type: "money" }, { key: "status", header: "Status", width: 12 }, { key: "reason", header: "Why nothing", width: 30 }, { key: "reference", header: "Paid ref.", width: 16 },
      ],
    } as unknown as ReportDefinition;
    const rows = items.map((p) => {
      const m = p.measures as { target: number; sales: number; completedVisits: number; achievementPct: number | null };
      return {
        rep: p.rep.name, target: m.target, sales: m.sales, achievement: m.achievementPct, visits: m.completedVisits, gross: p.gross, adjustment: p.adjustment,
        note: p.adjustmentNote, net: p.net, status: p.status, reason: p.reason, reference: p.paidReference,
      };
    });
    const workbook = renderWorkbook(definition, rows, { generatedBy: me?.name ?? "—", generatedAt: new Date(), filters: { from: scheme.periodStart, to: scheme.periodEnd } });
    await audit(req, "incentive_payouts_downloaded", scheme.id, { rows: rows.length });
    return reply
      .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("Content-Disposition", `attachment; filename="incentives-${scheme.periodKey}.xlsx"`).header("Cache-Control", "no-store")
      .send(Buffer.from(await workbook.xlsx.writeBuffer()));
  });

  app.post("/payouts/:id/adjust", full, async (req) => {
    const input = parse(AdjustPayout, req.body);
    const payout = await adjustPayout(actorOf(req), idOf(req), input);
    await audit(req, "incentive_payout_adjusted", payout.id, { amount: input.amount });
    return { payout };
  });
  app.post("/payouts/decision", full, async (req) => {
    const input = parse(DecidePayouts, req.body);
    const decided = await decidePayouts(actorOf(req), input);
    await audit(req, `incentive_payouts_${input.decision}`, decided[0]?.id ?? "", { count: decided.length });
    for (const d of decided) {
      void appendNotification({
        tenantId: actorOf(req).tenantId, userId: d.repId, category: "approval", type: "incentive", deepLink: "/incentives",
        title: input.decision === "approved" ? `Incentive approved: ${rupees(d.net)}` : "Incentive not approved",
        body: `${d.scheme}, ${d.periodKey}${input.decision === "rejected" && input.note ? `. ${input.note}` : ""}`,
      }).catch(() => {});
    }
    return { decided: decided.length };
  });
  app.post("/payouts/paid", full, async (req) => {
    const input = parse(MarkPaid, req.body);
    const paid = await markPaid(actorOf(req), input);
    await audit(req, "incentive_payouts_paid", paid[0]?.id ?? "", { count: paid.length, reference: input.reference });
    for (const d of paid) {
      void appendNotification({
        tenantId: actorOf(req).tenantId, userId: d.repId, category: "approval", type: "incentive", deepLink: "/incentives",
        title: `Incentive paid: ${rupees(d.net)}`, body: `${d.scheme}, ${d.periodKey}. Reference ${input.reference}`,
      }).catch(() => {});
    }
    return { paid: paid.length };
  });

  app.get("/mine", read, async (req) => myIncentives(actorOf(req)));
};
