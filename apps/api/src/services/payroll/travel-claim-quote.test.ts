import {beforeEach,describe,it,expect,vi} from 'vitest';
const db=vi.hoisted(()=>({hrmsIntegration:{findUnique:vi.fn()},hrmsPayrollConnection:{findFirst:vi.fn()}}));
vi.mock('../../db.js',()=>({prisma:db}));
import {fetchClaimQuote} from './travel-claim-quote.js';
import {sourceHash} from './source-contract.js';
import {claimQuoteHash,type ClaimQuoteRequest} from './travel-claim-contract.js';
const cid='11111111-1111-4111-8111-111111111111',eid='22222222-2222-4222-8222-222222222222';
const request:ClaimQuoteRequest={protocolVersion:1,employeeId:eid,periodId:'p',lines:[{id:'x',date:'2026-10-01',kind:'mileage',metres:1000,evidenceHash:'a'.repeat(64)}]};
const quote={protocolVersion:1,connectionId:cid,employeeId:eid,periodId:'p',requestHash:sourceHash(request),periodHash:'b'.repeat(64),configurationVersion:1,currency:'INR',totalAmount:'4.00',lines:[{id:'x',date:'2026-10-01',amount:'4.00',componentId:cid,componentName:'Mileage',treatment:{incomeTax:false,pf:false,esi:false,professionalTax:false},rateId:cid,gradeId:cid,ratePerKm:'4.00'}],blockers:[],submissionEnabled:false};
const fetcher=(value:any)=>vi.fn().mockResolvedValue({ok:true,json:async()=>({...value,quoteHash:claimQuoteHash(value)})});
beforeEach(()=>{vi.resetAllMocks();db.hrmsIntegration.findUnique.mockResolvedValue({isEnabled:true,baseUrl:'https://hrms.example.com',apiKey:'test-only'});db.hrmsPayrollConnection.findFirst.mockResolvedValue({externalId:cid,mode:'shadow'});});
describe('bound HRMS quotation client',()=>{
 it('uses only tenant credentials and refuses redirects',async()=>{const f=fetcher(quote);const result=await fetchClaimQuote('tenant','local',request,f);expect(result.totalAmount).toBe('4.00');expect(String(f.mock.calls[0]![0])).toContain('travel-claims/quote');expect(f.mock.calls[0]![1]).toMatchObject({redirect:'error',method:'POST'});expect(db.hrmsPayrollConnection.findFirst).toHaveBeenCalledWith({where:{id:'local',tenantId:'tenant'}});});
 it.each([{connectionId:eid},{employeeId:cid},{requestHash:'c'.repeat(64)},{periodId:'wrong'}])('rejects crossed quotation identity %j',async change=>{await expect(fetchClaimQuote('tenant','local',request,fetcher({...quote,...change}))).rejects.toThrow('identity mismatch');});
 it('rejects a successful quote missing a requested line',async()=>{await expect(fetchClaimQuote('tenant','local',request,fetcher({...quote,lines:[]}))).rejects.toThrow('line mismatch');});
 it('does not silently fall back when HRMS is too old',async()=>{await expect(fetchClaimQuote('tenant','local',request,vi.fn().mockResolvedValue({ok:false,status:404}))).rejects.toThrow('upgrade required');});
});

