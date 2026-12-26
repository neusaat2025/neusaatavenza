import { eligibleExpenseReviewer } from './assigned-reviewer.js';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { isTenantAdmin, type AuthContext } from '../../lib/access-control.js';
import { subtreeUserIds } from '../../lib/hierarchy.js';
import { permissionForUser } from '../../routes/rbac.js';
import { requireTravelClaimOrganization, travelClaimCalendar, travelClaimDeliveries } from './travel-claims.js';
import { buildClaimEvidence, fetchClaimQuote } from './travel-claim-quote.js';
import { transitionClaim, finalReviewer, type ClaimWorkflow, type ClaimAction } from './travel-claim-workflow.js';
import { sourceHash } from './source-contract.js';
import { recordPayrollNotification } from './notifications.js';
import { approvedTravelClaim } from './travel-claim-contract.js';
import {requireRouteFareSubmission,ROUTE_FARE_CAPABILITY} from './route-fares.js';
import {supersedeOlderRevisions} from './workday-outbox.js';
import { amountsByMapping, builtinClaimEvidence, builtinQuote } from './travel-claim-builtin.js';
import { allocatePaySource, paymentStatusFor } from '../hr/payroll/expense-payroll.service.js';
import { tenantToday } from '../hr/leave.service.js';
import { claimPeriod } from './travel-claim-periods.js';

const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const fail=(message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
type DecisionInput={expectedVersion:number;mutationId:string;action:ClaimAction;comment?:string;quoteHash?:string};
async function serializable<T>(work:(tx:Prisma.TransactionClient)=>Promise<T>):Promise<T> {
  for(let attempt=0;;attempt++)try{return await prisma.$transaction(work,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable,timeout:15000});}
  catch(error){if((error as {code?:string}).code!=='P2034'||attempt>=2)throw error;}
}

export async function claimVisibility(actor:AuthContext,db:Prisma.TransactionClient=prisma):Promise<Prisma.TravelClaimWhereInput> {
  const access=await permissionForUser(actor,'travel_claim_approvals');
  if(isTenantAdmin(actor)&&access==='full')return {tenantId:actor.tenantId};
  const ids=access==='none'?[]:await subtreeUserIds(actor.tenantId,actor.sub,{includeSelf:false,db});
  return {tenantId:actor.tenantId,OR:[{employeeId:actor.sub},{managerId:actor.sub},{additionalApproverId:actor.sub},{finalApproverId:actor.sub},{alternateId:actor.sub},...(access==='none'?[]:[{employeeId:{in:ids}}])]};
}

export async function readTravelClaim(actor:AuthContext,id:string) {
  await requireTravelClaimOrganization(actor);
  const claim=await prisma.travelClaim.findFirst({where:{id,...await claimVisibility(actor)},include:{employee:{select:{id:true,name:true}},events:{orderBy:{createdAt:'asc'}},revisions:{orderBy:{revision:'desc'}}}});
  if(!claim)throw fail('Travel claim not found',404);
  return {...claim,days:await travelClaimCalendar(claim),deliveries:await travelClaimDeliveries(claim),payment:claim.connectionId===null?(await paymentStatusFor(actor.tenantId,'travel_claim',[claim.id])).get(claim.id)??null:null};
}

const paidByRoute=(claim:{draft?:unknown})=>(claim.draft as {method?:string}|null|undefined)?.method==='route';
export async function quoteEmployeeClaim(actor:AuthContext,id:string) {
  const claim=await readTravelClaim(actor,id);
  if(paidByRoute(claim)&&['draft','returned','rejected','withdrawn'].includes(claim.state))await requireRouteFareSubmission(prisma,claim);
  // The built-in payroll prices it here; otherwise HRMS does.
  const {evidence,quote}=claim.connectionId===null
    ? await (async()=>{const evidence=await builtinClaimEvidence(prisma,claim);return {evidence,quote:await builtinQuote(prisma,actor.tenantId,evidence)};})()
    : await (async()=>{const evidence=await buildClaimEvidence(prisma,{...claim,connectionId:claim.connectionId!});return {evidence,quote:await fetchClaimQuote(actor.tenantId,claim.connectionId!,evidence.request)};})();
  if(quote.periodHash!==evidence.period.configurationHash)throw fail(`${claim.connectionId===null?'Payroll':'HRMS'} period policy differs from the saved claim`);
  const route=['draft','returned','rejected','withdrawn'].includes(claim.state)
    ? {...claim as ClaimWorkflow,...await routeForSubmission(prisma,claim as ClaimWorkflow)} : claim as ClaimWorkflow;
  const stages=[{stage:'manager',id:route.managerId},...(route.additionalApproverId?[{stage:'additional',id:route.additionalApproverId}]:[]),{stage:'final',id:finalReviewer(route)}];
  const reviewers=await prisma.user.findMany({where:{tenantId:actor.tenantId,id:{in:stages.map(s=>s.id).filter((id):id is string=>!!id)}},select:{id:true,name:true}});
  const approvalRoute=stages.map(s=>({stage:s.stage,reviewerId:s.id,name:reviewers.find(u=>u.id===s.id)?.name??'Reviewer unavailable'}));
  return {version:claim.version,...evidence,quote,approvalRoute};
}

