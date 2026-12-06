import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import { claimPeriod } from './travel-claim-periods.js';
import { validateTravelClaimDraft } from './travel-claim-draft.js';
import { claimCalendar } from './travel-claim-calendar.js';
import { claimQuoteRequest, claimQuoteResponse, claimQuoteHash, type ClaimQuoteRequest } from './travel-claim-contract.js';
import { sourceHash } from './source-contract.js';
import { payrollEndpoint } from './delivery.js';

const fail=(message:string,statusCode=409)=>Object.assign(new Error(message),{statusCode});
/** All evidence comes from server records. A phone cannot submit its own kilometre total. */
export async function buildClaimEvidence(db:Prisma.TransactionClient,claim:{id:string;tenantId:string;employeeId:string;connectionId:string;periodSnapshot:unknown;draft:unknown}) {
  const period=claimPeriod.parse(claim.periodSnapshot),draft=validateTravelClaimDraft(claim.draft,period);
  const employee=await db.user.findFirst({where:{tenantId:claim.tenantId,id:claim.employeeId,accountStatus:'ACTIVE',hrmsStatus:'active'}});
  if(!employee?.hrmsEmployeeId)throw fail('Active HRMS employee mapping required');
  const rows=await db.verifiedWorkday.findMany({where:{tenantId:claim.tenantId,repId:claim.employeeId,workDate:{gte:new Date(period.start),lte:new Date(period.end)}},orderBy:[{workDate:'asc'},{revision:'desc'}],include:{attendanceReview:true}});
  const latest=new Map<string,(typeof rows)[number]>();
  for(const row of rows)if(!latest.has(row.sessionId))latest.set(row.sessionId,row);
  const workdays=[...latest.values()].map(d=>({id:d.id,date:d.workDate.toISOString().slice(0,10),sessionId:d.sessionId,revision:d.revision,verifiedMetres:d.verifiedMetres,reasons:d.reasons,attendanceStatus:d.attendanceStatus,reviewStatus:d.attendanceReview?.status??null}));
  const enrollments=await db.hrmsPayrollEnrollment.findMany({where:{tenantId:claim.tenantId,repId:claim.employeeId,hrmsEmployeeId:employee.hrmsEmployeeId,connectionId:claim.connectionId}});
  const days=claimCalendar(period,workdays,enrollments.map(e=>({from:e.effectiveFrom.toISOString().slice(0,10),to:e.effectiveTo?.toISOString().slice(0,10)??null})));
  // Unresolved evidence must not disappear from a claim just because it cannot yet be priced.
  if(days.some(d=>d.workdays.length&&d.status!=='recorded'))throw fail('Resolve travel evidence or enrollment before requesting a quotation');
  const lines:ClaimQuoteRequest['lines']=[
    ...days.filter(d=>d.status==='recorded'&&(d.verifiedMetres??0)>0).map(d=>({id:`day:${d.date}`,date:d.date,kind:'mileage' as const,metres:d.verifiedMetres!,evidenceHash:sourceHash(d.workdays)})),
    ...draft.adjustments.map(l=>({id:l.id,date:l.date,kind:'additional_mileage' as const,metres:l.metres,comment:l.reason})),
    ...draft.expenses.map(l=>({id:l.id,date:l.date,kind:'expense' as const,category:l.category,amount:l.amount,comment:l.comment})),
  ];
  if(!lines.length&&!await db.travelClaimEvent.findFirst({where:{tenantId:claim.tenantId,claimId:claim.id,action:'approve',detail:{path:['completedStages'],array_contains:['final']}}}))throw fail('There is no travel or expense to submit for this period');
  // Attachments are not accepted until their ownership and immutable storage references can be verified.
  if([...draft.adjustments,...draft.expenses].some(l=>l.attachmentId))throw fail('Claim attachments are not supported yet');
  const request=claimQuoteRequest.parse({protocolVersion:1,employeeId:employee.hrmsEmployeeId,periodId:period.id,lines});
  return {period,draft,days,request,evidenceHash:sourceHash({period,draft,days,request})};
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
