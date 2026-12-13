import {permissionForUser} from './rbac.js';
import { expenseDescription } from "../lib/expense-label.js";
import { eligibleExpenseReviewer } from '../services/payroll/assigned-reviewer.js';
import { Prisma } from '@prisma/client';
import {expenseRoute,decisionToken} from '../services/payroll/general-expense-workflow.js';
import {buildExpenseRoute,routeData,validateTravelFare,asJson} from '../services/payroll/general-expense-workflow.js';
import { randomUUID } from "crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import {
  canDecide,
  initialApprover,
  recordApprovalStep,
  resolveEscalation,
} from "../services/approval-routing.service.js";
import { enqueueAudit } from "../queues.js";
import { repScopeWhere } from "../lib/access-control.js";
import { isWarehouseUser } from "../services/inventory-custody.service.js";
import { uploadFile, getObjectStream, storageKeys, storageConfig } from "../lib/storage.js";
import { computeAllowance } from "../services/allowance.service.js";
import { decideExpense, reviseExpense, requestExpenseInformation } from "../services/payroll/expense-approval.js";
import { loadExpensePayState, paymentStatusFor } from "../services/hr/payroll/expense-payroll.service.js";
import { recordPayrollNotification } from "../services/payroll/notifications.js";

/**
 * `receiptUrl` stores the same `${publicBase}/${bucket}/${key}` string
 * uploadFile() has always produced — kept as-is for compatibility with
 * existing rows. Since that host is only reachable inside the Docker
 * network, the browser can't load it directly; GET /:id/receipt below
 * recovers the key from this string and streams it through the API instead.
 */
function keyFromReceiptUrl(receiptUrl: string): string | null {
  // Match on the bucket segment rather than the full prefix, so rows written
  // under an earlier STORAGE_PUBLIC_URL still resolve after it changes.
  const marker = `/${storageConfig.bucket}/`;
  const at = receiptUrl.indexOf(marker);
  if (at === -1) return null;
  try { return decodeURIComponent(receiptUrl.slice(at + marker.length)); } catch { return null; }
}

export const EXPENSE_CATEGORIES = ["travel", "travel_fares", "meals", "lodging", "samples", "entertainment", "misc"] as const;

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  scope: z.enum(["mine", "assigned", "team"]).default("team"),
  status: z.enum(["pending", "approved", "rejected", "withdrawn"]).optional(),
  mrId: z.string().optional(),
  doctorId: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

const CreateExpense = z.object({
  category: z.string().min(2),
  amount: z.coerce.number().positive().max(100_000, "Expense amount cannot exceed ₹1,00,000 per claim").optional(),
  date: z.coerce.date(),
  visitId: z.string().optional(),
  dcrId: z.string().optional(),
  notes: z.string().optional(),
  receiptUrl: z.string().optional(),
  // Allowance auto-calculation (travel): when isAllowance + distanceKm are given,
  // the amount is derived from the rep's designation rate card.
  isAllowance: z.boolean().optional(),
  distanceKm: z.coerce.number().min(0).max(2000).optional(),
});

const EditExpense = z.object({
  resubmit:z.boolean().optional(),expectedRevision:z.number().int().positive().optional(),
  category: z.string().min(2).optional(),
  amount: z.coerce.number().positive().max(100_000).optional(),
  date: z.coerce.date().optional(),
  notes: z.string().optional(),
  visitId: z.string().nullable().optional(),
  receiptUrl: z.string().url().optional(),
});

const ActionBody = z.object({ comment: z.string().optional(),expectedRevision:z.number().int().positive().optional(),expectedApprovalVersion:z.number().int().nonnegative().optional() });

const BulkBody = z.object({
  ids: z.array(z.string()).min(1).max(50),
  tokens:z.record(z.object({expectedRevision:z.number().int(),expectedApprovalVersion:z.number().int()})).optional(),
  comment: z.string().optional(),
});

const INCLUDE = {
  rep: { select: { name: true } },
  visit: { include: { doctor: { select: { name: true, city: true } } } },
} as const;

