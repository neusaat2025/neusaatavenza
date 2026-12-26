import { claimCalendar } from './travel-claim-calendar.js';
import { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import type { AuthContext } from '../../lib/access-control.js';
import { fetchTravelClaimPeriods, claimPeriod } from './travel-claim-periods.js';
import { validateTravelClaimDraft } from './travel-claim-draft.js';
import { sourceHash } from './source-contract.js';
import { builtInPayActive, paymentStatusFor } from '../hr/payroll/expense-payroll.service.js';
import { builtinCalendar, builtinPeriods } from './travel-claim-builtin.js';
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const fail=(message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
/**
 * With an external HRMS, the server flag and the HRMS mapping decide. On the
 * built-in payroll (Enterprise, no HRMS connected), the company's own setting
 * and an active HR employee record do (travel-claim-builtin.ts).
 */
/** What the web and mobile apps ask before showing travel claims: the company's setting, plus either
 * the server-wide flag (claims priced by an external HRMS) or the built-in payroll. */
export async function travelClaimAvailability(tenantId:string) {
 if(process.env.TRAVEL_CLAIMS_ENABLED!=='true'&&!await builtInPayActive(prisma,tenantId))return {enabled:false,routeFareEnabled:false};
 const tenant=await prisma.tenant.findUnique({where:{id:tenantId},select:{settings:true}});
 const settings=(tenant?.settings as any)?.travelClaims;
 return {enabled:settings?.enabled===true,routeFareEnabled:settings?.enabled===true&&settings?.routeFareEnabled===true};
}
export async function requireTravelClaimOrganization(actor:AuthContext) {
 const builtin=await builtInPayActive(prisma,actor.tenantId);
 if(!builtin&&process.env.TRAVEL_CLAIMS_ENABLED!=='true')throw fail('Travel claims are not enabled',404);
 const [tenant,user]=await Promise.all([
   prisma.tenant.findUnique({where:{id:actor.tenantId},select:{settings:true}}),
   prisma.user.findFirst({where:{tenantId:actor.tenantId,id:actor.sub,accountStatus:'ACTIVE'},select:{hrmsEmployeeId:true,hrmsStatus:true,employeeProfile:{select:{status:true}}}}),
 ]);
 if((tenant?.settings as any)?.travelClaims?.enabled!==true)throw fail('Travel claims are not enabled for this organization',404);
 if(!user||(user.hrmsEmployeeId&&user.hrmsStatus!=='active'))throw fail('An active user is required',403);
 return {...user,builtin};
}
export async function requireTravelClaims(actor:AuthContext) {
 const user=await requireTravelClaimOrganization(actor);
 if(user.builtin){
  if(user.employeeProfile?.status!=='active')throw fail('An active HR employee record is required',403);
  return user;
 }
 if(!user.hrmsEmployeeId||user.hrmsStatus!=='active')throw fail('An active HRMS employee mapping is required',403);
 return {...user,hrmsEmployeeId:user.hrmsEmployeeId};
}
/** The claimant is still active: with an HRMS, also its mapping. */
const activeClaimant=(tx:Prisma.TransactionClient,tenantId:string,id:string,builtin:boolean)=>
 tx.user.findFirst({where:{tenantId,id,accountStatus:'ACTIVE',...(builtin?{employeeProfile:{status:'active'}}:{hrmsStatus:'active'})}});
export async function employeeClaimPeriods(actor:AuthContext) {
 const user=await requireTravelClaimOrganization(actor);
 const unavailable=(code:string,message:string)=>({periods:[] as Array<zPeriod>,diagnostic:{code,message}});
 type zPeriod = import('zod').infer<typeof claimPeriod> & {localConnectionId:string|null;submissionEnabled:boolean};
 if(user.builtin){
  if(user.employeeProfile?.status!=='active')return unavailable('employee_record_missing','You have no active HR employee record. Ask HR to add you.');
  const periods=(await builtinPeriods(prisma,actor.tenantId)).map(p=>({...p,localConnectionId:null,submissionEnabled:true}));
  return {periods,diagnostic:null};
 }
 if(!user.hrmsEmployeeId)return unavailable('employee_mapping_missing','Your HRMS employee mapping is missing. Ask your administrator to synchronize the employee directory.');
 const [integration,enrollments]=await Promise.all([
  prisma.hrmsIntegration.findUnique({where:{tenantId:actor.tenantId}}),
  prisma.hrmsPayrollEnrollment.findMany({where:{tenantId:actor.tenantId,repId:actor.sub,hrmsEmployeeId:user.hrmsEmployeeId},include:{connection:true}}),
 ]);
 if(!integration?.isEnabled)return unavailable('integration_paused','The HRMS connection is paused. Your administrator can review its status.');
 if(!enrollments.length)return unavailable('enrollment_sync_pending','No synchronized HRMS enrollment is available yet. Your administrator can check employee eligibility and synchronization.');
 const connections=new Map(enrollments.filter(e=>e.connection.mode!=='disabled').map(e=>[e.connectionId,e.connection]));
 const output:zPeriod[]=[];
 let disabled=false,upgrade=false;
 for(const [connectionId,c] of connections) {
  const catalogue=await fetchTravelClaimPeriods(integration.baseUrl,integration.apiKey,c.externalId);
  disabled ||= !catalogue.enabled;
  upgrade ||= 'unavailableReason' in catalogue;
  for(const p of catalogue.periods) {
   const spans=enrollments.filter(e=>e.connectionId===connectionId&&e.effectiveFrom.toISOString().slice(0,10)<=p.end&&(!e.effectiveTo||e.effectiveTo.toISOString().slice(0,10)>=p.start));
   if(spans.length)output.push({...p,localConnectionId:connectionId,submissionEnabled:catalogue.enabled&&p.submissionsEnabled!==false});
  }
 }
 return {periods:output.sort((a,b)=>b.start.localeCompare(a.start)),diagnostic:output.length?null:unavailable(
  upgrade?'hrms_upgrade_required':disabled?'claims_disabled':'period_preparation_pending',
  upgrade?'HRMS needs the travel-period update.':disabled?'HRMS claim submissions are disabled. Ask your administrator to complete claim setup.':'HRMS has not prepared a payroll period overlapping your enrollment. Your administrator can review period preparation.'
 ).diagnostic};
}
export async function createTravelClaim(actor:AuthContext,periodId:string) {
 const {periods}=await employeeClaimPeriods(actor);
 const selected=periods.find(p=>p.id===periodId);
 if(!selected)throw fail('HRMS period is not available for this employee',404);
 const {localConnectionId,submissionEnabled,...period}=selected;
 return prisma.$transaction(async tx=>{
  // This lock returns PostgreSQL void. Execute it without deserializing a result
  // set (Prisma $queryRaw fails with P2010 before a draft can be opened).
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`travel-claim:${actor.tenantId}:${actor.sub}:${periodId}`},0))`;
  const existing=await tx.travelClaim.findUnique({where:{tenantId_employeeId_periodId:{tenantId:actor.tenantId,employeeId:actor.sub,periodId}}});
  if(existing)return existing;
  const active=await activeClaimant(tx,actor.tenantId,actor.sub,localConnectionId===null);
  if(!active)throw fail('Active employee required',403);
  const claim=await tx.travelClaim.create({data:{tenantId:actor.tenantId,employeeId:actor.sub,connectionId:localConnectionId,periodId,periodSnapshot:json(period),draft:json({note:'',adjustments:[],expenses:[]})}});
  await tx.travelClaimEvent.create({data:{tenantId:actor.tenantId,claimId:claim.id,mutationId:`created:${claim.id}`,requestHash:sourceHash({periodId}),actorId:actor.sub,action:'created',version:claim.version,detail:{}}});
  return claim;
 });
}
export async function saveTravelClaim(actor:AuthContext,id:string,input:{expectedVersion:number;mutationId:string;draft:unknown}) {
 const claimant=await requireTravelClaims(actor);
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "TravelClaim" WHERE id=${id} AND "tenantId"=${actor.tenantId} FOR UPDATE`;
  const claim=await tx.travelClaim.findFirst({where:{id,tenantId:actor.tenantId,employeeId:actor.sub}});
  if(!claim)throw fail('Travel claim not found',404);
  const active=await activeClaimant(tx,actor.tenantId,actor.sub,claim.connectionId===null&&claimant.builtin);
  if(!active)throw fail('Active employee required',403);
  const period=claimPeriod.parse(claim.periodSnapshot);
  const draft=validateTravelClaimDraft(input.draft,period);
  const hash=sourceHash({id,actorId:actor.sub,action:'saved',expectedVersion:input.expectedVersion,draft});
  const receipt=await tx.travelClaimEvent.findUnique({where:{tenantId_mutationId:{tenantId:actor.tenantId,mutationId:input.mutationId}}});
  if(receipt){if(receipt.requestHash!==hash)throw fail('Mutation identity was reused for a different edit');return {claim,replayed:true};}
  if(claim.version!==input.expectedVersion)throw fail('Claim changed; refresh before saving');
  if(!['draft','returned','rejected','withdrawn'].includes(claim.state))throw fail('Withdraw or request a correction before editing this claim');
  // An older app may omit the method; that must not silently change how the claim is paid.
  const savedMethod=(claim.draft as {method?:'km'|'route'}|null)?.method,method=draft.method??savedMethod;
  if(method==='route'&&savedMethod!=='route'){
   const tenant=await tx.tenant.findUnique({where:{id:actor.tenantId},select:{settings:true}});
   if((tenant?.settings as any)?.travelClaims?.routeFareEnabled!==true)throw fail('Route fares are not enabled for this organization');
  }
  const stored=method?{...draft,method}:draft;
  const updated=await tx.travelClaim.update({where:{id},data:{draft:json(stored),version:{increment:1}}});
  await tx.travelClaimEvent.create({data:{tenantId:actor.tenantId,claimId:id,mutationId:input.mutationId,requestHash:hash,actorId:actor.sub,action:'saved',version:updated.version,detail:json({previousVersion:claim.version,before:claim.draft,after:stored})}});
  return {claim:updated,replayed:false};
 });
}
export async function employeeTravelClaim(actor:AuthContext,id:string) {
 await requireTravelClaims(actor);
 const claim=await prisma.travelClaim.findFirst({where:{id,tenantId:actor.tenantId,employeeId:actor.sub},include:{events:{orderBy:{createdAt:'asc'}},revisions:{orderBy:{revision:'desc'}}}});
 if(!claim)throw fail('Travel claim not found',404);
 return {claim:{...claim,deliveries:await travelClaimDeliveries(claim),payment:claim.connectionId===null?(await paymentStatusFor(actor.tenantId,'travel_claim',[claim.id])).get(claim.id)??null:null},days:await travelClaimCalendar(claim)};
}
export async function travelClaimDeliveries(claim:{id:string;tenantId:string;connectionId:string|null}) {
 if(claim.connectionId===null)return [];
 return prisma.payrollOutbox.findMany({where:{tenantId:claim.tenantId,connectionId:claim.connectionId,sourceType:'travel_claim',sourceId:claim.id},orderBy:{revision:'desc'},select:{revision:true,status:true,lastErrorCode:true,financialState:true,updatedAt:true}});
}
export async function travelClaimCalendar(claim:{tenantId:string;employeeId:string;connectionId:string|null;periodSnapshot:unknown}) {
 if(claim.connectionId===null)return builtinCalendar(prisma,claim);
 const period=claimPeriod.parse(claim.periodSnapshot);
 const rows=await prisma.verifiedWorkday.findMany({where:{tenantId:claim.tenantId,repId:claim.employeeId,workDate:{gte:new Date(period.start),lte:new Date(period.end)}},orderBy:[{workDate:'asc'},{revision:'desc'}],include:{attendanceReview:true}});
 const latest=new Map<string,(typeof rows)[number]>();
 for(const row of rows)if(!latest.has(row.sessionId))latest.set(row.sessionId,row);
 const workdays=[...latest.values()].map(d=>({id:d.id,date:d.workDate.toISOString().slice(0,10),sessionId:d.sessionId,revision:d.revision,verifiedMetres:d.verifiedMetres,reasons:d.reasons,attendanceStatus:d.attendanceStatus,reviewStatus:d.attendanceReview?.status??null}));
 const enrollments=await prisma.hrmsPayrollEnrollment.findMany({where:{tenantId:claim.tenantId,repId:claim.employeeId,connectionId:claim.connectionId}});
 return claimCalendar(period,workdays,enrollments.map(e=>({from:e.effectiveFrom.toISOString().slice(0,10),to:e.effectiveTo?.toISOString().slice(0,10)??null})));
}
