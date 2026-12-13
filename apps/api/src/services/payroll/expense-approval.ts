import { eligibleExpenseReviewer } from './assigned-reviewer.js';
import {expenseRoute,buildExpenseRoute,routeData,advanceExpenseRoute,decisionToken,asJson} from './general-expense-workflow.js';
import {permissionForUser} from '../../routes/rbac.js';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { canDecide, recordApprovalStep } from '../approval-routing.service.js';
import type { AuthContext } from '../../lib/access-control.js';
import { categoryCode, expenseContribution, sourceHash } from './source-contract.js';
import { recordPayrollNotification } from './notifications.js';
import { supersedeOlderRevisions } from './workday-outbox.js';
import { initialApprover } from '../approval-routing.service.js';
import { z } from 'zod';
import { expenseDescription } from '../../lib/expense-label.js';
import { allocateExpense } from '../hr/payroll/expense-payroll.service.js';

export const expenseCorrection = z.object({expectedRevision:z.number().int().positive(),amount:z.number().positive().max(100000).refine(v=>Math.abs(v*100-Math.round(v*100))<0.000001,'Use at most two decimal places'),reason:z.string().trim().min(10).max(1000)}).strict();
/** Correct the claim through its original approval workflow. Previous approved
 * snapshots and payments remain valid until a new revision is approved and
 * payroll finance explicitly resolves its adjustment. Never edit a paid source. */