function toDto(e: any) {
  return {
    id: e.id,
    repId: e.repId,
    repName: e.rep?.name ?? null,
    visitId: e.visitId ?? null,
    doctorName: e.visit?.doctor?.name ?? null,
    city: e.visit?.doctor?.city ?? null,
    category: e.category,
    amount: Number(e.amount),
    date: e.date,
    status: e.status,
    isAllowance: e.isAllowance ?? false,
    distanceKm: e.distanceKm ?? null,
    ratePerKm: e.ratePerKm != null ? Number(e.ratePerKm) : null,
    dcrId: e.dcrId ?? null,
    notes: e.notes ?? null,
    // Who this is waiting on, so a client can show the decide buttons only to
    // the person who can actually use them. Without it the UI gates on
    // `role === "manager"` and offers an Approve button that the server refuses.
    payrollStatus:e.payrollStatus??null,
    approvalRoute:e.approvalRoute??null,approvalStage:e.approvalStage??0,approvalVersion:e.approvalVersion??0,approvalHistory:e.approvalHistory??[],
    currentApproverId: e.currentApproverId ?? null,
    approverComment: e.approverComment ?? null,
    approvalRevision: e.revision ?? null,
    approvedAt: e.approvedAt ?? null,
    approvedById: e.approvedById ?? null,
    withdrawnAt: e.withdrawnAt ?? null,
    withdrawalReason: e.withdrawalReason ?? null,
    receiptUrl: e.receiptUrl ?? null,
    submittedAt: e.createdAt,
    /** How it was paid, on the built-in payroll: in a payslip, separately, or held for HR set-up. */
    payment: e.payment ?? null,
  };
}

