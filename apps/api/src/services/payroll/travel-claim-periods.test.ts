import {describe,it,expect,vi} from 'vitest';
import {fetchTravelClaimPeriods} from './travel-claim-periods.js';
const id='11111111-1111-4111-8111-111111111111';
const period={id:id+':2026-10',connectionId:id,year:2026,month:10,start:'2026-09-26',end:'2026-10-25',timezone:'Asia/Kolkata',configurationHash:'a'.repeat(64),opensOn:'2026-10-26',closesOn:null};
const fetcher=(body:unknown,status=200)=>vi.fn(async()=>new Response(JSON.stringify(body),{status})) as unknown as typeof fetch;
describe('HRMS claim catalogue',()=>{
 it('preserves HRMS custom boundaries without calendar-month reconstruction',async()=>{const result=await fetchTravelClaimPeriods('https://hrms.test/api','key',id,fetcher({protocolVersion:1,connectionId:id,enabled:false,periods:[period]}));expect(result.periods[0]?.start).toBe('2026-09-26');});
 it('older HRMS does not imply a calendar month fallback',async()=>{expect((await fetchTravelClaimPeriods('https://hrms.test','key',id,fetcher({},404))).periods).toEqual([]);});
 it('rejects cross-connection period data',async()=>{await expect(fetchTravelClaimPeriods('https://hrms.test','key',id,fetcher({protocolVersion:1,connectionId:id,enabled:true,periods:[{...period,connectionId:'22222222-2222-4222-8222-222222222222'}]}))).rejects.toThrow('connection mismatch');});
 it('rejects overlapping published periods',async()=>{await expect(fetchTravelClaimPeriods('https://hrms.test','key',id,fetcher({protocolVersion:1,connectionId:id,enabled:true,periods:[period,{...period,id:'other'}]}))).rejects.toThrow('overlap');});
});
