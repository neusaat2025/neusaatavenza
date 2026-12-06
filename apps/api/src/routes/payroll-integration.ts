import { attendancePresentations } from '../services/payroll/attendance-presentation.js';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import {automationStatus,synchronizeHrmsAutomation,integrationReport} from '../services/payroll/automation.js';
import { z } from 'zod';
import { prisma } from '../db.js';
import { enqueueAudit } from '../queues.js';
import { visibleRepIds } from '../lib/access-control.js';
import { dateOnly } from '../services/payroll/source-contract.js';
import { calculateWorkday } from '../services/payroll/workday-ledger.js';
import { confirmationInput, confirmWorkActivity } from '../services/payroll/confirm-activity.js';
import { refreshEnrolledWorkdays } from '../services/payroll/workday-refresh.js';
import { recheckablePayrollHold, requeueRecheckableHolds, retryablePayrollHold } from '../services/payroll/delivery.js';
import { refreshPayrollConfiguration } from '../services/payroll/configuration.js';
import { payrollCoverage } from '../services/payroll/coverage.js';
import { connectionHealth } from '../services/payroll/connection-health.js';
import { syncNow } from '../services/payroll/sync-now.js';
import { payrollTrace } from '../services/payroll/trace.js';
import { listPayrollEvents, recordPayrollEvent } from '../services/payroll/events.js';
import { waitingApprovals } from '../services/payroll/waiting-approvals.js';
import { permissionFor, permissionForUser } from './rbac.js';
import { decideAttendanceReview, reassignAttendanceReview } from '../services/payroll/attendance-review.js';
import { checkRange } from '../services/hr/field-attendance-sweep.js';
import { attendanceReviewHistories } from '../services/payroll/attendance-review-history.js';

const activityView = z.object({ planEvidence: z.object({ eligible: z.boolean(),
  approvedRevisionId: z.string().optional(), workType: z.string().optional(),
  snapshotDay: z.object({ notes: z.string().nullable().optional() }).optional() }),
  activityEvidence: z.object({ segmentHash: z.string(), verifiedCheckin: z.boolean(), closed: z.boolean(), confirmationId: z.string().nullable(),
    confirmationSummary: z.string().nullable().optional() }),
});

const range = z.object({ from: dateOnly, to: dateOnly, repId: z.string().optional(),
  scope: z.enum(['mine', 'assigned', 'team']).optional() }).refine(
  q => q.to >= q.from && +new Date(q.to) - +new Date(q.from) <= 93 * 86400000,
  'Select a date range of up to 93 days',
);
const reviewDecision = z.object({ action: z.enum(['approve', 'return', 'reject']),
  comment: z.string().trim().min(5, 'Enter at least 5 characters').max(1000), mutationId: z.string().uuid() }).strict();
const reviewReassignment = z.object({ reviewerId: z.string().min(1).max(100),
  reason: z.string().trim().min(5).max(1000), expectedUpdatedAt: z.string().datetime() }).strict();

function payrollNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function payrollIssue(code: unknown) {
  const value = String(code ?? '');
  if (!value) return null;
  if (value.includes('evidence_review')) return 'Attendance evidence needs manager review.';
  if (value === 'shadow_mode') return 'HRMS verification is in progress.';
  if (value.includes('configuration') || value.includes('mapping')) return 'Payroll setup needs administrator attention.';
  if (value.includes('transport') || value.includes('unavailable')) return 'HRMS is temporarily unavailable; Avenza will retry.';
  return 'This contribution needs payroll review.';
}
export const payrollIntegrationRoutes: FastifyPluginAsync = async app => {
  function payrollSchemaPending(error: unknown) {
    if (!error || typeof error !== 'object' || !('code' in error)) return false;
    return ['P2021', 'P2022'].includes(String((error as { code?: unknown }).code));
  }
  function unavailable(reply: FastifyReply, error: unknown) {
    if (!payrollSchemaPending(error)) throw error;
    return reply.code(503).send({
      error: 'payroll_storage_not_ready',
      message: 'Payroll status is temporarily unavailable because the payroll database update has not been applied. Please contact your administrator.',
    });
  }
  async function paymentScope(req:{user:{tenantId:string;sub:string;role:any}}) {
    const employee=await prisma.user.findFirst({where:{tenantId:req.user.tenantId,id:req.user.sub},select:{hrmsEmployeeId:true}});
    if (!employee?.hrmsEmployeeId) return null;
    const types:string[]=[];
    if(await permissionFor(req.user.tenantId,req.user.role,'expenses')!=='none')types.push('expense');
    if(await permissionFor(req.user.tenantId,req.user.role,'travel_attendance')!=='none')types.push('workday');
    return {tenantId:req.user.tenantId,sourceType:{in:types},payload:{path:['employeeId'],equals:employee.hrmsEmployeeId}};
  }
  async function paymentStatements(req:{user:{tenantId:string;sub:string;role:any}}) {
    const where=await paymentScope(req);
    if (!where) return { periods: [], hrmsLinked: false };
    const rows=await prisma.payrollOutbox.findMany({where,orderBy:[{createdAt:'desc'},{revision:'desc'}],take:2000,
      select:{id:true,sourceType:true,sourceId:true,revision:true,status:true,lastErrorCode:true,financialState:true,payload:true,createdAt:true,updatedAt:true}});
    const latest=new Map<string,(typeof rows)[number]>();
    for(const row of rows){const key=`${row.sourceType}:${row.sourceId}`;const prior=latest.get(key);if(!prior||row.revision>prior.revision)latest.set(key,row);}
    const expenseIds=[...latest.values()].filter(row=>row.sourceType==='expense').map(row=>row.sourceId);
    const correctable=new Set(expenseIds.length?(await prisma.expense.findMany({where:{tenantId:req.user.tenantId,repId:req.user.sub,
      id:{in:expenseIds},status:{in:['approved','rejected']},isAllowance:false,OR:[{distanceKm:null},{distanceKm:0}]},select:{id:true}})).map(e=>e.id):[]);
    const periods=new Map<string,{period:string;eligibleAmount:number;includedAmount:number;paidAmount:number;knownAmountCount:number;
      amountPendingCount:number;issueCount:number;lastUpdatedAt:string;contributions:any[]}>();
    for(const row of latest.values()){
      const payload=(row.payload??{}) as Record<string,any>;
      const financial=(row.financialState??{}) as Record<string,any>;
      const sourceDate=String(financial.sourceDate??payload.workDate??payload.expenseDate??row.createdAt.toISOString()).slice(0,10);
      const entries=Array.isArray(financial.entries)?financial.entries as Record<string,any>[]:[];
      const entryPeriods=[...new Set(entries.map(entry=>`${entry.year}-${String(entry.month).padStart(2,'0')}`))];
      const sourcePeriods=entryPeriods.length?entryPeriods:[sourceDate.slice(0,7)];
      for(const period of sourcePeriods){
        if(!/^\d{4}-\d{2}$/.test(period))continue;
        const matching=entries.filter(entry=>`${entry.year}-${String(entry.month).padStart(2,'0')}`===period);
        const expenseAmount=row.sourceType==='expense'?payrollNumber(payload.amount):null;
        const total=matching.length?matching.reduce((sum,entry)=>sum+(payrollNumber(entry.amount)??0),0):payrollNumber(financial.totalAmount)??expenseAmount;
        const paid=matching.length?matching.filter(entry=>entry.status==='paid').reduce((sum,entry)=>sum+(payrollNumber(entry.amount)??0),0):payrollNumber(financial.paidAmount)??0;
        const included=matching.length?matching.reduce((sum,entry)=>sum+(payrollNumber(entry.amount)??0),0):
          ['included','paid','external_settled'].includes(String(financial.state))?(total??0):0;
        const state=String(financial.state??row.status);
        const issue=payrollIssue(financial.reason??row.lastErrorCode);
        const current=periods.get(period)??{period,eligibleAmount:0,includedAmount:0,paidAmount:0,knownAmountCount:0,
          amountPendingCount:0,issueCount:0,lastUpdatedAt:row.updatedAt.toISOString(),contributions:[]};
        if(total===null)current.amountPendingCount+=1;else{current.eligibleAmount+=total;current.knownAmountCount+=1;}
        current.includedAmount+=included;current.paidAmount+=paid;if(issue)current.issueCount+=1;
        if(row.updatedAt.toISOString()>current.lastUpdatedAt)current.lastUpdatedAt=row.updatedAt.toISOString();
        const paidAt=matching.map(entry=>entry.paidAt).filter(Boolean).sort().at(-1)??financial.externalSettlement?.date??null;
        current.contributions.push({id:row.id,kind:row.sourceType==='expense'?'expense':'travel_mileage',
          label:row.sourceType==='expense'?String(payload.categoryCode??'Expense').replaceAll('_',' '):'Travel & mileage',
          sourceDate,state:issue?'needs_attention':state,totalAmount:total,paidAmount:paid,
          outstandingAmount:total===null?null:Math.max(0,total-paid),distanceKm:row.sourceType==='workday'&&payload.verifiedMetres!=null?Number(payload.verifiedMetres)/1000:null,
          actualHours:row.sourceType==='workday'&&payload.actualMinutes!=null?Number(payload.actualMinutes)/60:null,
          paidAt,paymentReference:financial.externalSettlement?.reference??null,issueMessage:issue,
          canCorrect:row.sourceType==='expense'&&correctable.has(row.sourceId)});
        periods.set(period,current);
      }
    }
    return {hrmsLinked:true,periods:[...periods.values()].sort((a,b)=>b.period.localeCompare(a.period)).map(period=>{
      const outstanding=Math.max(0,period.eligibleAmount-period.paidAmount);
      const status=period.issueCount?'needs_attention':period.paidAmount>0&&outstanding>0?'partially_paid':
        period.knownAmountCount>0&&outstanding===0?'paid':period.includedAmount>0?'included':'eligible';
      return {...period,status,outstandingAmount:outstanding,currency:'INR'};
    })};
  }
  app.get('/payments', { preHandler: app.requirePermission('payroll_status', 'read') }, async(req,reply)=>{
    const parsed=z.object({page:z.coerce.number().int().min(1).max(100000).default(1)}).safeParse(req.query);
    if(!parsed.success)return reply.code(400).send({error:'Invalid page'});
    try {
      const where=await paymentScope(req);
      if (!where) return {items:[],total:0,page:parsed.data.page,hrmsLinked:false};
      const [items,total]=await Promise.all([prisma.payrollOutbox.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:50,skip:(parsed.data.page-1)*50,select:{id:true,sourceType:true,sourceId:true,revision:true,status:true,lastErrorCode:true,financialState:true,createdAt:true}}),prisma.payrollOutbox.count({where})]);
      return {items,total,page:parsed.data.page,hrmsLinked:true};
    } catch (error) { return unavailable(reply, error); }
  });
  app.get('/payments/summary', { preHandler: app.requirePermission('payroll_status', 'read') }, async(req,reply)=>{
    try{return await paymentStatements(req);}catch(error){return unavailable(reply,error);}
  });
  app.get('/payments/summary/:period', { preHandler: app.requirePermission('payroll_status', 'read') }, async(req,reply)=>{
    const parsed=z.object({period:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)}).safeParse(req.params);
    if(!parsed.success)return reply.code(400).send({error:'invalid_payroll_period',message:'Choose a valid payroll month.'});
    try{const result=await paymentStatements(req);const period=result.periods.find(item=>item.period===parsed.data.period);
      if(!period)return reply.code(404).send({error:'payroll_period_not_found',message:'No payroll contributions were found for this month.'});
      return {hrmsLinked:result.hrmsLinked,period};}catch(error){return unavailable(reply,error);}
  });
  app.get('/payments/:id', { preHandler: app.requirePermission('payroll_status', 'read') }, async(req,reply)=>{
    try {
      const {id}=req.params as {id:string};
      const scope=await paymentScope(req);
      if (!scope) return reply.code(404).send({error:'Payment record not found'});
      const item=await prisma.payrollOutbox.findFirst({where:{...scope,id},select:{id:true,sourceType:true,sourceId:true,revision:true,status:true,lastErrorCode:true,financialState:true,createdAt:true}});
      if(!item)return reply.code(404).send({error:'Payment record not found'});
      const history=await prisma.payrollSettlementEvent.findMany({where:{tenantId:req.user.tenantId,outboxId:id},orderBy:{stateVersion:'asc'},select:{id:true,payload:true,receivedAt:true}});
      const access=await permissionFor(req.user.tenantId,req.user.role,'expenses');
      const expense=item.sourceType==='expense'&&['write','full'].includes(access)?await prisma.expense.findFirst({where:{id:item.sourceId,tenantId:req.user.tenantId,repId:req.user.sub,status:{in:['approved','rejected']},isAllowance:false,OR:[{distanceKm:null},{distanceKm:0}]},select:{revision:true,amount:true}}):null;
      return {item,history,correction:expense?{expectedRevision:expense.revision,amount:Number(expense.amount)}:null};
    } catch (error) { return unavailable(reply, error); }
  });
  const integrationAdmin = [app.requireRole(['admin', 'super_admin']), app.requirePermission('integrations', 'full')];
  app.get('/attendance-policy', { preHandler: integrationAdmin }, async req => ({ connections: await prisma.hrmsPayrollConnection.findMany({
    where: { tenantId: req.user.tenantId }, select: { id: true, externalId: true, attendancePolicyFrom: true, configuration: true, configurationFetchedAt: true },
  }) }));
  app.post('/attendance-policy', { preHandler: integrationAdmin }, async (req, reply) => {
    const body = z.object({ connectionId: z.string().min(1), effectiveFrom: dateOnly, reason: z.string().trim().min(5).max(500) }).strict().parse(req.body);
    return prisma.$transaction(async tx => {
      const connection = await tx.hrmsPayrollConnection.findFirst({ where: { tenantId: req.user.tenantId, id: body.connectionId } });
      if (!connection) return reply.code(404).send({ error: 'Connection not found' });
      if (connection.attendancePolicyFrom) return reply.code(409).send({ error: 'Attendance policy has already been adopted. Its historical boundary is preserved.' });
      const capabilities = (connection.configuration as { capabilities?: string[] } | null)?.capabilities ?? [];
      if (!capabilities.includes('approved-work-attendance-v1') || !connection.configurationFetchedAt || Date.now() - +connection.configurationFetchedAt > 10 * 60000)
        return reply.code(409).send({ error: 'Deploy HRMS attendance support and use Sync now before adopting this policy.' });
      if (!connection.automationSyncedAt || connection.automationError || Date.now() - +connection.automationSyncedAt > 10 * 60000)
        return reply.code(409).send({ error: 'A recent successful HRMS configuration acknowledgment is required. Use Sync now before adopting this policy.' });
      const saved = await tx.hrmsPayrollConnection.updateMany({ where: { id: connection.id, tenantId: req.user.tenantId, attendancePolicyFrom: null },
        data: { attendancePolicyFrom: new Date(body.effectiveFrom), attendanceSweepCursor: null } });
      if (!saved.count) return reply.code(409).send({ error: 'Attendance policy changed; refresh this page.' });
      await tx.auditLog.create({ data: { tenantId: req.user.tenantId, userId: req.user.sub, action: 'adopt', entityType: 'attendance_policy', entityId: connection.id,
        diff: { policyVersion: 1, effectiveFrom: body.effectiveFrom, reason: body.reason } } });
      return { enabled: true, effectiveFrom: body.effectiveFrom };
    });
  });
  app.get('/automation', {preHandler:integrationAdmin}, async req=>automationStatus(req.user.tenantId));
  app.get('/automation/reports', {preHandler:integrationAdmin}, async req=>{
    const query=z.object({connectionId:z.string().min(1),kind:z.enum(['attendance','travel','payments']),from:dateOnly,to:dateOnly,mode:z.enum(['all','shadow','live']).optional(),outcome:z.string().max(80).optional(),employeeId:z.string().uuid().optional(),departmentId:z.string().uuid().optional(),divisionId:z.string().uuid().optional()}).strict().parse(req.query);
    if(query.kind!=='attendance'&&await permissionForUser(req.user,'travel_claim_approvals')!=='full')throw Object.assign(new Error('Travel claim approval access required'),{statusCode:403});
    return integrationReport(req.user.tenantId,query);
  });
  app.post('/automation/sync', {preHandler:integrationAdmin,config:{rateLimit:{max:3,timeWindow:'1 minute'}}},async req=>synchronizeHrmsAutomation(req.user.tenantId));
  app.get('/configuration', { preHandler: integrationAdmin }, async req => {
    const items = await prisma.hrmsPayrollConnection.findMany({ where: { tenantId:req.user.tenantId },
      select:{id:true,externalId:true,mode:true,timezone:true,lastRunDate:true,configurationFetchedAt:true,configuration:true,_count:{select:{enrollments:true}}} });
    // Whether the background worker sends anything at all: it runs only when one
    // of these flags is set (shared .env with the worker process).
    const syncEnabled = process.env.HRMS_PAYROLL_SHADOW_SYNC_ENABLED === 'true' || process.env.HRMS_PAYROLL_SYNC_ENABLED === 'true';
    return { items, syncEnabled, postingEnabled:process.env.HRMS_PAYROLL_SYNC_ENABLED==='true'&&items.some(c=>c.mode==='live') };
  });
  app.post('/configuration/refresh', { preHandler: integrationAdmin, config:{rateLimit:{max:3,timeWindow:'1 minute'}} }, async (req,reply) => {
    const parsed = z.object({ externalId:z.string().uuid(),reason:z.string().trim().min(5).max(500) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({error:parsed.error.flatten()});
    try {
      const result = await refreshPayrollConfiguration(req.user.tenantId,parsed.data.externalId,req.user.sub,parsed.data.reason);
      // A fresh import is when a mapping or rate fixed in HRMS should show: re-check those receipts.
      const connection = await prisma.hrmsPayrollConnection.findFirst({ where: { tenantId: req.user.tenantId, externalId: parsed.data.externalId }, select: { id: true } });
      const rechecking = connection ? await requeueRecheckableHolds(connection.id) : 0;
      await recordPayrollEvent({ tenantId: req.user.tenantId, connectionId: connection?.id, kind: 'configuration_import',
        status: 'success', actorId: req.user.sub,
        message: `Imported ${result.enrollments} enrollment period(s) from HRMS.${result.skipped.length ? ` ${result.skipped.length} employee(s) with no Avenza user were skipped.` : ''}${rechecking ? ` ${rechecking} held item(s) queued for re-check.` : ''}`,
        detail: { enrollments: result.enrollments, skipped: result.skipped.length, configurationVersion: result.configurationVersion, postingEnabled: result.postingEnabled, rechecking } });
      return { ...result, rechecking };
    } catch (error) {
      // The reason a rejected import left no trace at all: the audit row is
      // written only after every validation passes, and nothing caught this.
      await recordPayrollEvent({ tenantId: req.user.tenantId, kind: 'configuration_import', status: 'failed',
        actorId: req.user.sub, message: (error as Error).message, detail: { externalId: parsed.data.externalId } });
      throw error;
    }
  });
  app.post('/workdays/refresh', { preHandler: app.requirePermission('travel_attendance', 'read'),
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const parsed = range.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const allowed = await visibleRepIds(req.user, { includeSelf: true });
    if (parsed.data.repId && allowed && !allowed.includes(parsed.data.repId)) return reply.code(403).send({ error: 'Forbidden' });
    const connections = await prisma.hrmsPayrollConnection.findMany({ where: { tenantId: req.user.tenantId, mode: {in:['shadow','live']} } });
    let successful = 0, failed = 0, truncated = false;
    for (const connection of connections) {
      if (successful + failed >= 100) { truncated = true; break; }
      const result = await refreshEnrolledWorkdays({ tenantId: req.user.tenantId, connectionId: connection.id,
        from: new Date(parsed.data.from), to: new Date(parsed.data.to), maxRows: 100 - successful - failed,
        ...(parsed.data.repId ? { repIds: [parsed.data.repId] } : allowed ? { repIds: allowed } : {}) });
      successful += result.successful; failed += result.failures.length; truncated ||= result.truncated;
    }
    // Days that become attendance here. The two never overlap.
    const own = await checkRange(req.user.tenantId, parsed.data, parsed.data.repId ? [parsed.data.repId] : allowed, 100 - successful - failed);
    successful += own.checked - own.failed; failed += own.failed; truncated ||= own.more;
    return { successful, failed, truncated };
  });
  app.get('/workdays', { preHandler: app.requirePermission('travel_attendance', 'read') }, async (req, reply) => {
    const parsed = range.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const allowed = await visibleRepIds(req.user, { includeSelf: true });
    if (parsed.data.repId && allowed && !allowed.includes(parsed.data.repId)) return reply.code(403).send({ error: 'Forbidden' });
    const allItems = await prisma.verifiedWorkday.findMany({ where: {
      tenantId: req.user.tenantId, workDate: { gte: new Date(parsed.data.from), lte: new Date(parsed.data.to) },
      ...(parsed.data.repId ? { repId: parsed.data.repId } : allowed ? { repId: { in: allowed } } : {}),
    }, orderBy: [{ sessionId: 'asc' }, { revision: 'desc' }], distinct: ['sessionId'],
      select: { id: true, repId: true, workDate: true, recordedMetres: true, verifiedMetres: true,
        actualMinutes: true, attendanceStatus: true, reasons: true, createdAt: true, revision: true,
        sessionId: true, evidenceHash: true, calculation: true, attendanceReview: { select: { id: true, status: true,
          currentReviewerId: true, decisionComment: true, decidedById: true, decidedAt: true, createdAt: true, updatedAt: true } } },
    });
    const queueCounts = {
      mine: allItems.filter(item => item.repId === req.user.sub).length,
      assigned: allItems.filter(item => item.attendanceReview?.status === 'pending' &&
        item.attendanceReview.currentReviewerId === req.user.sub && item.repId !== req.user.sub).length,
      team: allItems.filter(item => item.repId !== req.user.sub).length,
    };
    let items = allItems;
    if (parsed.data.scope === 'mine') items = allItems.filter(item => item.repId === req.user.sub);
    if (parsed.data.scope === 'assigned') items = allItems.filter(item => item.attendanceReview?.status === 'pending' &&
      item.attendanceReview.currentReviewerId === req.user.sub && item.repId !== req.user.sub);
    if (parsed.data.scope === 'team') items = allItems.filter(item => item.repId !== req.user.sub);
    const reviewHistories = await attendanceReviewHistories(req.user.tenantId, items.map(item => item.sessionId));
    const userIds = [...new Set(items.flatMap(i => [i.repId, i.attendanceReview?.currentReviewerId,
      i.attendanceReview?.decidedById].filter((id): id is string => !!id)))];
    const reps = await prisma.user.findMany({ where: { tenantId: req.user.tenantId, id: { in: userIds } }, select: { id: true, name: true } });
    const names = new Map(reps.map(r => [r.id, r.name]));
    // An approval revision (sent so HRMS gets the manager's decision) carries no
    // review row of its own; show the review it came from.
    const approvalReviewIds = items.filter(i => !i.attendanceReview)
      .map(i => (i.calculation as { managerApproval?: { reviewId?: string } } | null)?.managerApproval?.reviewId)
      .filter((id): id is string => !!id);
    if (approvalReviewIds.length) {
      const reviews = await prisma.workdayAttendanceReview.findMany({ where: { tenantId: req.user.tenantId, id: { in: approvalReviewIds } },
        select: { id: true, status: true, currentReviewerId: true, decisionComment: true, decidedById: true, decidedAt: true, createdAt: true, updatedAt: true } });
      const byId = new Map(reviews.map(r => [r.id, r]));
      for (const item of items) {
        const reviewId = (item.calculation as { managerApproval?: { reviewId?: string } } | null)?.managerApproval?.reviewId;
        if (!item.attendanceReview && reviewId && byId.has(reviewId)) item.attendanceReview = byId.get(reviewId)!;
      }
      const deciders = reviews.map(r => r.decidedById).filter((id): id is string => !!id && !names.has(id));
      if (deciders.length) (await prisma.user.findMany({ where: { tenantId: req.user.tenantId, id: { in: deciders } }, select: { id: true, name: true } }))
        .forEach(u => names.set(u.id, u.name));
    }
    const canReassignReview = ['admin', 'super_admin'].includes(req.user.role) &&
      await permissionFor(req.user.tenantId, req.user.role, 'travel_attendance') !== 'none';
    const presentations = await attendancePresentations(req.user.tenantId, items);
    return { queueCounts, items: items.sort((a,b) => +b.workDate - +a.workDate).map(({ calculation, ...item }) => {
      const parsed = activityView.safeParse(calculation);
      const plan = parsed.success ? parsed.data.planEvidence : null;
      const activity = parsed.success ? parsed.data.activityEvidence : null;
      const review = item.attendanceReview ? { ...item.attendanceReview,
        reviewerName: item.attendanceReview.currentReviewerId ? names.get(item.attendanceReview.currentReviewerId) ?? 'Reviewer' : null,
        decidedByName: item.attendanceReview.decidedById ? names.get(item.attendanceReview.decidedById) ?? 'Reviewer' : null,
        allowedActions: item.attendanceReview.status === 'pending' && item.repId !== req.user.sub &&
          item.attendanceReview.currentReviewerId === req.user.sub
          ? ['approve', 'return', 'reject'] : [],
        canReassign: canReassignReview && item.attendanceReview.status === 'pending' && item.repId !== req.user.sub } : null;
      const canSubmitOutcome = item.repId === req.user.sub && plan?.eligible === true &&
        ['office', 'meeting', 'training', 'travel'].includes(plan.workType ?? '') &&
        (((calculation as any)?.attendanceDecision?.assessment?.recordedSession === true) || (activity?.verifiedCheckin === true && activity.closed)) && !activity?.confirmationId;
      return { ...item, attendanceReview: review, repName: names.get(item.repId) ?? 'Employee',
        reviewTimeline: reviewHistories.get(item.sessionId) ?? [],
        workType: plan?.workType ?? null, approvedRevisionId: plan?.approvedRevisionId ?? null,
        segmentHash: activity?.segmentHash ?? null, activityConfirmed: !!activity?.confirmationId,
        plannedActivity: plan?.snapshotDay?.notes ?? null, completedOutcome: activity?.confirmationSummary ?? null,
        outcomeState: activity?.confirmationId ? 'submitted' : canSubmitOutcome ? 'required' : 'not_required',
        currentOwner: review?.reviewerName ?? null,
        allowedReviewActions: review?.allowedActions ?? [],
        canSubmitOutcome, canConfirmActivity: canSubmitOutcome, ...presentations.get(item.id) };
    }) };
  });
  app.get('/workdays/:workdayId', { preHandler: app.requirePermission('travel_attendance', 'read') }, async (req, reply) => {
    const { workdayId } = req.params as { workdayId: string };
    const item = await prisma.verifiedWorkday.findFirst({ where: { id: workdayId, tenantId: req.user.tenantId },
      select: { id: true, repId: true, workDate: true, recordedMetres: true, verifiedMetres: true,
        actualMinutes: true, attendanceStatus: true, reasons: true, createdAt: true, revision: true,
        sessionId: true, evidenceHash: true, calculation: true, attendanceReview: { select: { id: true, status: true,
          currentReviewerId: true, decisionComment: true, decidedById: true, decidedAt: true, createdAt: true, updatedAt: true } } } });
    if (!item) return reply.code(404).send({ error: 'workday_not_found', message: 'Attendance workday not found.' });
    const visible = await visibleRepIds(req.user, { includeSelf: true });
    if (visible && !visible.includes(item.repId)) return reply.code(403).send({ error: 'Forbidden' });
    const ids = [item.repId, item.attendanceReview?.currentReviewerId, item.attendanceReview?.decidedById]
      .filter((id): id is string => !!id);
    const users = await prisma.user.findMany({ where: { tenantId: req.user.tenantId, id: { in: ids } }, select: { id: true, name: true } });
    const names = new Map(users.map(user => [user.id, user.name]));
    const reviewHistories = await attendanceReviewHistories(req.user.tenantId, [item.sessionId]);
    const presentations = await attendancePresentations(req.user.tenantId, [item]);
    const calculation = activityView.safeParse(item.calculation);
    const plan = calculation.success ? calculation.data.planEvidence : null;
    const activity = calculation.success ? calculation.data.activityEvidence : null;
    const canReassignReview = ['admin', 'super_admin'].includes(req.user.role) &&
      await permissionFor(req.user.tenantId, req.user.role, 'travel_attendance') !== 'none';
    const review = item.attendanceReview ? { ...item.attendanceReview,
      reviewerName: item.attendanceReview.currentReviewerId ? names.get(item.attendanceReview.currentReviewerId) ?? 'Reviewer' : null,
      decidedByName: item.attendanceReview.decidedById ? names.get(item.attendanceReview.decidedById) ?? 'Reviewer' : null,
      allowedActions: item.attendanceReview.status === 'pending' && item.repId !== req.user.sub &&
        item.attendanceReview.currentReviewerId === req.user.sub ? ['approve', 'return', 'reject'] : [],
      canReassign: canReassignReview && item.attendanceReview.status === 'pending' && item.repId !== req.user.sub } : null;
    const canSubmitOutcome = item.repId === req.user.sub && plan?.eligible === true &&
      ['office', 'meeting', 'training', 'travel'].includes(plan.workType ?? '') &&
      (((item.calculation as any)?.attendanceDecision?.assessment?.recordedSession === true) || (activity?.verifiedCheckin === true && activity.closed)) && !activity?.confirmationId;
    const { calculation: _calculation, ...plain } = item;
    return { item: { ...plain, attendanceReview: review, repName: names.get(item.repId) ?? 'Employee',
      reviewTimeline: reviewHistories.get(item.sessionId) ?? [],
      workType: plan?.workType ?? null, approvedRevisionId: plan?.approvedRevisionId ?? null,
      segmentHash: activity?.segmentHash ?? null, activityConfirmed: !!activity?.confirmationId,
      plannedActivity: plan?.snapshotDay?.notes ?? null, completedOutcome: activity?.confirmationSummary ?? null,
      outcomeState: activity?.confirmationId ? 'submitted' : canSubmitOutcome ? 'required' : 'not_required',
      currentOwner: review?.reviewerName ?? null, allowedReviewActions: review?.allowedActions ?? [],
      canSubmitOutcome, canConfirmActivity: canSubmitOutcome, ...presentations.get(item.id) } };
  });
  app.post('/workdays/:workdayId/review', { preHandler: app.requirePermission('travel_attendance', 'read'),
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const parsed = reviewDecision.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', message: 'Review comment is required.',
      fields: parsed.error.flatten().fieldErrors });
    const { workdayId } = req.params as { workdayId: string };
    const review = await prisma.workdayAttendanceReview.findFirst({ where: { tenantId: req.user.tenantId,
      verifiedWorkdayId: workdayId }, select: { id: true, repId: true, currentReviewerId: true, status: true } });
    if (!review) return reply.code(404).send({ error: 'attendance_review_not_found', message: 'Attendance review not found.' });
    const visible = await visibleRepIds(req.user, { includeSelf: true });
    if (visible && !visible.includes(review.repId)) return reply.code(403).send({ error: 'Forbidden' });
    const assigned = review.currentReviewerId === req.user.sub;
    if (review.repId === req.user.sub) return reply.code(403).send({ error: 'SELF_REVIEW_FORBIDDEN',
      message: 'You cannot review your own attendance.' });
    if (!assigned) return reply.code(403).send({ error: 'REVIEW_NOT_ASSIGNED',
      message: 'This attendance review is assigned to another reviewer.' });
    if (review.status !== 'pending') return reply.code(409).send({ error: 'review_already_decided',
      message: 'This attendance review has already been decided.' });
    const item = await decideAttendanceReview({ tenantId: req.user.tenantId, reviewId: review.id,
      actorId: req.user.sub, ...parsed.data });
    return { item };
  });
  app.get('/workdays/:workdayId/review/reviewers', { preHandler: app.requireRole(['admin', 'super_admin']) }, async (req, reply) => {
    const access = await permissionFor(req.user.tenantId, req.user.role, 'travel_attendance');
    if (access === 'none') return reply.code(403).send({ error: 'Forbidden' });
    const { workdayId } = req.params as { workdayId: string };
    const review = await prisma.workdayAttendanceReview.findFirst({ where: { tenantId: req.user.tenantId,
      verifiedWorkdayId: workdayId }, select: { repId: true, status: true } });
    if (!review) return reply.code(404).send({ error: 'attendance_review_not_found', message: 'Attendance review not found.' });
    if (review.status !== 'pending') return { items: [] };
    const users = await prisma.user.findMany({ where: { tenantId: req.user.tenantId, id: { not: review.repId },
      accountStatus: 'ACTIVE', OR: [{ hrmsEmployeeId: null }, { hrmsStatus: 'active' }] },
      orderBy: [{ name: 'asc' }], take: 500, select: { id: true, name: true, designation: true, role: true } });
    const items = [];
    for (const user of users) if (await permissionFor(req.user.tenantId, user.role, 'travel_attendance') !== 'none') items.push(user);
    return { items };
  });
  app.post('/workdays/:workdayId/review/reassign', { preHandler: app.requireRole(['admin', 'super_admin']),
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const parsed = reviewReassignment.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_error', message: 'Reviewer, reason and current version are required.',
      fields: parsed.error.flatten().fieldErrors });
    const access = await permissionFor(req.user.tenantId, req.user.role, 'travel_attendance');
    if (access === 'none') return reply.code(403).send({ error: 'Forbidden' });
    const { workdayId } = req.params as { workdayId: string };
    const review = await prisma.workdayAttendanceReview.findFirst({ where: { tenantId: req.user.tenantId,
      verifiedWorkdayId: workdayId }, select: { id: true } });
    if (!review) return reply.code(404).send({ error: 'attendance_review_not_found', message: 'Attendance review not found.' });
    const item = await reassignAttendanceReview({ tenantId: req.user.tenantId, reviewId: review.id,
      actorId: req.user.sub, reviewerId: parsed.data.reviewerId, reason: parsed.data.reason,
      expectedUpdatedAt: new Date(parsed.data.expectedUpdatedAt) });
    return { item };
  });
  app.post('/workdays/:sessionId/confirm-activity', { preHandler: app.requirePermission('travel_attendance', 'read') }, async (req, reply) => {
    const parsed = confirmationInput.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { sessionId } = req.params as { sessionId: string };
    const confirmation = await confirmWorkActivity(req.user.tenantId, req.user.sub, sessionId, parsed.data);
    // Confirmation is durable even if a later refresh fails. The daily worker
    // also reconciles its effect; retrying the same mutation returns its receipt.
    await calculateWorkday(req.user.tenantId, sessionId);
    return { confirmation };
  });
  app.get('/outbox', { preHandler: integrationAdmin }, async (req, reply) => {
    const parsed = z.object({ status: z.enum(['pending', 'retry', 'held', 'accepted', 'superseded', 'excluded']).optional(),
      page: z.coerce.number().int().min(1).max(10000).default(1) }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const where = { tenantId: req.user.tenantId, ...(parsed.data.status ? { status: parsed.data.status } : {}) };
    const [items, total] = await Promise.all([
      prisma.payrollOutbox.findMany({ where, orderBy: { createdAt: 'asc' }, take: 50, skip: (parsed.data.page - 1) * 50,
        select: { id: true, sourceId: true, sourceType: true, revision: true, status: true, attempts: true,
          lastErrorCode: true, nextAttemptAt: true, receiptId: true, createdAt: true } }),
      prisma.payrollOutbox.count({ where }),
    ]);
    const connection = await prisma.hrmsPayrollConnection.findFirst({ where: { tenantId: req.user.tenantId, mode: { in: ['shadow', 'live'] } },
      select: { mode: true }, orderBy: { updatedAt: 'desc' } });
    return { items, total, mode: connection?.mode ?? null };
  });
  /** Is the connection to HRMS able to send at all, and if not, why and what to do. */
  app.get('/health', { preHandler: integrationAdmin }, async req => connectionHealth(req.user.tenantId));
  /** Prepare recent days and send now, any time of day, and say what happened. */
  app.post('/sync-now', { preHandler: integrationAdmin, config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async req => {
    const result = await syncNow(req.user.tenantId, new Date(), fetch, req.user.sub);
    void enqueueAudit({ tenantId: req.user.tenantId, userId: req.user.sub, action: 'sync_now', entityType: 'payroll_integration',
      entityId: req.user.tenantId, diff: { ok: result.ok, prepared: result.prepared, newlyReceived: result.newlyReceived, failedDays: result.failedDays }, ip: req.ip })
      .catch(() => undefined);
    return result;
  });
  /** Every field day with the whole chain and a plain verdict: the "why is this not in HRMS" view. */
  app.get('/trace', { preHandler: integrationAdmin }, async (req, reply) => {
    const parsed = z.object({ from: dateOnly.optional(), to: dateOnly.optional(), repId: z.string().max(40).optional(),
      onlyProblems: z.enum(['true','false']).optional() }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const to = parsed.data.to ? new Date(`${parsed.data.to}T00:00:00.000Z`) : today;
    const from = parsed.data.from ? new Date(`${parsed.data.from}T00:00:00.000Z`) : new Date(+to - 29 * 86400000);
    if (from > to || +to - +from > 92 * 86400000) return reply.code(400).send({ error: 'Choose a range of up to 93 days.' });
    return payrollTrace(req.user.tenantId, from, to, {
      ...(parsed.data.repId ? { repId: parsed.data.repId } : {}),
      onlyProblems: parsed.data.onlyProblems !== 'false',
    });
  });

  /** What the integration actually did: imports, manual syncs, nightly runs, deliveries. */
  app.get('/activity', { preHandler: integrationAdmin }, async (req, reply) => {
    const parsed = z.object({ kind: z.string().max(40).optional(), status: z.enum(['success','partial','failed']).optional(),
      page: z.coerce.number().int().min(1).max(10000).default(1) }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    return listPayrollEvents(req.user.tenantId, parsed.data);
  });

  /** Days HRMS is holding for an approval that belongs here, not to HR. */
  app.get('/approvals-waiting', { preHandler: app.requirePermission('travel_attendance', 'read') },
    async req => waitingApprovals(req.user.tenantId));

  /** Which enrolled field days reached HRMS, per date, and why the rest did not. */
  app.get('/coverage', { preHandler: integrationAdmin }, async (req, reply) => {
    const parsed = z.object({ from: dateOnly.optional(), to: dateOnly.optional() }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const to = parsed.data.to ? new Date(`${parsed.data.to}T00:00:00.000Z`) : today;
    const from = parsed.data.from ? new Date(`${parsed.data.from}T00:00:00.000Z`) : new Date(+to - 29 * 86400000);
    if (from > to || +to - +from > 92 * 86400000) return reply.code(400).send({ error: 'Choose a range of up to 93 days.' });
    return payrollCoverage(req.user.tenantId, from, to);
  });
  app.get('/incidents', { preHandler: integrationAdmin }, async (req, reply) => {
    const parsed = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1),
      status: z.enum(['open', 'recovered']).default('open') }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const where = { tenantId: req.user.tenantId, status: parsed.data.status };
    const [items, total] = await Promise.all([
      prisma.payrollIntegrationIncident.findMany({ where, orderBy: { lastFailedAt: 'desc' },
        take: 50, skip: (parsed.data.page - 1) * 50 }),
      prisma.payrollIntegrationIncident.count({ where }),
    ]);
    return { items, total };
  });
  app.post('/outbox/:id/retry', { preHandler: integrationAdmin }, async (req, reply) => {
    const parsed = z.object({ reason: z.string().trim().min(5).max(500) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    return prisma.$transaction(async tx => {
      const updated = await tx.payrollOutbox.updateMany({ where: { id, tenantId: req.user.tenantId,
        status: { in: ['retry', 'held'] }, leaseToken: null,
        // Retrying transport is not permission to waive invalid category/overlap
        // evidence; a receipt is re-checked only when HRMS setup could change it.
        OR: [retryablePayrollHold, recheckablePayrollHold] },
        data: { status: 'retry', nextAttemptAt: new Date() } });
      if (!updated.count) return reply.code(409).send({ error: 'source_correction_required', message: 'Re-sending this item would not change it. Follow the guidance shown for its reason.' });
      await tx.auditLog.create({ data: { tenantId: req.user.tenantId, userId: req.user.sub,
        action: 'retry', entityType: 'payroll_outbox', entityId: id, diff: { reason: parsed.data.reason } } });
      return { ok: true };
    });
  });
  /** What a reviewer needs to decide a travel/allowance claim: the claim, and that day's verified km. */
  app.get('/outbox/:id/context', { preHandler: integrationAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await prisma.payrollOutbox.findFirst({ where: { id, tenantId: req.user.tenantId, sourceType: 'expense' } });
    if (!row) return reply.code(404).send({ error: 'Not found' });
    const expense = await prisma.expense.findFirst({ where: { id: row.sourceId, tenantId: req.user.tenantId },
      select: { id: true, repId: true, date: true, category: true, amount: true, notes: true, status: true,
        isAllowance: true, distanceKm: true, ratePerKm: true, rep: { select: { name: true } } } });
    if (!expense) return reply.code(404).send({ error: 'Expense not found' });
    const day = new Date(expense.date); day.setUTCHours(0, 0, 0, 0);
    const [workday, sameDay] = await Promise.all([
      prisma.verifiedWorkday.findFirst({ where: { tenantId: req.user.tenantId, repId: expense.repId, workDate: day },
        orderBy: { revision: 'desc' }, select: { verifiedMetres: true, recordedMetres: true, revision: true, attendanceStatus: true } }),
      prisma.expense.findMany({ where: { tenantId: req.user.tenantId, repId: expense.repId, id: { not: expense.id },
        date: { gte: day, lt: new Date(+day + 86400000) } }, select: { id: true, category: true, amount: true, status: true } }),
    ]);
    return { item: { id: row.id, status: row.status, reason: row.lastErrorCode, revision: row.revision, payload: row.payload },
      expense: { ...expense, amount: Number(expense.amount), ratePerKm: expense.ratePerKm === null ? null : Number(expense.ratePerKm),
        repName: expense.rep?.name ?? null },
      workday: workday ? { ...workday, verifiedKm: Math.round(workday.verifiedMetres / 10) / 100 } : null,
      sameDay: sameDay.map((e) => ({ ...e, amount: Number(e.amount) })) };
  });
  /**
   * Journey overlap: a travel, allowance or distance claim could pay the same
   * journey twice alongside verified-km mileage. A reviewer releases it to
   * payroll, or excludes it (paid outside payroll / covered by mileage).
   */
  app.post('/outbox/:id/journey-review', { preHandler: integrationAdmin }, async (req, reply) => {
    const parsed = z.object({ decision: z.enum(['release', 'exclude']), reason: z.string().trim().min(5).max(500) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { id } = req.params as { id: string };
    return prisma.$transaction(async tx => {
      const updated = await tx.payrollOutbox.updateMany({ where: { id, tenantId: req.user.tenantId, sourceType: 'expense',
        status: 'held', lastErrorCode: 'journey_overlap_review_required', receiptId: null, leaseToken: null },
        data: parsed.data.decision === 'release'
          ? { status: 'pending', lastErrorCode: null, nextAttemptAt: new Date() }
          : { status: 'excluded', lastErrorCode: 'journey_overlap_excluded' } });
      if (!updated.count) return reply.code(409).send({ error: 'not_awaiting_journey_review', message: 'This item is not waiting for a journey review.' });
      await tx.auditLog.create({ data: { tenantId: req.user.tenantId, userId: req.user.sub,
        action: `journey_review_${parsed.data.decision}`, entityType: 'payroll_outbox', entityId: id, diff: { reason: parsed.data.reason } } });
      return { ok: true, status: parsed.data.decision === 'release' ? 'pending' : 'excluded' };
    });
  });
  app.post('/workdays/:sessionId/recalculate', { preHandler: integrationAdmin }, async req => {
    const { sessionId } = req.params as { sessionId: string };
    const day = await prisma.fieldDaySession.findFirstOrThrow({ where: { id: sessionId, tenantId: req.user.tenantId } });
    const enrollment = await prisma.hrmsPayrollEnrollment.findFirst({ where: { tenantId: req.user.tenantId,
      repId: day.mrId, effectiveFrom: { lte: day.workDate }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day.workDate } }] } });
    if (!enrollment) throw Object.assign(new Error('Employee is not enrolled for this workday'), { statusCode: 409 });
    return { item: await calculateWorkday(req.user.tenantId, sessionId) };
  });
};