async function routeForSubmission(tx:Prisma.TransactionClient,claim:ClaimWorkflow) {
  const [employee,tenant]=await Promise.all([
    tx.user.findFirst({where:{tenantId:claim.tenantId,id:claim.employeeId,accountStatus:'ACTIVE'}}),
    tx.tenant.findUnique({where:{id:claim.tenantId},select:{settings:true}}),
  ]);
  const settings=(tenant?.settings as any)?.travelClaims;
  const additional=settings?.additionalApproverId===claim.employeeId?settings?.additionalAlternateId:settings?.additionalApproverId;
  if(settings?.additionalApproverId&&(!additional||additional===claim.employeeId))throw fail('Select an independent alternate additional reviewer for this employee');
  const route={additionalApproverId:additional??null,managerId:employee?.managerId??null,finalApproverId:settings?.finalApproverId??null,alternateId:settings?.alternateId??null};
  const workflow={...claim,...route};
  const reviewers=[route.managerId,finalReviewer(workflow),...(route.additionalApproverId?[route.additionalApproverId]:[])];
  for(const id of new Set(reviewers)) {
    if(!id||id===claim.employeeId)throw fail('An independent reporting manager and final approver are required');
    const user=await tx.user.findFirst({where:{id,tenantId:claim.tenantId,accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]}});
    if(!user||!await eligibleExpenseReviewer({tenantId:claim.tenantId,sub:user.id,role:user.role},'travel_claim_approvals'))throw fail('Assigned approver must have travel claim approval permission');
  }
  return route;
}

/** Quote network I/O precedes the transaction. Evidence is rebuilt after locking, so edits,
 * recalculated workdays and enrollment changes cannot be approved using the earlier quote. */
