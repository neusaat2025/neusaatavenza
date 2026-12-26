import { z } from 'zod';
import { dateOnly, sourceHash } from './source-contract.js';

const identity = z.string().min(1).max(160);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const amount = z.string().regex(/^(0|[1-9]\d{0,9})\.\d{2}$/);
const mileage = z.object({id:identity,date:dateOnly,kind:z.literal('mileage'),metres:z.number().finite().nonnegative().max(10_000_000),evidenceHash:digest}).strict();
const additional = z.object({id:identity,date:dateOnly,kind:z.literal('additional_mileage'),metres:z.number().int().positive().max(2_000_000),comment:z.string().trim().min(10).max(2000)}).strict();
const expense = z.object({id:identity,date:dateOnly,kind:z.literal('expense'),category:z.enum(['meals','lodging','samples','entertainment','misc']),amount,comment:z.string().trim().min(10).max(2000)}).strict();
/** A fixed amount for the day's single best Route. It replaces that day's kilometres and uses the same payroll component. */
const routeFare = z.object({id:identity,date:dateOnly,kind:z.literal('route_fare'),amount,routeId:identity,routeName:z.string().trim().min(1).max(200),fareId:identity,calls:z.number().int().positive().max(1000),evidenceHash:digest}).strict();
export const claimQuoteRequest = z.object({protocolVersion:z.literal(1),employeeId:z.string().uuid(),periodId:identity,
  lines:z.array(z.discriminatedUnion('kind',[mileage,additional,expense,routeFare])).max(362),
}).strict().superRefine((v,ctx)=>{
  if(new Set(v.lines.map(l=>l.id)).size!==v.lines.length)ctx.addIssue({code:'custom',message:'Duplicate claim line'});
  const dates=v.lines.filter(l=>l.kind==='mileage'||l.kind==='route_fare').map(l=>l.date);
  if(new Set(dates).size!==dates.length)ctx.addIssue({code:'custom',message:'Mileage must be aggregated by day'});
  const fareDates=new Set(v.lines.filter(l=>l.kind==='route_fare').map(l=>l.date));
  if(v.lines.some(l=>l.kind==='additional_mileage'&&fareDates.has(l.date)))ctx.addIssue({code:'custom',message:'A route fare day cannot also claim kilometres'});
  if(v.lines.some(l=>l.kind==='route_fare'&&Number(l.amount)<=0))ctx.addIssue({code:'custom',message:'Route fare must be positive'});
  if(v.lines.some(l=>l.kind==='expense'&&Number(l.amount)<=0))ctx.addIssue({code:'custom',message:'Expense must be positive'});
});
export const claimQuoteResponse = z.object({protocolVersion:z.literal(1),connectionId:z.string().uuid(),employeeId:z.string().uuid(),periodId:identity,
  mode:z.enum(['shadow','live']).default('shadow'),cutoverDate:dateOnly.nullable().default(null),
  requestHash:digest,periodHash:digest,configurationVersion:z.number().int(),currency:z.literal('INR'),totalAmount:amount,
  lines:z.array(z.object({id:identity,date:dateOnly,amount,componentId:z.string().uuid(),componentName:z.string(),
    treatment:z.object({incomeTax:z.boolean(),pf:z.boolean(),esi:z.boolean(),professionalTax:z.boolean()}).strict(),
    rateId:z.string().uuid().nullable(),gradeId:z.string().uuid().nullable(),ratePerKm:z.string().nullable(),
  }).strict()).max(362),
  blockers:z.array(z.object({lineId:identity.nullable(),code:z.string()}).strict()),submissionEnabled:z.boolean(),quoteHash:digest,
}).strict();
export type ClaimQuoteRequest=z.infer<typeof claimQuoteRequest>;
export type ClaimQuote=z.infer<typeof claimQuoteResponse>;
/** A submission window can close while managers review. That does not reprice a submitted claim. */
export function claimQuoteHash(quote:Omit<ClaimQuote,'quoteHash'>) {
  const {blockers,submissionEnabled,mode='shadow',cutoverDate=null,...pricing}=quote;
  return sourceHash({...pricing,mode,cutoverDate});
}
export const approvedTravelClaim=z.object({
  protocolVersion:z.literal(1),sourceType:z.literal('travel_claim'),sourceId:identity,revision:z.number().int().positive(),
  employeeId:z.string().uuid(),
  employeeUserId:identity,submittedAt:z.string().datetime(),approvedAt:z.string().datetime(),
  request:claimQuoteRequest,quoteHash:digest,periodHash:digest,
  route:z.object({managerId:identity,additionalApproverId:identity.optional(),finalApproverId:identity}).strict(),
  approvals:z.array(z.object({stage:z.enum(['manager','additional','final']),actorId:identity,at:z.string().datetime()}).strict()).min(2).max(3),
}).strict().superRefine((v,ctx)=>{
  if(v.employeeId!==v.request.employeeId)ctx.addIssue({code:'custom',message:'Claim employee identity mismatch'});
  const expected=v.route.additionalApproverId?['manager','additional','final']:['manager','final'];
  if(v.approvals.length!==expected.length||v.approvals.some((a,i)=>a.stage!==expected[i]))ctx.addIssue({code:'custom',message:'Required approval stages must occur exactly once in order'});
  const extra=v.approvals.find(a=>a.stage==='additional');
  if(v.route.additionalApproverId&&(!extra||extra.actorId!==v.route.additionalApproverId||v.route.additionalApproverId===v.employeeUserId))ctx.addIssue({code:'custom',message:'Assigned independent additional approval is required'});
  if(v.approvals.some((a,i)=>i>0&&Date.parse(a.at)<Date.parse(v.approvals[i-1]!.at)))ctx.addIssue({code:'custom',message:'Invalid approval chronology'});
  const manager=v.approvals.find(a=>a.stage==='manager'),final=v.approvals.find(a=>a.stage==='final');
  if(!manager||!final||final.actorId!==v.route.finalApproverId||v.route.managerId===v.employeeUserId||v.route.finalApproverId===v.employeeUserId||v.approvals.some(a=>a.actorId===v.employeeUserId))ctx.addIssue({code:'custom',message:'Independent manager and assigned final approvals are required'});
  if(manager&&final&&(Date.parse(manager.at)<Date.parse(v.submittedAt)||Date.parse(final.at)<Date.parse(manager.at)||final.at!==v.approvedAt))ctx.addIssue({code:'custom',message:'Invalid approval chronology'});
});