async function canViewExpense(actor:any,expense:any){
 if(expense.repId===actor.sub)return true;
 if(expense.approvalRoute?.stages?.some((s:any)=>s.userId===actor.sub))return true;
 if(await permissionForUser(actor,'expenses')==='none')return false;
 if(expense.currentApproverId===actor.sub)return true;
 const scope=await repScopeWhere(actor,expense.repId);return scope.ok;
}
export const expenseRoutes: FastifyPluginAsync = async (app) => {
  app.post('/:id/reassign',{preHandler:app.requirePermission('integrations','full')},async(req,reply)=>{
    if(!['admin','super_admin'].includes(req.user.role))return reply.code(403).send({error:'Integration administrator required'});
    const body=decisionToken.extend({reviewerId:z.string().min(1),reason:z.string().trim().min(10).max(1000)}).parse(req.body);
    const {id}=req.params as {id:string};const {tenantId,sub}=req.user;
    return prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Expense" WHERE id=${id} AND "tenantId"=${tenantId} FOR UPDATE`;
      const e=await tx.expense.findFirstOrThrow({where:{id,tenantId}});
      if(e.repId===sub||e.repId===body.reviewerId)throw Object.assign(new Error('Cannot reassign your own claim or assign its owner'),{statusCode:403});
      if(e.status!=='pending'||e.revision!==body.expectedRevision||e.approvalVersion!==body.expectedApprovalVersion||!e.approvalRoute)throw Object.assign(new Error('Refresh the pending shared-route expense'),{statusCode:409});
      const reviewer=await tx.user.findFirst({where:{id:body.reviewerId,tenantId,accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]}});
      if(!reviewer||!await eligibleExpenseReviewer({tenantId,sub:reviewer.id,role:reviewer.role},'expenses'))throw Object.assign(new Error('Select an active manager or eligible expense reviewer'),{statusCode:409});
      const route=expenseRoute.parse(e.approvalRoute),stage=route.stages[e.approvalStage]!;const previous={...stage};stage.userId=reviewer.id;stage.name=reviewer.name;
      const updated=await tx.expense.update({where:{id},data:{approvalRoute:asJson(route),currentApproverId:reviewer.id,approvalVersion:{increment:1},approvalHistory:asJson([...(Array.isArray(e.approvalHistory)?e.approvalHistory:[]),{revision:e.revision,action:'reassigned',stages:[stage.stage],actorId:sub,at:new Date().toISOString(),comment:body.reason,from:previous,to:stage}])},include:INCLUDE});
      await recordApprovalStep(tx,{tenantId,entityType:'expense',entityId:id,action:'reassigned',actorId:sub,fromUserId:e.currentApproverId,toUserId:reviewer.id,comment:body.reason});
      await recordPayrollNotification(tx,{id:randomUUID(),tenantId,userId:reviewer.id,entityId:id,adminOnly:false,type:'expense_reassigned',title:'Expense assigned to you',body:body.reason,deepLink:`/expenses?expense=${id}`});return toDto(updated);
    });
  });

  app.post('/:id/correction',{preHandler:[app.authenticate,app.requirePermission('expenses','write')]},async(req,reply)=>{
    const {id}=req.params as {id:string};
    return reply.code(202).send(toDto(await reviseExpense(req.user,id,req.body)));
  });
  /* ── GET /  ── list with pagination + filters ─────────────────────────── */
  app.get("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId } = req.user;
    const { page, limit, scope: view, status, mrId, doctorId, from, to } = parsed.data;
    let scopeWhere: Record<string, unknown>;
    if (view === "mine") {
      if (mrId && mrId !== req.user.sub) return reply.code(403).send({ error: "Forbidden" });
      scopeWhere = { repId: req.user.sub };
    } else if (view === "assigned") {
      const fullReview=await permissionForUser(req.user,'expenses')==='full';
      // A review queue is an authority scope, not the manager's whole visible
      // reporting tree. Keep their own claims out so self-approval cannot be
      // presented as an available action.
      if (mrId === req.user.sub) return reply.code(403).send({ error: "Forbidden" });
      scopeWhere = {
        currentApproverId: req.user.sub,
        ...(!fullReview?{approvalRoute:{not:Prisma.AnyNull}}:{}),
        repId: mrId ? mrId : { not: req.user.sub },
      };
    } else {
      if(await permissionForUser(req.user,'expenses')==='none')return reply.code(403).send({error:'Use your assigned review queue'});
      const scope = await repScopeWhere(req.user, mrId);
      if (!scope.ok) return reply.code(403).send({ error: "Forbidden" });
      scopeWhere = scope.where;
    }

    const where = {
      tenantId,
      ...scopeWhere,
      ...(status ? { status } : {}),
      ...(doctorId ? { visit: { doctorId } } : {}),
      ...(from || to ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.expense.findMany({ where, orderBy: { date: "desc" }, skip: (page - 1) * limit, take: limit, include: INCLUDE }),
      prisma.expense.count({ where }),
    ]);

    const deliveries=items.length?await prisma.payrollOutbox.findMany({where:{tenantId,sourceType:'expense',sourceId:{in:items.map(e=>e.id)}},orderBy:{revision:'desc'},select:{sourceId:true,revision:true,status:true,lastErrorCode:true,financialState:true}}):[];
    const payments=await paymentStatusFor(tenantId,'expense',items.filter(e=>e.status==='approved'||e.revision>1).map(e=>e.id));
    return { items: items.map(e=>toDto({...e,payrollStatus:deliveries.find(d=>d.sourceId===e.id)??null,payment:payments.get(e.id)??null})), page, limit, total, totalPages: Math.ceil(total / limit) };
  });

  /* ── PATCH /bulk-approve  ── (must be before /:id) ───────────────────── */
  app.patch(
    "/bulk-approve",
    { preHandler: app.authenticate },
    async (req, reply) => {
      const parsed = BulkBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      const { ids, comment } = parsed.data;


      // An approver cannot approve their own claim. The role check above only
      // establishes that this user may approve *something*; without the
      // `repId` test a manager could clear their own expenses, which is the
      // segregation-of-duties hole a claims workflow exists to close.
      // Whoever is actually holding the claim, not whoever holds the role.
      //
      // `repId: { not: sub }` was the only relationship test here, so any
      // manager in the tenant could decide any rep's claim by id -- they could
      // not *see* it in their own list, because that is scoped, but the decision
      // route never asked. Admins stay unrestricted, as they are everywhere.
      const holderWhere =
        (req.user.role === "admin" || req.user.role === "super_admin") && await permissionForUser(req.user,'expenses')==='full'
          ? {}
          : { currentApproverId: sub };
      const approvable = await prisma.expense.findMany({
        where: {
          id: { in: ids },
          tenantId,
          status: "pending",
          repId: { not: sub },
          ...holderWhere,
        },
        select: { id: true, approvalRoute:true },
      });
      if(approvable.some(e=>e.approvalRoute&&!parsed.data.tokens?.[e.id]))return reply.code(409).send({error:'update_required',message:'Update the app to review expenses using the shared approval sequence.'});
      const approvableIds = approvable.map((e) => e.id);
      const ownCount = await prisma.expense.count({
        where: { id: { in: ids }, tenantId, repId: sub },
      });

      const succeeded: string[] = [];
      const failures: Array<{ id: string; reason: string }> = [];
      for (const id of approvableIds) {
        try { await decideExpense(req.user, id, "approved", comment,parsed.data.tokens?.[id]); succeeded.push(id); }
        catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          if (code !== 403 && code !== 404 && code !== 409) throw err;
          failures.push({ id, reason: (err as Error).message });
        }
      }

      // Audit only what actually changed. The previous loop recorded an
      // approval for every requested id even when `updateMany` matched none.
      for (const id of succeeded) {
        void enqueueAudit({ tenantId, userId: sub, action: "bulk_approve", entityType: "expense", entityId: id, ip: req.ip });
      }
      return { count: succeeded.length, skippedOwn: ownCount, failures };
    },
  );

  /* ── PATCH /bulk-reject ──────────────────────────────────────────────── */
  app.patch(
    "/bulk-reject",
    { preHandler: app.authenticate },
    async (req, reply) => {
      const parsed = BulkBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
      const { tenantId, sub } = req.user;
      const { ids, comment } = parsed.data;

      const holderWhere = (req.user.role === "admin" || req.user.role === "super_admin") && await permissionForUser(req.user,'expenses')==='full'
        ? {} : { currentApproverId: sub };
      const candidates = await prisma.expense.findMany({ where: {
        id: { in: ids }, tenantId, status: "pending", repId: { not: sub }, ...holderWhere,
      }, select: { id: true, approvalRoute:true } });
      if(candidates.some(e=>e.approvalRoute&&!parsed.data.tokens?.[e.id]))return reply.code(409).send({error:'update_required',message:'Update the app to review expenses using the shared approval sequence.'});
      let count = 0;
      const failures: Array<{ id: string; reason: string }> = [];
      for (const { id } of candidates) {
        try { await decideExpense(req.user, id, "rejected", comment,parsed.data.tokens?.[id]); count++; }
        catch (err) {
          const code = (err as { statusCode?: number }).statusCode;
          if (code !== 403 && code !== 404 && code !== 409) throw err;
          failures.push({ id, reason: (err as Error).message }); continue;
        }
        void enqueueAudit({ tenantId, userId: sub, action: "bulk_reject", entityType: "expense", entityId: id, ip: req.ip });
      }
      return { count, failures };
    },
  );

  /**
   * Server-side receipt upload — storage (MinIO) is only reachable on the
   * internal Docker network, so the browser can't PUT to a presigned URL
   * directly. The API receives the file and writes it internally instead.
   */
  app.post("/receipt-upload", { preHandler: app.authenticate }, async (req, reply) => {
    const data = await req.file();
    if (!data) return reply.code(400).send({ error: "no_file", message: "No file provided" });

    const rawExt = (data.filename.split(".").pop() ?? "jpg").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "jpg";
    if (!["jpg", "jpeg", "png", "pdf"].includes(rawExt)) {
      return reply.code(400).send({ error: "unsupported_type", message: "Only JPG, PNG, or PDF receipts are allowed." });
    }

    const buffer = await data.toBuffer();
    if (buffer.length > 5 * 1024 * 1024) {
      return reply.code(400).send({ error: "too_large", message: "Receipt must be under 5 MB." });
    }

    const key = storageKeys.receipt(req.user.tenantId, randomUUID(), rawExt);
    const contentType = data.mimetype || (rawExt === "png" ? "image/png" : rawExt === "pdf" ? "application/pdf" : "image/jpeg");
    try {
      const receiptUrl = await uploadFile({ key, body: buffer, contentType });
      return { receiptUrl };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return reply.code(503).send({ error: "storage_unavailable", message: `Receipt storage is not reachable. (${msg})` });
    }
  });

  /* ── GET /:id/receipt ── stream a receipt image/PDF through the API ───── */
  app.get("/:id/receipt", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub, role } = req.user;
    const expense = await prisma.expense.findFirst({ where: { id, tenantId } });
    if (!expense) return reply.code(404).send({ error: "Not found" });
    if (!await canViewExpense(req.user,expense)) return reply.code(403).send({ error: "Forbidden" });

    const key = expense.receiptUrl ? keyFromReceiptUrl(expense.receiptUrl) : null;
    if (!key) return reply.code(404).send({ error: "No receipt on this expense" });

    try {
      const { body, contentType, contentLength } = await getObjectStream(key);
      reply.header("Content-Type", contentType ?? "application/octet-stream");
      if (contentLength) reply.header("Content-Length", String(contentLength));
      return reply.send(body);
    } catch {
      return reply.code(502).send({ error: "file_unavailable", message: "Could not load the receipt right now." });
    }
  });

  /* ── GET /:id ─────────────────────────────────────────────────────────── */
  app.get("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub, role } = req.user;
    const expense = await prisma.expense.findFirst({ where: { id, tenantId }, include: INCLUDE });
    if (!expense) return reply.code(404).send({ error: "Not found" });
    if (!await canViewExpense(req.user,expense)) return reply.code(403).send({ error: "Forbidden" });
    const payrollStatus=await prisma.payrollOutbox.findFirst({where:{tenantId,sourceType:'expense',sourceId:id},orderBy:{revision:'desc'},select:{revision:true,status:true,lastErrorCode:true,financialState:true}});
    const payment=(await paymentStatusFor(tenantId,'expense',[id])).get(id)??null;
    return toDto({...expense,payrollStatus,payment});
  });

  /* ── POST / ── create ─────────────────────────────────────────────────── */
  /* ── Allowance rate cards (admin/manager managed) ─────────────────────── */
  app.get("/allowance-rates", { preHandler: app.authenticate }, async (req) => {
    const { tenantId } = req.user;
    const rates = await prisma.allowanceRate.findMany({ where: { tenantId }, orderBy: { designation: "asc" } });
    return {
      items: rates.map((r) => ({
        id: r.id,
        designation: r.designation,
        perKmRate: Number(r.perKmRate),
        dailyAllowance: Number(r.dailyAllowance),
        isActive: r.isActive,
      })),
    };
  });

  // The company's rates: admins with full Expenses access, not any manager.
  app.put("/allowance-rates", { preHandler: [app.requireRole(["admin", "super_admin"]), app.requirePermission("expenses", "full")] }, async (req, reply) => {
    const Body = z.object({
      designation: z.string().min(1).max(60),
      perKmRate: z.coerce.number().min(0),
      dailyAllowance: z.coerce.number().min(0),
      isActive: z.boolean().default(true),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const { designation, perKmRate, dailyAllowance, isActive } = parsed.data;
    const rate = await prisma.allowanceRate.upsert({
      where: { tenantId_designation: { tenantId, designation } },
      create: { tenantId, designation, perKmRate, dailyAllowance, isActive },
      update: { perKmRate, dailyAllowance, isActive },
    });
    void enqueueAudit({ tenantId, userId: sub, action: "upsert", entityType: "allowance_rate", entityId: rate.id, ip: req.ip });
    return {
      id: rate.id,
      designation: rate.designation,
      perKmRate: Number(rate.perKmRate),
      dailyAllowance: Number(rate.dailyAllowance),
      isActive: rate.isActive,
    };
  });

  app.post("/", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = CreateExpense.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub, role } = req.user;
    const repStatus = await prisma.user.findUnique({ where: { id: sub }, select: { accountStatus: true } });
    if (repStatus?.accountStatus === "LOCKED") {
      return reply.code(403).send({
        error: "account_locked",
        message: "New submissions are restricted while your account is under review. Contact your manager.",
      });
    }

    const { isAllowance, distanceKm, amount: rawAmount, ...rest } = parsed.data;
    if (await isWarehouseUser(req.user) && (rest.visitId || rest.dcrId)) return reply.code(403).send({ error: "Warehouse expenses cannot link field activity." });

    // Resolve final amount + allowance metadata.
    let amount = rawAmount ?? 0;
    let ratePerKm: number | undefined;
    if (isAllowance && distanceKm != null) {
      // On the built-in payroll, km are paid from verified field days at the grade rate, never typed in.
      const pay = await loadExpensePayState(prisma, tenantId);
      if (pay.active && pay.payoutMode === "payslip") {
        return reply.code(409).send({ error: "use_travel_claim", message: "Claim km through travel by payroll period. They are paid from your verified field days." });
      }
      // The person's designation, as the rate cards are named; the sign-in role when there is none.
      const me = await prisma.user.findUnique({ where: { id: sub }, select: { designation: true } });
      const computed = (me?.designation?.trim() ? await computeAllowance(tenantId, me.designation.trim(), distanceKm) : null)
        ?? await computeAllowance(tenantId, role, distanceKm);
      if (!computed) {
        return reply.code(422).send({ error: "no_rate_card", message: "No allowance rate card is configured for your designation." });
      }
      amount = computed.amount;
      ratePerKm = computed.perKmRate;
    }
    if (!amount || amount <= 0) {
      return reply.code(400).send({ error: "invalid_amount", message: "An amount is required." });
    }

    // Addressed to one person the moment it is raised.
    //
    // Null when the submitter has no manager, which surfaces the claim as
    // unassigned rather than routing it to whoever happens to hold the manager
    // role. An approval addressed to everybody is one nobody owns.
    const currentApproverId = await initialApprover(tenantId, sub);

    validateTravelFare({...rest,amount,isAllowance,distanceKm});
    const expense = await prisma.$transaction(async (tx) => {
      const route=await buildExpenseRoute(tx,tenantId,sub);
      const created = await tx.expense.create({
        data: {
          tenantId,
          repId: sub,
          currentApproverId:route?.stages[0]!.userId??currentApproverId,
          ...(route?{approvalRoute:asJson(route),approvalStage:0,approvalVersion:1}:{}),
          ...rest,
          amount,
          isAllowance: isAllowance ?? false,
          ...(distanceKm != null ? { distanceKm } : {}),
          ...(ratePerKm != null ? { ratePerKm } : {}),
        } as never,
        include: INCLUDE,
      });
      await recordApprovalStep(tx, {
        tenantId, entityType: "expense", entityId: created.id,
        action: "submitted", actorId: sub, fromUserId: sub, toUserId: created.currentApproverId,
      });
      if (created.currentApproverId) {
        await recordPayrollNotification(tx, {
          id: randomUUID(), tenantId, userId: created.currentApproverId,
          type: "expense_approval_required", entityId: created.id,
          title: `Expense approval required · ${created.rep.name}`,
          body: expenseDescription(created),
          adminOnly: false, deepLink: `/expenses?expense=${created.id}`,
        });
      }
      return created;
    });
    void enqueueAudit({ tenantId, userId: sub, action: "create", entityType: "expense", entityId: expense.id, ip: req.ip });
    return reply.code(201).send(toDto(expense));
  });

  app.patch('/:id/request-information',{preHandler:app.authenticate},async req=>{
    const {id}=req.params as {id:string};
    return toDto(await requestExpenseInformation(req.user,id,req.body));
  });

  app.patch("/:id/withdraw", { preHandler: app.authenticate }, async (req, reply) => {
    const parsed = z.object({
      expectedRevision: z.number().int().positive(),
      reason: z.string().trim().min(1, "A withdrawal reason is required").max(2000),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Expense" WHERE id = ${id} AND "tenantId" = ${tenantId} FOR UPDATE`;
      if (!rows.length) return { kind: "missing" as const };
      const expense = await tx.expense.findFirst({ where: { id, tenantId }, include: INCLUDE });
      if (!expense) return { kind: "missing" as const };
      if (expense.repId !== sub) return { kind: "forbidden" as const };
      if (expense.status !== "pending" || expense.revision !== parsed.data.expectedRevision) {
        return { kind: "changed" as const };
      }
      const formerApproverId = expense.currentApproverId;
      const previousApproved = await tx.payrollExpenseRevision.findFirst({
        where: { tenantId, expenseId: id, revision: { lt: expense.revision } },
        orderBy: { revision: "desc" },
      });
      const snapshot = previousApproved?.snapshot as Record<string, unknown> | undefined;
      const approvedRoute = expenseRoute.safeParse((snapshot?.approvalEvidence as any)?.route);
      const updated = await tx.expense.update({
        where: { id },
        data: {
          // Withdrawing a correction restores the last immutable approved
          // monetary snapshot. An original pending claim has no such snapshot
          // and becomes withdrawn/read-only.
          status: previousApproved ? "approved" : "withdrawn",
          currentApproverId: null,
          ...(previousApproved ? {
            category: typeof snapshot?.category === "string" ? snapshot.category : expense.category,
            date: typeof snapshot?.date === "string" ? new Date(snapshot.date) : previousApproved.expenseDate,
            amount: previousApproved.amount,
            approvedAt: previousApproved.approvedAt,
            approvedById: previousApproved.approvedById,
            ...(snapshot && 'notes' in snapshot ? { notes: typeof snapshot.notes === 'string' ? snapshot.notes : null } : {}),
            ...(snapshot && 'receiptKey' in snapshot ? { receiptUrl: typeof snapshot.receiptKey === 'string' ? snapshot.receiptKey : null } : {}),
            approvalRoute: approvedRoute.success ? asJson(approvedRoute.data) : Prisma.DbNull,
            approvalStage: approvedRoute.success ? approvedRoute.data.stages.length : 0,
          } : {}),
          approvalVersion: { increment: 1 },
          approvalHistory: asJson([...(Array.isArray(expense.approvalHistory) ? expense.approvalHistory : []), { revision: expense.revision, action: 'withdrawn', stages: [], actorId: sub, at: new Date().toISOString(), comment: parsed.data.reason }]),
          withdrawnAt: new Date(), withdrawalReason: parsed.data.reason,
          revision: { increment: 1 },
        },
        include: INCLUDE,
      });
      await recordApprovalStep(tx, {
        tenantId, entityType: "expense", entityId: id, action: "withdrawn",
        actorId: sub, fromUserId: formerApproverId, toUserId: null,
        comment: parsed.data.reason,
      });
      if (formerApproverId) {
        await tx.notification.updateMany({
          where: { tenantId, userId: formerApproverId, sourceEntityId: id, readAt: null },
          data: { readAt: new Date(), pushRequired: false, pushStatus: "not_required" },
        });
        await recordPayrollNotification(tx, {
          id: randomUUID(), tenantId, userId: formerApproverId,
          type: "expense_withdrawn", entityId: id,
          title: `Expense withdrawn · ${expense.rep.name}`,
          body: parsed.data.reason, adminOnly: false,
          deepLink: `/expenses?expense=${id}`,
        });
      }
      return { kind: "ok" as const, expense: updated };
    });
    if (result.kind === "missing") return reply.code(404).send({ error: "Not found" });
    if (result.kind === "forbidden") return reply.code(403).send({ error: "Only the submitter can withdraw this expense." });
    if (result.kind === "changed") return reply.code(409).send({ error: "expense_changed", message: "This expense was already decided or changed. Refresh and try again." });
    void enqueueAudit({ tenantId, userId: sub, action: "withdraw", entityType: "expense", entityId: id, ip: req.ip });
    return toDto(result.expense);
  });

  /* ── PATCH /:id ── edit pending expense (own, rep only) ──────────────── */
  app.patch("/:id", { preHandler: app.authenticate }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { tenantId, sub } = req.user;
    const parsed = EditExpense.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    if (await isWarehouseUser(req.user) && parsed.data.visitId) return reply.code(403).send({ error: "Warehouse expenses cannot link field visits." });
    const existing = await prisma.expense.findFirst({ where: { id, tenantId, repId: sub } });
    if (!existing) return reply.code(404).send({ error: "Not found" });
    const resubmit=parsed.data.resubmit===true;
    if(existing.status!=="pending"&&!(resubmit&&["rejected","withdrawn"].includes(existing.status)))return reply.code(409).send({error:"Only pending expenses can be edited; rejected or withdrawn claims require explicit resubmission."});
    if(resubmit&&parsed.data.expectedRevision!==existing.revision)return reply.code(409).send({error:"Expense changed. Refresh before resubmitting."});
    validateTravelFare({...existing,...parsed.data});
    const updated=await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Expense" WHERE id=${id} AND "tenantId"=${tenantId} FOR UPDATE`;
      const live=await tx.expense.findFirstOrThrow({where:{id,tenantId}});
      if(live.status!==existing.status||live.revision!==existing.revision)throw Object.assign(new Error('Expense changed. Refresh and retry.'),{statusCode:409});
      const route=await buildExpenseRoute(tx,tenantId,sub);
      const {resubmit:_resubmit,expectedRevision:_expected,...edits}=parsed.data;
      const result=await tx.expense.update({where:{id},data:{...edits,approvalHistory:asJson([...(Array.isArray(live.approvalHistory)?live.approvalHistory:[]),{revision:live.revision,action:'revised',stages:[],actorId:sub,at:new Date().toISOString(),route:live.approvalRoute,details:{amount:Number(live.amount),category:live.category,date:live.date.toISOString(),notes:live.notes}}]),status:'pending',approvedAt:null,approvedById:null,withdrawnAt:null,withdrawalReason:null,...routeData(route),currentApproverId:route?.stages[0]!.userId??await initialApprover(tenantId,sub),revision:{increment:1}},include:INCLUDE});
      await recordApprovalStep(tx,{tenantId,entityType:'expense',entityId:id,action:'submitted',actorId:sub,toUserId:result.currentApproverId,comment:'Expense edited; approval restarted for the new revision.'});
      if(result.currentApproverId)await recordPayrollNotification(tx,{id:randomUUID(),tenantId,userId:result.currentApproverId,entityId:id,adminOnly:false,type:'expense_approval_required',title:'Revised expense awaiting review',body:'Review the new expense revision.',deepLink:`/expenses?expense=${id}`});
      return result;
    });
    void enqueueAudit({ tenantId, userId: sub, action: "edit", entityType: "expense", entityId: id, ip: req.ip });
    return toDto(updated);
  });

  /* ── PATCH /:id/approve ───────────────────────────────────────────────── */
  app.patch(
    "/:id/approve",
    { preHandler: app.authenticate },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const existing = await prisma.expense.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      const allowed = canDecide({
        actorId: sub,
        actorRole: req.user.role,
        currentApproverId: existing.currentApproverId,
        submitterId: existing.repId,
      });
      if (!allowed.ok) {
        return reply.code(403).send(
          allowed.reason === "self_approval"
            ? {
                error: "self_approval",
                message:
                  "You cannot approve an expense you submitted. Another approver must review it.",
              }
            : {
                error: "not_holder",
                message:
                  "This claim is not waiting on you. It sits with the submitter's manager until they decide or escalate it.",
              },
        );
      }
      const parsed = ActionBody.safeParse(req.body);
      const comment = parsed.success ? parsed.data.comment : undefined;
      const expense = await decideExpense(req.user, id, "approved", comment,parsed.success?parsed.data:undefined);
      void enqueueAudit({ tenantId, userId: sub, action: "approve", entityType: "expense", entityId: id, ip: req.ip });
      return toDto(expense);
    },
  );

  /* ── PATCH /:id/reject ────────────────────────────────────────────────── */
  app.patch(
    "/:id/reject",
    { preHandler: app.authenticate },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const existing = await prisma.expense.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      // Same rule as approve, and for the same reasons: an approver is not
      // their own approver, and a manager who is not holding this claim is not
      // its approver either. Rejecting your own claim is not self-payment, but
      // it is still deciding your own case — and it lets a submitter close a
      // claim before anyone else has seen it, then resubmit it differently.
      const allowed = canDecide({
        actorId: sub,
        actorRole: req.user.role,
        currentApproverId: existing.currentApproverId,
        submitterId: existing.repId,
      });
      if (!allowed.ok) {
        return reply.code(403).send(
          allowed.reason === "self_approval"
            ? {
                error: "self_review",
                message:
                  "You cannot decide an expense you submitted. Another approver must review it.",
              }
            : {
                error: "not_holder",
                message:
                  "This claim is not waiting on you. It sits with the submitter's manager until they decide or escalate it.",
              },
        );
      }
      const parsed = ActionBody.safeParse(req.body);
      const comment = parsed.success ? parsed.data.comment : undefined;
      const expense = await decideExpense(req.user, id, "rejected", comment,parsed.success?parsed.data:undefined);
      void enqueueAudit({ tenantId, userId: sub, action: "reject", entityType: "expense", entityId: id, ip: req.ip });
      return toDto(expense);
    },
  );

  /**
   * Hand a claim up one level, without deciding it.
   *
   * The third option an approver has, and the only way an item moves. Nothing
   * escalates on a timer: authority stays where it was put until a person
   * chooses to pass it on, so a claim never changes hands without somebody
   * deciding it should.
   *
   * One level, not to the top. The next approver receives it as an ordinary
   * pending item and faces the same three choices.
   */
  app.patch(
    "/:id/escalate",
    { preHandler: app.requirePermission("expenses", "full") },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { tenantId, sub } = req.user;
      const existing = await prisma.expense.findFirst({ where: { id, tenantId } });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      if(existing.approvalRoute)return reply.code(409).send({error:"shared_approval_route",message:"Approve the current stage or ask an administrator to reassign it. Escalation cannot bypass the configured sequence."});
      if (existing.status !== "pending") {
        return reply.code(409).send({ error: "already_decided" });
      }

      const parsed = ActionBody.safeParse(req.body);
      const comment = parsed.success ? parsed.data.comment : undefined;

      const outcome = await resolveEscalation({
        tenantId,
        actorId: sub,
        actorRole: req.user.role,
        currentApproverId: existing.currentApproverId,
        submitterId: existing.repId,
      });

      if (!outcome.ok) {
        return reply.code(outcome.reason === "no_one_above" ? 409 : 403).send(
          outcome.reason === "no_one_above"
            ? {
                error: "no_one_above",
                // Said plainly rather than failing quietly. An escalate button
                // that appears to work and does nothing is worse than one that
                // explains why it cannot.
                message:
                  "There is nobody above you in the reporting line, so this claim cannot be escalated further. It is yours to approve or reject.",
              }
            : {
                error: "not_holder",
                message: "This claim is not waiting on you.",
              },
        );
      }

      const expense = await prisma.$transaction(async tx => {
        const changed = await tx.expense.updateMany({
          where: { id, tenantId, status: "pending", currentApproverId: existing.currentApproverId, revision: existing.revision },
          data: { currentApproverId: outcome.toUserId, revision: { increment: 1 } },
        });
        if (!changed.count) throw Object.assign(new Error("expense_changed"), { statusCode: 409 });
        await recordApprovalStep(tx, {
          tenantId, entityType: "expense", entityId: id, action: "escalated",
          actorId: sub, fromUserId: existing.currentApproverId,
          toUserId: outcome.toUserId, comment,
        });
        return tx.expense.findFirstOrThrow({ where: { id, tenantId }, include: INCLUDE });
      });
      void enqueueAudit({
        tenantId, userId: sub, action: "escalate",
        entityType: "expense", entityId: id, ip: req.ip,
      });
      return toDto(expense);
    },
  );
};
