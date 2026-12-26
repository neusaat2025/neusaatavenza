import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { claimPeriod } from './travel-claim-periods.js';
import { validateTravelClaimDraft } from './travel-claim-draft.js';
import { claimCalendar } from './travel-claim-calendar.js';
import { routeDaysForClaim } from './travel-claim-route-days.js';
import { claimQuoteRequest, claimQuoteResponse, claimQuoteHash, type ClaimQuoteRequest } from './travel-claim-contract.js';
import { sourceHash } from './source-contract.js';
import { payrollEndpoint } from './delivery.js';

const fail=(message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
type EvidenceClaim={id:string;tenantId:string;employeeId:string;connectionId:string;periodSnapshot:unknown;draft:unknown;state?:string;revision?:number};
async function claimDays(db:Prisma.TransactionClient,claim:EvidenceClaim,period:{start:string;end:string},hrmsEmployeeId?:string) {
  const rows=await db.verifiedWorkday.findMany({where:{tenantId:claim.tenantId,repId:claim.employeeId,workDate:{gte:new Date(period.start),lte:new Date(period.end)}},orderBy:[{workDate:'asc'},{revision:'desc'}],include:{attendanceReview:true}});
  const latest=new Map<string,(typeof rows)[number]>();
  for(const row of rows)if(!latest.has(row.sessionId))latest.set(row.sessionId,row);
  const workdays=[...latest.values()].map(d=>({id:d.id,date:d.workDate.toISOString().slice(0,10),sessionId:d.sessionId,revision:d.revision,verifiedMetres:d.verifiedMetres,reasons:d.reasons,attendanceStatus:d.attendanceStatus,reviewStatus:d.attendanceReview?.status??null}));
  const enrollments=await db.hrmsPayrollEnrollment.findMany({where:{tenantId:claim.tenantId,repId:claim.employeeId,...(hrmsEmployeeId?{hrmsEmployeeId}:{}),connectionId:claim.connectionId}});
  return {rows:[...latest.values()],days:claimCalendar(period,workdays,enrollments.map(e=>({from:e.effectiveFrom.toISOString().slice(0,10),to:e.effectiveTo?.toISOString().slice(0,10)??null})))};
}
/** Day-by-day Route detection for display. It works before the claim is ready to quote. */
export async function previewRouteDays(db:Prisma.TransactionClient,claim:EvidenceClaim) {
  const period=claimPeriod.parse(claim.periodSnapshot);
  return routeDaysForClaim(db,claim,period,await claimDays(db,claim,period));
}
/** All evidence comes from server records. A phone cannot submit its own kilometre total. */
export async function buildClaimEvidence(db:Prisma.TransactionClient,claim:EvidenceClaim) {
  const period=claimPeriod.parse(claim.periodSnapshot),draft=validateTravelClaimDraft(claim.draft,period);
  const employee=await db.user.findFirst({where:{tenantId:claim.tenantId,id:claim.employeeId,accountStatus:'ACTIVE',hrmsStatus:'active'}});
  if(!employee?.hrmsEmployeeId)throw fail('Active HRMS employee mapping required');
  const evidence=await claimDays(db,claim,period,employee.hrmsEmployeeId),{days}=evidence;
  // Unresolved evidence must not disappear from a claim just because it cannot yet be priced.
  if(days.some(d=>d.workdays.length&&d.status!=='recorded'))throw fail('Resolve travel evidence or enrollment before requesting a quotation');
  const routeDays=draft.method==='route'?await routeDaysForClaim(db,claim,period,evidence):null;
  const fareDays=new Map((routeDays??[]).filter(d=>d.paidBy==='route').map(d=>[d.date,d]));
  const conflict=draft.adjustments.find(l=>fareDays.has(l.date));
  if(conflict)throw fail(`Remove the additional kilometres on ${conflict.date}: a route fare already pays for that day`);
  const lines:ClaimQuoteRequest['lines']=[
    ...[...fareDays.values()].map(d=>({id:`route:${d.date}`,date:d.date,kind:'route_fare' as const,amount:d.fare!.amount,routeId:d.fare!.routeId,routeName:d.fare!.routeName,fareId:d.fare!.fareId,calls:d.fare!.calls,evidenceHash:d.evidenceHash})),
    ...days.filter(d=>d.status==='recorded'&&(d.verifiedMetres??0)>0&&!fareDays.has(d.date)).map(d=>({id:`day:${d.date}`,date:d.date,kind:'mileage' as const,metres:d.verifiedMetres!,evidenceHash:sourceHash(d.workdays)})),
    ...draft.adjustments.map(l=>({id:l.id,date:l.date,kind:'additional_mileage' as const,metres:l.metres,comment:l.reason})),
    ...draft.expenses.map(l=>({id:l.id,date:l.date,kind:'expense' as const,category:l.category,amount:l.amount,comment:l.comment})),
  ];
  if(!lines.length&&!await db.travelClaimEvent.findFirst({where:{tenantId:claim.tenantId,claimId:claim.id,action:'approve',detail:{path:['completedStages'],array_contains:['final']}}}))throw fail('There is no travel or expense to submit for this period');
  // Attachments are not accepted until their ownership and immutable storage references can be verified.
  if([...draft.adjustments,...draft.expenses].some(l=>l.attachmentId))throw fail('Claim attachments are not supported yet');
  const request=claimQuoteRequest.parse({protocolVersion:1,employeeId:employee.hrmsEmployeeId,periodId:period.id,lines});
  // The request already carries each day's Route and fare. Display-only details stay outside the hash.
  return {period,draft,days,request,...(routeDays?{routeDays}:{}),evidenceHash:sourceHash({period,draft,days,request})};
}

export async function fetchClaimQuote(tenantId:string,connectionId:string,request:ClaimQuoteRequest,fetcher:typeof fetch=fetch) {
  const [integration,connection]=await Promise.all([
    prisma.hrmsIntegration.findUnique({where:{tenantId}}),
    prisma.hrmsPayrollConnection.findFirst({where:{id:connectionId,tenantId}}),
  ]);
  if(!integration?.isEnabled||!connection||connection.mode==='disabled')throw fail('HRMS integration unavailable');
  const response=await fetcher(payrollEndpoint(integration.baseUrl,'travel-claims/quote'),{method:'POST',headers:{authorization:`Bearer ${integration.apiKey}`,'content-type':'application/json',accept:'application/json'},body:JSON.stringify(request),redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw fail(response.status===404?'HRMS travel quotation upgrade required':'HRMS travel quotation is unavailable',502);
  const quote=claimQuoteResponse.parse(await response.json());
  const {quoteHash,...unsigned}=quote;
  if(quote.connectionId!==connection.externalId||quote.employeeId!==request.employeeId||quote.periodId!==request.periodId||quote.requestHash!==sourceHash(request)||quoteHash!==claimQuoteHash(unsigned))throw fail('HRMS quotation identity mismatch',502);
  const ids=new Set(request.lines.map(l=>l.id));
  if(new Set(quote.lines.map(l=>l.id)).size!==quote.lines.length||quote.lines.some(l=>!ids.has(l.id)||request.lines.find(r=>r.id===l.id)?.date!==l.date)||(!quote.blockers.length&&quote.lines.length!==request.lines.length))throw fail('HRMS quotation line mismatch',502);
  const minor=(value:string)=>BigInt(value.replace('.',''));
  if(quote.lines.reduce((n,l)=>n+minor(l.amount),0n)!==minor(quote.totalAmount))throw fail('HRMS quotation total mismatch',502);
  return quote;
}
