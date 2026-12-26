import { z } from 'zod';
import { dateOnly } from './source-contract.js';
export const travelClaimDraft = z.object({
  // No default: the draft is hashed into submitted evidence, so existing claims must not gain a key.
  method:z.enum(['km','route']).optional(),
  note:z.string().trim().max(2000).default(''),
  adjustments:z.array(z.object({id:z.string().uuid(),date:dateOnly,metres:z.number().int().positive().max(2_000_000),reason:z.string().trim().min(10).max(2000),attachmentId:z.string().max(150).nullable().default(null)}).strict()).max(100).default([]),
  expenses:z.array(z.object({id:z.string().uuid(),date:dateOnly,category:z.enum(['meals','lodging','samples','entertainment','misc']),amount:z.string().regex(/^(0|[1-9]\d{0,7})\.\d{2}$/).refine(v=>Number(v)>0),comment:z.string().trim().min(10).max(2000),attachmentId:z.string().max(150).nullable().default(null)}).strict()).max(200).default([]),
}).strict().superRefine((v,ctx)=>{
 const ids=[...v.adjustments,...v.expenses].map(l=>l.id);
 if(new Set(ids).size!==ids.length)ctx.addIssue({code:'custom',message:'Duplicate claim line identity'});
});
export function validateTravelClaimDraft(input:unknown,period:{start:string;end:string}) {
 const draft=travelClaimDraft.parse(input);
 if([...draft.adjustments,...draft.expenses].some(l=>l.date<period.start||l.date>period.end))throw Object.assign(new Error('Claim lines must belong to the selected HRMS period'),{statusCode:400});
 return draft;
}
