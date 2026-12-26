import {describe,it,expect} from 'vitest';
import {approvedTravelClaim,claimQuoteRequest} from './travel-claim-contract.js';
const at='2026-11-03T00:00:00.000Z',mid='2026-11-03T01:00:00.000Z',end='2026-11-03T02:00:00.000Z';
const employeeId='11111111-1111-4111-8111-111111111111';
const base={protocolVersion:1,sourceType:'travel_claim',sourceId:'c',revision:1,employeeId,employeeUserId:'employee',submittedAt:at,approvedAt:end,request:{protocolVersion:1,employeeId,periodId:'period',lines:[]},quoteHash:'a'.repeat(64),periodHash:'b'.repeat(64),route:{managerId:'manager',finalApproverId:'final'},approvals:[{stage:'manager',actorId:'manager',at},{stage:'final',actorId:'final',at:end}]};
const three={...base,route:{...base.route,additionalApproverId:'senior'},approvals:[base.approvals[0],{stage:'additional',actorId:'senior',at:mid},base.approvals[1]]};
describe('additional claim approval receipt contract',()=>{
 it('accepts existing two-stage receipts unchanged',()=>expect(approvedTravelClaim.parse(base)).toEqual(base));
 it('retains the additional reviewer and all three decisions',()=>expect(approvedTravelClaim.parse(three)).toEqual(three));
 it('rejects a missing required additional approval',()=>expect(approvedTravelClaim.safeParse({...three,approvals:base.approvals}).success).toBe(false));
 it('rejects an extra approval with no additional route',()=>expect(approvedTravelClaim.safeParse({...base,approvals:three.approvals}).success).toBe(false));
 it('rejects the wrong named additional reviewer',()=>expect(approvedTravelClaim.safeParse({...three,route:{...three.route,additionalApproverId:'other'}}).success).toBe(false));
 it('rejects self approval',()=>expect(approvedTravelClaim.safeParse({...three,employeeUserId:'senior'}).success).toBe(false));
 it('rejects duplicates and out-of-order stages',()=>{
  expect(approvedTravelClaim.safeParse({...three,approvals:[three.approvals[0],three.approvals[0],three.approvals[2]]}).success).toBe(false);
  expect(approvedTravelClaim.safeParse({...three,approvals:[three.approvals[1],three.approvals[0],three.approvals[2]]}).success).toBe(false);
 });
 it('rejects an intermediate approval after final approval',()=>expect(approvedTravelClaim.safeParse({...three,approvals:[three.approvals[0],{...three.approvals[1],at:'2026-11-03T03:00:00.000Z'},three.approvals[2]]}).success).toBe(false));
 it('permits one decision to cover consecutive responsibilities',()=>expect(approvedTravelClaim.safeParse({...three,route:{...three.route,additionalApproverId:'final'},approvals:[three.approvals[0],{stage:'additional',actorId:'final',at:end},three.approvals[2]]}).success).toBe(true));
});

describe('route fare claim lines',()=>{
 const fare={id:'route:2026-12-03',date:'2026-12-03',kind:'route_fare',amount:'400.00',routeId:'r',routeName:'Chengalpattu',fareId:'f',calls:2,evidenceHash:'a'.repeat(64)};
 const km={id:'day:2026-12-03',date:'2026-12-03',kind:'mileage',metres:1000,evidenceHash:'a'.repeat(64)};
 const extra={id:'x',date:'2026-12-03',kind:'additional_mileage',metres:1000,comment:'Missing journey home'};
 const ok=(lines:unknown[])=>claimQuoteRequest.safeParse({protocolVersion:1,employeeId,periodId:'p',lines}).success;
 it('allows one kind of travel pay per date',()=>{
  expect(ok([fare,{...km,id:'d4',date:'2026-12-04'},{...extra,date:'2026-12-04'}])).toBe(true);
  expect(ok([fare,km])).toBe(false);expect(ok([fare,extra])).toBe(false);expect(ok([fare,{...fare,id:'again'}])).toBe(false);
 });
 it('rejects a zero fare, no calls, or unknown fields',()=>{
  expect(ok([{...fare,amount:'0.00'}])).toBe(false);expect(ok([{...fare,calls:0}])).toBe(false);expect(ok([{...fare,metres:5}])).toBe(false);
 });
});
