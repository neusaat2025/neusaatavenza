import {z} from 'zod';
import type {Prisma} from '@prisma/client';
import {prisma} from '../../db.js';
import type {AuthContext} from '../../lib/access-control.js';
import {claimVisibility} from './travel-claim-decisions.js';
import {requireTravelClaimOrganization} from './travel-claims.js';
import {dateOnly} from './source-contract.js';
export const claimReportFilter=z.object({search:z.string().trim().max(100).default(''),state:z.enum(['draft','manager_review','additional_review','final_review','approved','returned','rejected','withdrawn']).optional(),from:dateOnly.optional(),to:dateOnly.optional(),page:z.coerce.number().int().min(1).max(10000).default(1)}).refine(q=>!q.from||!q.to||q.from<=q.to,'Invalid date range');
export async function claimReportWhere(actor:AuthContext,filter:z.infer<typeof claimReportFilter>):Promise<Prisma.TravelClaimWhereInput> {
 return {AND:[await claimVisibility(actor),...(filter.search?[{employee:{name:{contains:filter.search,mode:'insensitive' as const}}}]:[]),...(filter.state?[{state:filter.state}]:[]),
   ...(filter.from?[{periodSnapshot:{path:['start'],gte:filter.from}}]:[]),...(filter.to?[{periodSnapshot:{path:['start'],lte:filter.to}}]:[])]};
}
export function claimCsvCell(value:unknown) {
 const text=String(value??'');
 return `"${(/^[\s]*[=+@-]/.test(text)?"'"+text:text).replaceAll('"','""')}"`;
}
/** Totals of the last submitted revision, matching the amount column beside them. */
export function travelMethodTotals(submitted:any):[string,string,string] {
 if(!submitted?.quote)return ['','',''];
 const kinds=new Map<string,string>((submitted.request?.lines??[]).map((l:any)=>[l.id,l.kind]));
 const total=(...wanted:string[])=>((submitted.quote.lines??[]).filter((l:any)=>wanted.includes(kinds.get(l.id)??'')).reduce((n:number,l:any)=>n+Math.round(Number(l.amount)*100),0)/100).toFixed(2);
 return [submitted.draft?.method==='route'?'Route fare':'Travelled km',total('route_fare'),total('mileage','additional_mileage')];
}
export async function exportTravelClaims(actor:AuthContext,filter:z.infer<typeof claimReportFilter>) {
 await requireTravelClaimOrganization(actor);
 const claims=await prisma.travelClaim.findMany({where:await claimReportWhere(actor,filter),include:{employee:{select:{name:true}},revisions:{orderBy:{revision:'desc'},take:1,select:{snapshot:true}}},orderBy:[{createdAt:'desc'},{id:'asc'}],take:5001});
 if(claims.length>5000)throw Object.assign(new Error('Narrow the report filters to export at most 5,000 claims'),{statusCode:400});
 const outbox=await prisma.payrollOutbox.findMany({where:{tenantId:actor.tenantId,sourceType:'travel_claim',sourceId:{in:claims.map(c=>c.id)}},select:{sourceId:true,revision:true,status:true,lastErrorCode:true,financialState:true},orderBy:{revision:'desc'}});
 const rows:unknown[][]=[['Employee','Travel period start','Travel period end','Claim state','Revision','Last submitted amount (INR)','Last approved HRMS status','Payroll cycles','Claim ID','Travel method','Route fares (INR)','Kilometres (INR)']];
 for(const claim of claims) {
  const period=claim.periodSnapshot as any,submitted=claim.revisions[0]?.snapshot as any;
  const delivery=outbox.find(r=>r.sourceId===claim.id),financial=delivery?.financialState as any;
  rows.push([claim.employee.name,period.start,period.end,claim.state,claim.revision,submitted?.quote?.totalAmount??'',financial?.state??delivery?.lastErrorCode??delivery?.status??'not sent',
    financial?.entries?.map((e:any)=>`${e.year}-${String(e.month).padStart(2,'0')} ${e.amount} INR (${e.status})`).join('; ')??'',claim.id,...travelMethodTotals(submitted)]);
 }
 return '\ufeff'+rows.map(row=>row.map(claimCsvCell).join(',')).join('\r\n');
}