export async function decideTravelClaim(actor:AuthContext,id:string,input:DecisionInput) {
  await requireTravelClaimOrganization(actor);
  const hash=sourceHash({id,actorId:actor.sub,...input});
  const visible=await readTravelClaim(actor,id);
  const receipt=await prisma.travelClaimEvent.findUnique({where:{tenantId_mutationId:{tenantId:actor.tenantId,mutationId:input.mutationId}}});
  if(receipt){if(receipt.claimId!==id||receipt.requestHash!==hash)throw fail('Mutation identity was reused');return {claim:visible,replayed:true};}
  const pricing=['submit','approve'].includes(input.action)?await quoteEmployeeClaim(actor,id):null;
  // Built-in payroll prices the claim itself, so its messages never send people looking for HRMS.
  const hrms=visible.connectionId===null?'':'HRMS ';
  if(pricing&&(pricing.version!==input.expectedVersion||pricing.quote.quoteHash!==input.quoteHash))throw fail(`Refresh and review the current ${hrms}quotation before continuing`);
  const blocking=pricing?.quote.blockers.filter(b=>input.action==='submit'||!['submission_not_open','submission_deadline_expired'].includes(b.code));
  if(pricing&&(!pricing.quote.submissionEnabled||blocking?.length))throw fail(`${hrms?'HRMS claim':'Claim'} submission is not ready; resolve quotation blockers first`);
  return serializable(async tx=>{
    await tx.$queryRaw`SELECT id FROM "TravelClaim" WHERE id=${id} AND "tenantId"=${actor.tenantId} FOR UPDATE`;
    const claim=await tx.travelClaim.findFirst({where:{id,...await claimVisibility(actor,tx)}});
    if(!claim)throw fail('Travel claim not found',404);
    const replay=await tx.travelClaimEvent.findUnique({where:{tenantId_mutationId:{tenantId:actor.tenantId,mutationId:input.mutationId}}});
    if(replay){if(replay.claimId!==id||replay.requestHash!==hash)throw fail('Mutation identity was reused');return {claim,replayed:true};}
    const user=await tx.user.findFirst({where:{id:actor.sub,tenantId:actor.tenantId,accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]}});
    if(!user)throw fail('Active user required',403);
    const tenant=await tx.tenant.findUnique({where:{id:actor.tenantId},select:{settings:true}});
    if((tenant?.settings as any)?.travelClaims?.enabled!==true)throw fail('Travel claims are no longer enabled');
    let workflow=claim as ClaimWorkflow;
    if(input.action==='submit'){
      workflow={...workflow,...await routeForSubmission(tx,workflow)};
      if(paidByRoute(claim))await requireRouteFareSubmission(tx,claim);
      if(workflow.additionalApproverId&&claim.connectionId!==null){
        const connection=await tx.hrmsPayrollConnection.findFirst({where:{id:claim.connectionId,tenantId:actor.tenantId}});
        if(!(connection?.configuration as any)?.capabilities?.includes('travel-claim-additional-approval-v1'))throw fail('Update HRMS and synchronize configuration before submitting claims with an additional reviewer');
      }
    }
    const fullReview=await permissionForUser({...actor,role:user.role},'travel_claim_approvals')==='full';
    const assigned=[workflow.managerId,workflow.additionalApproverId,finalReviewer(workflow)].includes(actor.sub);
    const authority={tenantId:actor.tenantId,id:actor.sub,active:true,canReview:fullReview||(assigned&&await eligibleExpenseReviewer({...actor,role:user.role},'travel_claim_approvals')),reportingEmployeeIds:fullReview?await subtreeUserIds(actor.tenantId,actor.sub,{includeSelf:false,db:tx}):[]};
    const decision=transitionClaim(workflow,authority,input.action,input.expectedVersion,input.comment);
    if(pricing) {
      const evidence=claim.connectionId===null?await builtinClaimEvidence(tx,claim):await buildClaimEvidence(tx,{...claim,connectionId:claim.connectionId});
      if(evidence.evidenceHash!==pricing.evidenceHash)throw fail('Travel evidence changed; refresh the claim');
      if(input.action==='submit') {
        const snapshot={...evidence,submittedAt:new Date().toISOString(),quote:pricing.quote,route:{managerId:workflow.managerId,additionalApproverId:workflow.additionalApproverId??null,finalApproverId:workflow.finalApproverId,alternateId:workflow.alternateId}};
        await tx.travelClaimRevision.create({data:{tenantId:actor.tenantId,claimId:id,revision:decision.revision,snapshot:json(snapshot),payloadHash:sourceHash(snapshot)}});
      } else {
        const revision=await tx.travelClaimRevision.findUnique({where:{tenantId_claimId_revision:{tenantId:actor.tenantId,claimId:id,revision:claim.revision}}});
        const submitted=revision?.snapshot as any;
        if(!submitted||submitted.evidenceHash!==evidence.evidenceHash||submitted.quote?.quoteHash!==pricing.quote.quoteHash)throw fail(`Evidence or ${hrms}pricing changed after submission; return the claim for a new revision`);
      }
    }
    if(decision.state==='approved'&&claim.connectionId===null) {
      // The built-in payroll: the approved price goes into the payments ledger.
      const revision=await tx.travelClaimRevision.findUniqueOrThrow({where:{tenantId_claimId_revision:{tenantId:actor.tenantId,claimId:id,revision:claim.revision}}});
      const submitted=revision.snapshot as any,period=claimPeriod.parse(claim.periodSnapshot);
      const today=await tenantToday(tx,actor.tenantId);
      await allocatePaySource(tx,{tenantId:actor.tenantId,userId:claim.employeeId,sourceType:'travel_claim',sourceId:id,revision:claim.revision,
        sourceDate:period.end<today?period.end:today,approvedOn:today,actorId:actor.sub,amounts:amountsByMapping(submitted.quote),
        detail:{mileage:{periodId:period.id,quoteHash:submitted.quote.quoteHash}}});
    } else if(decision.state==='approved') {
      const connection=await tx.hrmsPayrollConnection.findFirst({where:{id:claim.connectionId!,tenantId:actor.tenantId}});
      const capabilities=(connection?.configuration as any)?.capabilities;
      const required=pricing!.quote.mode==='live'?'travel-claim-live-v1':'travel-claim-shadow-v1';
      if(!connection||!['shadow','live'].includes(connection.mode)||!Array.isArray(capabilities)||!capabilities.includes(required))throw fail('Refresh the HRMS configuration before final approval');
      if(workflow.additionalApproverId&&!capabilities.includes('travel-claim-additional-approval-v1'))throw fail('Refresh HRMS additional approval capability before final approval');
      if(paidByRoute(claim)&&!capabilities.includes(ROUTE_FARE_CAPABILITY))throw fail('Refresh the HRMS route fare capability before final approval');
      const revision=await tx.travelClaimRevision.findUniqueOrThrow({where:{tenantId_claimId_revision:{tenantId:actor.tenantId,claimId:id,revision:claim.revision}}});
      const submitted=revision.snapshot as any,approvedAt=new Date().toISOString();
      const previous=await tx.travelClaimEvent.findMany({where:{tenantId:actor.tenantId,claimId:id,action:'approve',detail:{path:['revision'],equals:claim.revision}},orderBy:{createdAt:'asc'}});
      const approvals=previous.flatMap(event=>((event.detail as any)?.completedStages??[]).map((stage:string)=>({stage,actorId:event.actorId,at:event.createdAt.toISOString()})));
      approvals.push(...decision.completedStages.map(stage=>({stage,actorId:actor.sub,at:approvedAt})));
      const payload=approvedTravelClaim.parse({protocolVersion:1,sourceType:'travel_claim',sourceId:id,revision:claim.revision,employeeUserId:claim.employeeId,
        employeeId:submitted.request.employeeId,
        submittedAt:submitted.submittedAt,approvedAt,request:submitted.request,quoteHash:pricing!.quote.quoteHash,periodHash:pricing!.quote.periodHash,
        route:{managerId:workflow.managerId,...(workflow.additionalApproverId?{additionalApproverId:workflow.additionalApproverId}:{}),finalApproverId:finalReviewer(workflow)},approvals});
      await tx.payrollOutbox.create({data:{tenantId:actor.tenantId,connectionId:claim.connectionId!,sourceType:'travel_claim',sourceId:id,revision:claim.revision,payload:json(payload),payloadHash:sourceHash(payload),status:'pending'}});
      await supersedeOlderRevisions(tx,{connectionId:claim.connectionId!,sourceType:'travel_claim',sourceId:id,revision:claim.revision});
    }
    const updated=await tx.travelClaim.update({where:{id},data:{state:decision.state,version:decision.version,revision:decision.revision,managerId:workflow.managerId,additionalApproverId:workflow.additionalApproverId??null,finalApproverId:workflow.finalApproverId,alternateId:workflow.alternateId}});
    await tx.travelClaimEvent.create({data:{tenantId:actor.tenantId,claimId:id,actorId:actor.sub,mutationId:input.mutationId,requestHash:hash,action:input.action,version:updated.version,detail:json({from:claim.state,to:updated.state,revision:updated.revision,comment:input.comment??'',completedStages:decision.completedStages,quoteHash:pricing?.quote.quoteHash??null})}});
    const recipient=updated.state==='manager_review'?updated.managerId:updated.state==='additional_review'?workflow.additionalApproverId:updated.state==='final_review'?finalReviewer(workflow):updated.employeeId;
    if(recipient)await recordPayrollNotification(tx,{id:sourceHash({claim:id,version:updated.version,recipient}),tenantId:actor.tenantId,userId:recipient,entityId:id,adminOnly:false,type:`hrms.payroll.travel_claim.${updated.state}`,title:'Travel claim updated',body:`Travel claim is ${updated.state.replaceAll('_',' ')}.`,deepLink:`/expenses/travel?claim=${id}`});
    return {claim:updated,replayed:false};
  });
}