export async function reviseExpense(actor:AuthContext,id:string,input:unknown) {
  const parsed=expenseCorrection.safeParse(input);if(!parsed.success)throw fail('Enter a valid amount, revision and correction reason (10–1000 characters)',400);
  const v=parsed.data,holder=await initialApprover(actor.tenantId,actor.sub);
  return prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "Expense" WHERE id=${id} AND "tenantId"=${actor.tenantId} FOR UPDATE`;
    const e=await tx.expense.findFirst({where:{id,tenantId:actor.tenantId,repId:actor.sub}});
    if(!e)throw fail('Expense not found',404);
    const user=await tx.user.findFirst({where:{id:actor.sub,tenantId:actor.tenantId,accountStatus:'ACTIVE'}});
    if(!user||(user.hrmsEmployeeId&&user.hrmsStatus!=='active'))throw fail('Active employee required',403);
    if(!['approved','rejected'].includes(e.status)||e.revision!==v.expectedRevision)throw fail('Expense changed. Refresh before submitting a correction.',409);
    if(e.isAllowance||Number(e.distanceKm??0)>0)throw fail('Combined travel allowances require finance review; do not replace their calculated amount.',409);
    if(!e.approvalRoute&&!await tx.payrollExpenseRevision.findFirst({where:{tenantId:actor.tenantId,expenseId:id}}))throw fail('Historical settlement must be reconciled before correcting this expense.',409);
    if(!holder||holder===actor.sub||!await tx.user.findFirst({where:{id:holder,tenantId:actor.tenantId,accountStatus:'ACTIVE',role:{in:['manager','admin','super_admin']},OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]}}))throw fail('An active reporting manager is required. Ask an administrator to correct your reporting assignment.',409);
    const route=await buildExpenseRoute(tx,actor.tenantId,actor.sub);
    const updated=await tx.expense.update({where:{id},data:{...routeData(route),amount:v.amount,revision:{increment:1},status:'pending',approvedAt:null,approvedById:null,approverComment:null,currentApproverId:route?.stages[0]!.userId??holder},include:{rep:{select:{name:true}},visit:{include:{doctor:{select:{name:true,city:true}}}}}});
    await recordApprovalStep(tx,{tenantId:actor.tenantId,entityType:'expense',entityId:id,action:'submitted',actorId:actor.sub,toUserId:holder,comment:`Correction of revision ${e.revision}: ${v.reason}`});
    await recordPayrollNotification(tx,{id:sourceHash({tenantId:actor.tenantId,expenseId:id,revision:updated.revision,action:'correction_submitted'}),tenantId:actor.tenantId,userId:holder,entityId:id,adminOnly:false,type:'hrms.payroll.expense.correction_submitted',title:'Expense correction awaiting review',body:`An amended expense amount requires your review. Previous approved payment history is retained.`,deepLink:`/expenses?expense=${id}`});
    return updated;
  });
}

const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

/** Called inside the approval transaction; no network/Redis dependency here. */
export async function snapshotApprovedExpense(tx: Prisma.TransactionClient, expenseId: string, tenantId: string) {
  const expense = await tx.expense.findFirstOrThrow({ where: { id: expenseId, tenantId } });
  if (expense.status !== 'approved' || !expense.approvedAt || !expense.approvedById) throw fail('approval_snapshot_required', 409);
  const code = categoryCode(expense.category);
  const snapshot = {
    expenseId, revision: expense.revision, repId: expense.repId, category: expense.category,
    categoryCode: code, date: expense.date.toISOString(), amount: expense.amount.toFixed(2),
    approvedById: expense.approvedById, approvedAt: expense.approvedAt.toISOString(),
    isAllowance: expense.isAllowance, distanceKm: expense.distanceKm,
    notes: expense.notes ?? null, receiptKey: expense.receiptUrl ?? null,
    receiptReference: expense.receiptUrl ? `expenses/${expense.id}/receipt` : null,
    ...(expense.approvalRoute?{approvalEvidence:{route:expense.approvalRoute,decisions:(Array.isArray(expense.approvalHistory)?expense.approvalHistory:[]).filter((v:any)=>v.revision===expense.revision&&v.action==='approved'),ownerId:expense.repId}}:{}),
  };
  const revision = await tx.payrollExpenseRevision.create({ data: {
    tenantId, expenseId, revision: expense.revision, repId: expense.repId, categoryCode: code,
    expenseDate: expense.date, amount: expense.amount, approvedById: expense.approvedById,
    approvedAt: expense.approvedAt, snapshot, payloadHash: sourceHash(snapshot),
  } });
  await enqueueExpenseRevision(tx, revision);
  // Companies on the built-in payroll: into the payments ledger (does nothing with an external HRMS).
  await allocateExpense(tx, tenantId, expenseId, expense.approvedById);
}

/** Also used by reconciliation: older approved revisions are not forgotten. */
export async function enqueueExpenseRevision(tx: Prisma.TransactionClient, revision: {
  tenantId: string; expenseId: string; revision: number; repId: string; expenseDate: Date;
  categoryCode: string | null; amount: Prisma.Decimal; approvedAt: Date; approvedById: string;
  settlementStatus: string; snapshot: Prisma.JsonValue;
}) {
  if (revision.settlementStatus !== 'unpaid') return;
  const enrollments = await tx.hrmsPayrollEnrollment.findMany({ where: {
    tenantId: revision.tenantId, repId: revision.repId, effectiveFrom: { lte: revision.expenseDate },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: revision.expenseDate } }],
  }, include: { connection: true }, orderBy: { connectionId: 'asc' } });
  // Multiple connections/overlapping enrollment must not result in double payment.
  const overlapping = enrollments.length > 1;
  // Preserve the approval and put a single non-deliverable source in resolution.
  // A configuration problem must not become a second approval decision.
  for (const enrollment of enrollments.slice(0, 1)) {
    if (enrollment.connection.tenantId !== revision.tenantId) throw fail('connection_scope_mismatch', 409);
    const snapshot = revision.snapshot as Record<string, Prisma.JsonValue>;
    const payload = {
      protocolVersion: 1 as const, sourceType: 'expense' as const, sourceId: revision.expenseId,
      revision: revision.revision, employeeId: enrollment.hrmsEmployeeId,
      expenseDate: revision.expenseDate.toISOString().slice(0, 10), categoryCode: revision.categoryCode,
      amount: revision.amount.toFixed(2), currency: 'INR' as const,
      approvedById: revision.approvedById, approvedAt: revision.approvedAt.toISOString(),
      receiptReference: typeof snapshot.receiptReference === 'string' ? snapshot.receiptReference : null,
      ...(snapshot.approvalEvidence?{approvalEvidence:snapshot.approvalEvidence}:{}),
    };
    const parsed = expenseContribution.safeParse(payload);
    const overlapsFare=revision.categoryCode==='travel_fares'&&(await tx.verifiedWorkday.count({where:{tenantId:revision.tenantId,repId:revision.repId,workDate:new Date(revision.expenseDate.toISOString().slice(0,10)),verifiedMetres:{gt:0}}})>0||await tx.expense.count({where:{tenantId:revision.tenantId,repId:revision.repId,date:revision.expenseDate,status:'approved',id:{not:revision.expenseId},OR:[{isAllowance:true},{distanceKm:{gt:0}}]}})>0);
    const hold = snapshot.approvalEvidence&&!(enrollment.connection.configuration as any)?.capabilities?.includes('general-expense-approvals-v1')?'general_expense_capability_required':overlapsFare?'journey_overlap_review_required':overlapping ? 'overlapping_payroll_enrollment'
      : !revision.categoryCode ? 'category_mapping_required'
      : revision.categoryCode === 'travel' || snapshot.isAllowance === true || Number(snapshot.distanceKm ?? 0) > 0
        ? 'journey_overlap_review_required' : !parsed.success ? 'invalid_expense_payload' : null;
    await tx.payrollOutbox.upsert({
      where: { connectionId_sourceType_sourceId_revision: { connectionId: enrollment.connectionId,
        sourceType: 'expense', sourceId: revision.expenseId, revision: revision.revision } },
      update: {}, // Accepted/pending payloads are immutable even during repair.
      create: { tenantId: revision.tenantId, connectionId: enrollment.connectionId, sourceType: 'expense',
        sourceId: revision.expenseId, revision: revision.revision, payload, payloadHash: sourceHash(payload),
        status: hold ? 'held' : 'pending', lastErrorCode: hold },
    });
    await supersedeOlderRevisions(tx, { connectionId: enrollment.connectionId, sourceType: 'expense',
      sourceId: revision.expenseId, revision: revision.revision });
  }
}

export async function decideExpense(actor: AuthContext, id: string, decision: 'approved' | 'rejected', comment?: string,token?:unknown) {
  return prisma.$transaction(async tx => {
    // Row lock serializes approval, editing, rejection and escalation.
    await tx.$queryRaw`SELECT id FROM "Expense" WHERE id = ${id} AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
    const expense = await tx.expense.findFirst({ where: { id, tenantId: actor.tenantId } });
    if (!expense) throw fail('Expense not found', 404);
    const activeActor = await tx.user.findFirst({ where: { id: actor.sub, tenantId: actor.tenantId, accountStatus: 'ACTIVE' } });
    if (!activeActor || (activeActor.hrmsEmployeeId && activeActor.hrmsStatus !== 'active') || (!expense.approvalRoute&&!['manager', 'admin', 'super_admin'].includes(activeActor.role))) throw fail('Forbidden', 403);
    if(expense.approvalRoute){
      const parsedToken=decisionToken.safeParse(token);
      if(!parsedToken.success)throw fail('Update the app to review expenses using the shared approval sequence.',409);
      if(expense.status!=='pending'||parsedToken.data.expectedRevision!==expense.revision||parsedToken.data.expectedApprovalVersion!==expense.approvalVersion)throw fail('Expense changed. Refresh before deciding.',409);
      if(!await eligibleExpenseReviewer({...actor,role:activeActor.role},'expenses'))throw fail('Eligible assigned reviewer required',403);
      if(expense.currentApproverId!==actor.sub)throw fail('This approval stage is assigned to another reviewer.',403);
      const route=expenseRoute.parse(expense.approvalRoute);
      const progress=advanceExpenseRoute(route,expense.approvalStage,actor.sub,expense.repId);
      const final=decision==='approved'&&progress.final;
      const next=decision==='rejected'?null:route.stages[progress.next]?.userId??null;
      const at=new Date();
      const history=[...(Array.isArray(expense.approvalHistory)?expense.approvalHistory:[]),{revision:expense.revision,version:expense.approvalVersion,action:decision,stages:decision==='approved'?progress.completed:[route.stages[expense.approvalStage]!.stage],actorId:actor.sub,at:at.toISOString(),comment:comment??null,policyVersion:route.policyVersion}];
      const updated=await tx.expense.update({where:{id},data:{status:decision==='rejected'?'rejected':final?'approved':'pending',approvalStage:decision==='approved'?progress.next:expense.approvalStage,approvalVersion:{increment:1},approvalHistory:asJson(history),currentApproverId:next,approverComment:comment??null,...(final?{approvedAt:at,approvedById:actor.sub}:{})},include:{rep:{select:{name:true}},visit:{include:{doctor:{select:{name:true,city:true}}}}}});
      await recordApprovalStep(tx,{tenantId:actor.tenantId,entityType:'expense',entityId:id,action:decision,actorId:actor.sub,fromUserId:expense.currentApproverId,toUserId:next,comment});
      if(final)await snapshotApprovedExpense(tx,id,actor.tenantId);
      for(const userId of [expense.repId,...(next?[next]:[])])await recordPayrollNotification(tx,{id:sourceHash({id,version:updated.approvalVersion,userId}),tenantId:actor.tenantId,userId,entityId:id,adminOnly:false,type:'expense_stage_decided',title:final?'Expense approved':decision==='rejected'?'Expense rejected':'Expense approval advanced',body:next?'The expense is awaiting its next reviewer.':'Open Expenses to view the decision and payment status.',deepLink:`/expenses?expense=${id}`});
      return updated;
    }
    if(await permissionForUser({...actor,role:activeActor.role},'expenses')!=='full')throw fail('Full Expenses permission required for legacy approvals',403);
    const allowed = canDecide({ actorId: actor.sub, actorRole: activeActor.role,
      submitterId: expense.repId, currentApproverId: expense.currentApproverId });
    if (!allowed.ok) throw fail(allowed.reason, 403);
    if (expense.status !== 'pending') throw fail('already_decided', 409);
    const updated = await tx.expense.update({ where: { id }, data: {
      status: decision, currentApproverId: null, approverComment: comment ?? null,
      ...(decision === 'approved' ? { approvedAt: new Date(), approvedById: actor.sub } : {}),
    }, include: { rep: { select: { name: true } }, visit: { include: { doctor: { select: { name: true } } } } } });
    await recordApprovalStep(tx, { tenantId: actor.tenantId, entityType: 'expense', entityId: id,
      action: decision, actorId: actor.sub, fromUserId: expense.currentApproverId, comment });
    if (decision === 'approved') await snapshotApprovedExpense(tx, id, actor.tenantId);
    await recordPayrollNotification(tx, {
      id:sourceHash({tenantId:actor.tenantId,expenseId:id,revision:expense.revision,decision,userId:expense.repId}),
      tenantId:actor.tenantId,userId:expense.repId,entityId:id,adminOnly:false,type:`hrms.payroll.expense.${decision}`,
      title:`Expense ${decision}`,body:`Your ${expenseDescription(updated)} was ${decision}. ${decision==='approved' ? 'Approval is not confirmation of payment. ' : ''}Open Expenses to view the decision and comments.`,
      deepLink:`/expenses?expense=${id}`,
    });
    return updated;
  });
}

