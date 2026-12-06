import {describe,it,expect} from 'vitest';
import {validateTravelClaimDraft} from './travel-claim-draft.js';
const period={start:'2026-09-26',end:'2026-10-25'};
const adjustment={id:'11111111-1111-4111-8111-111111111111',date:'2026-10-01',metres:1500,reason:'Road diversion not captured'};
const expense={id:'22222222-2222-4222-8222-222222222222',date:'2026-10-02',category:'lodging',amount:'1200.50',comment:'Overnight hotel for field visit'};
describe('claim draft validation',()=>{
 it('preserves precise monetary strings and separates manual kilometres',()=>{const d=validateTravelClaimDraft({adjustments:[adjustment],expenses:[expense]},period);expect(d.adjustments[0]?.metres).toBe(1500);expect(d.expenses[0]?.amount).toBe('1200.50');});
 it('rejects calendar-month dates outside the real payroll period',()=>expect(()=>validateTravelClaimDraft({adjustments:[{...adjustment,date:'2026-10-26'}]},period)).toThrow('selected HRMS period'));
 it('rejects duplicate line identities across mileage and expense lines',()=>expect(()=>validateTravelClaimDraft({adjustments:[adjustment],expenses:[{...expense,id:adjustment.id}]},period)).toThrow('Duplicate'));
 it('does not accept a writable verified distance or total',()=>expect(()=>validateTravelClaimDraft({verifiedMetres:200,total:'100.00'},period)).toThrow());
 it.each(['-1.00','0.00','1e3','1.001','001.00'])('rejects ambiguous or invalid amount %s',amount=>expect(()=>validateTravelClaimDraft({expenses:[{...expense,amount}]},period)).toThrow());
 it('requires comments and rejects automatic mileage as an additional monetary category',()=>{expect(()=>validateTravelClaimDraft({adjustments:[{...adjustment,reason:''}]},period)).toThrow();expect(()=>validateTravelClaimDraft({expenses:[{...expense,category:'travel'}]},period)).toThrow();});
});