export async function startTravelClaimCorrection(actor:AuthContext,id:string,input:{expectedVersion:number;mutationId:string;reason:string}) {
  await requireTravelClaimOrganization(actor);
  if(input.reason.trim().length<10)throw fail('Explain the correction in at least 10 characters',400);
  const hash=sourceHash({id,actorId:actor.sub,action:'correction_started',...input});
  return serializable(async tx=>{
    await tx.$queryRaw`SELECT id FROM "TravelClaim" WHERE id=${id} AND "tenantId"=${actor.tenantId} FOR UPDATE`;
    const claim=await tx.travelClaim.findFirst({where:{id,tenantId:actor.tenantId,employeeId:actor.sub}});
    if(!claim)throw fail('Travel claim not found',404);
    const receipt=await tx.travelClaimEvent.findUnique({where:{tenantId_mutationId:{tenantId:actor.tenantId,mutationId:input.mutationId}}});
    if(receipt){if(receipt.claimId!==id||receipt.requestHash!==hash)throw fail('Mutation identity was reused');return {claim,replayed:true};}
    if(claim.version!==input.expectedVersion||claim.state!=='approved')throw fail('Only the current approved claim can start a correction');
    const updated=await tx.travelClaim.update({where:{id},data:{state:'draft',version:{increment:1}}});
    await tx.travelClaimEvent.create({data:{tenantId:actor.tenantId,claimId:id,actorId:actor.sub,mutationId:input.mutationId,requestHash:hash,action:'correction_started',version:updated.version,detail:json({reason:input.reason,approvedRevision:claim.revision})}});
    // Immutable revisions and previously delivered receipts remain intact. Resubmission
    // increments the revision and requires both approval stages again.
    return {claim:updated,replayed:false};
  });
}