/** Return to the employee without approving or delivering any revision. The legacy
 * status remains rejected for older clients; the explicit outcome lives in history. */
export async function requestExpenseInformation(actor:AuthContext,id:string,input:unknown) {
 const parsed=decisionToken.extend({comment:z.string().trim().min(5).max(2000)}).strict().safeParse(input);
 if(!parsed.success)throw fail('Refresh the claim and explain what information is needed (at least 5 characters).',400);
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "Expense" WHERE id=${id} AND "tenantId"=${actor.tenantId} FOR UPDATE`;
  const e=await tx.expense.findFirst({where:{id,tenantId:actor.tenantId}});
  if(!e)throw fail('Expense not found',404);
  const user=await tx.user.findFirst({where:{id:actor.sub,tenantId:actor.tenantId,accountStatus:'ACTIVE'}});
  if(!user||(user.hrmsEmployeeId&&user.hrmsStatus!=='active')||(e.approvalRoute?!await eligibleExpenseReviewer({...actor,role:user.role},'expenses'):await permissionForUser({...actor,role:user.role},'expenses')!=='full')||e.repId===actor.sub||e.currentApproverId!==actor.sub)throw fail('Only the assigned reviewer can request more information.',403);
  if(e.status!=='pending'||e.revision!==parsed.data.expectedRevision||e.approvalVersion!==parsed.data.expectedApprovalVersion)throw fail('Expense changed. Refresh before deciding.',409);
  if(e.approvalRoute)advanceExpenseRoute(expenseRoute.parse(e.approvalRoute),e.approvalStage,actor.sub,e.repId);
  const stage=e.approvalRoute?expenseRoute.parse(e.approvalRoute).stages[e.approvalStage]?.stage:'manager';
  const history=[...(Array.isArray(e.approvalHistory)?e.approvalHistory:[]),{action:'information_requested',revision:e.revision,stages:[stage],actorId:actor.sub,at:new Date().toISOString(),comment:parsed.data.comment}];
  const updated=await tx.expense.update({where:{id},data:{status:'rejected',currentApproverId:null,approverComment:parsed.data.comment,approvedAt:null,approvedById:null,approvalVersion:{increment:1},approvalHistory:asJson(history)},include:{rep:{select:{name:true}},visit:{include:{doctor:{select:{name:true,city:true}}}}}});
  await recordApprovalStep(tx,{tenantId:actor.tenantId,entityType:'expense',entityId:id,action:'information_requested',actorId:actor.sub,fromUserId:actor.sub,toUserId:e.repId,comment:parsed.data.comment});
  await recordPayrollNotification(tx,{id:sourceHash({id,revision:e.revision,version:e.approvalVersion,action:'information_requested'}),tenantId:actor.tenantId,userId:e.repId,entityId:id,adminOnly:false,type:'expense_information_requested',title:'More information needed for your expense',body:parsed.data.comment,deepLink:`/expenses?expense=${id}`});
  return updated;
 });
}
