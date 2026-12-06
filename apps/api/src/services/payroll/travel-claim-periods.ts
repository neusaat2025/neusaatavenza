import { z } from 'zod';
import { dateOnly } from './source-contract.js';
import { payrollEndpoint } from './delivery.js';
export const claimPeriod = z.object({
 id:z.string().min(1).max(160),connectionId:z.string().uuid(),year:z.number().int().min(2000).max(2200),month:z.number().int().min(1).max(12),
 start:dateOnly,end:dateOnly,timezone:z.string().refine(v=>{try{new Intl.DateTimeFormat('en',{timeZone:v});return true;}catch{return false;}}),
 configurationHash:z.string().regex(/^[a-f0-9]{64}$/),opensOn:dateOnly,closesOn:dateOnly.nullable(),
 submissionsEnabled:z.boolean().optional(),
}).strict().refine(p=>p.start<=p.end&&Date.parse(p.end)-Date.parse(p.start)<=62*86400000&&(!p.closesOn||p.closesOn>=p.opensOn),'Invalid claim period');
const catalogue=z.object({protocolVersion:z.literal(1),connectionId:z.string().uuid(),enabled:z.boolean(),periods:z.array(claimPeriod).max(240)}).strict();
/** Caller obtains credentials and connection identity from tenant-owned configuration. */
export async function fetchTravelClaimPeriods(baseUrl:string,apiKey:string,connectionId:string,fetcher:typeof fetch=fetch) {
 const response=await fetcher(payrollEndpoint(baseUrl,'claim-periods'),{headers:{authorization:`Bearer ${apiKey}`,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});
 if(response.status===404)return {protocolVersion:1 as const,connectionId,enabled:false,periods:[],unavailableReason:'hrms_upgrade_required'};
 if(!response.ok)throw Object.assign(new Error('HRMS claim periods are unavailable'),{statusCode:502});
 const result=catalogue.parse(await response.json());
 if(result.connectionId!==connectionId||result.periods.some(p=>p.connectionId!==connectionId))throw Object.assign(new Error('HRMS claim period connection mismatch'),{statusCode:502});
 const periods=[...result.periods].sort((a,b)=>a.start.localeCompare(b.start));
 for(let i=1;i<periods.length;i++)if(periods[i]!.start<=periods[i-1]!.end)throw Object.assign(new Error('HRMS claim periods overlap'),{statusCode:502});
 return result;
}