export async function reassignTravelClaim(actor:AuthContext,id:string,input:{expectedVersion:number;mutationId:string;reviewerId:string;reason:string}) {
  await requireTravelClaimOrganization(actor);
  if(!isTenantAdmin(actor)||await permissionForUser(actor,'integrations')!=='full')throw fail('Integration administrator required',403);
  const hash=sourceHash({id,actorId:actor.sub,action:'reassigned',...input});
  return serializable(async tx=>{
    await tx.$queryRaw`SELECT id FROM "TravelClaim" WHERE id=${id} AND "tenantId"=${actor.tenantId} FOR UPDATE`;
    const claim=await tx.travelClaim.findFirst({where:{id,tenantId:actor.tenantId}});
    if(!claim)throw fail('Travel claim not found',404);
    if(claim.employeeId===actor.sub||claim.employeeId===input.reviewerId)throw fail('Cannot reassign your own claim or assign the claimant as reviewer',403);
    const receipt=await tx.travelClaimEvent.findUnique({where:{tenantId_mutationId:{tenantId:actor.tenantId,mutationId:input.mutationId}}});
    if(receipt){if(receipt.claimId!==id||receipt.requestHash!==hash)throw fail('Mutation identity was reused');return {claim,replayed:true};}
    if(claim.version!==input.expectedVersion||!['manager_review','additional_review','final_review'].includes(claim.state))throw fail('Refresh the claim before reassigning its pending stage');
    const reviewer=await tx.user.findFirst({where:{id:input.reviewerId,tenantId:actor.tenantId,accountStatus:'ACTIVE',OR:[{hrmsEmployeeId:null},{hrmsStatus:'active'}]}});
    if(!reviewer||!await eligibleExpenseReviewer({tenantId:actor.tenantId,sub:reviewer.id,role:reviewer.role},'travel_claim_approvals'))throw fail('Select an active manager or eligible claim reviewer');
    const old=claim.state==='manager_review'?claim.managerId:claim.state==='additional_review'?claim.additionalApproverId:finalReviewer(claim as ClaimWorkflow);
    const updated=await tx.travelClaim.update({where:{id},data:{...(claim.state==='manager_review'?{managerId:reviewer.id}:claim.state==='additional_review'?{additionalApproverId:reviewer.id}:{finalApproverId:reviewer.id,alternateId:null}),version:{increment:1}}});
    await tx.travelClaimEvent.create({data:{tenantId:actor.tenantId,claimId:id,actorId:actor.sub,mutationId:input.mutationId,requestHash:hash,action:'reassigned',version:updated.version,detail:json({stage:claim.state,from:old,to:reviewer.id,comment:input.reason,revision:claim.revision})}});
    await recordPayrollNotification(tx,{id:sourceHash({claim:id,version:updated.version,recipient:reviewer.id}),tenantId:actor.tenantId,userId:reviewer.id,entityId:id,adminOnly:false,type:'hrms.payroll.travel_claim.reassigned',title:'Travel claim assigned to you',body:'An administrator assigned the pending approval stage to you.',deepLink:`/expenses/travel?claim=${id}`});
    return {claim:updated,replayed:false};
  });
}
